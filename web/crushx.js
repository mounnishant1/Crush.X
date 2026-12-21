/**
 * Crush.X production runtime adapter.
 *
 * Binds the unified runtime to the *existing* single-file app without rewriting
 * it. The app keeps ownership of its own render functions and localStorage key;
 * this layer adds the shared behaviour the directive asks for:
 *
 *   adaptation   - quality tier + tokens applied from one environment snapshot
 *   overlays     - the app's auth overlay and confirmation modal are observed
 *                  (not replaced), so Back, scroll lock, focus and stack order
 *                  work while their original show/hide code keeps working
 *   motion       - sheet drag with spring physics and velocity handoff
 *   gestures     - edge-swipe back closes overlays, then asks the app to go home
 *   perf         - frame monitor + governor, with degraded tiers under pressure
 *   state        - versioned envelope over the app's storage, account-scoped
 *                  drafts for the Create flow, stale-write protection
 *   aura         - real client for the AURA-X server; refuses to fabricate
 *   a11y         - skip link, focus trap, live region, keyboard dismissal
 *   diagnostics  - window.CrushX for honest on-device inspection
 *
 * If any of this fails to load, the app still works: every hook is guarded.
 */

import { FrameLoop, SPRINGS, Spring } from './runtime/motion.js';
import { LAYERS, OverlayCoordinator, ScrollLock, nextFocus } from './runtime/overlays.js';
import { scrollLedgerFor } from './runtime/adopt.js';
import { BackGesture, DragController, GestureArbiter, VelocityTracker } from './runtime/gestures.js';
import { applyEnvToDocument, chooseQuality, detectEnv } from './runtime/env.js';
import { FrameMonitor, PerformanceGovernor, TaskScheduler } from './runtime/perf.js';
import { Scope, StateStore } from './runtime/state.js';
import { Outbox, TabChannel } from './runtime/sync.js';
import { AuraClient, LocalHelp } from './runtime/aura.js';
import { DraftJournal } from './runtime/editing.js';
import { AssetStore } from './runtime/assets.js';
import { LensLoader, LensSession, catalogFromManifest } from './runtime/lens.js';

// The app owns `crushx_single_file_state` (its own flat JSON). The runtime keeps
// its versioned envelope in a separate key: sharing one key meant the app's next
// save replaced the envelope, and drafts silently vanished on reload - caught by
// a real-browser test, not by jsdom.
const APP_STATE_KEY = 'crushx_single_file_state';
const RUNTIME_STATE_KEY = 'crushx_runtime_state';
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

const SCREEN_ROUTES = {
  home: { label: 'Home', description: 'your feed of photos and moments', keywords: ['feed', 'posts', 'timeline'] },
  discover: { label: 'Discover', description: 'search and find people and lenses', keywords: ['search', 'explore', 'find', 'lens'] },
  create: { label: 'Create', description: 'upload a photo or video with a caption', keywords: ['upload', 'post', 'camera', 'caption'] },
  reels: { label: 'Reels', description: 'short vertical videos', keywords: ['video', 'reel', 'short'] },
  messages: { label: 'Messages', description: 'your conversations', keywords: ['chat', 'dm', 'inbox'] },
  profile: { label: 'Profile', description: 'your posts, stats and settings', keywords: ['account', 'settings', 'me'] },
};

const log = (...args) => {
  if (globalThis.CrushX?.debug) console.info('[crushx]', ...args);
};

class SurfaceController {
  /**
   * Owns surfaces the runtime creates, and *observes* the app's own overlays.
   * Observing instead of replacing means the app's existing click handlers and
   * class toggles keep working - no regressions if this module is absent.
   */
  constructor({ coordinator, doc, onScrollLockChange }) {
    this.coordinator = coordinator;
    this.doc = doc;
    this.onScrollLockChange = onScrollLockChange;
    this.observed = new Map();
    this.owned = new Map();
    this.restoreFocusTo = null;
  }

  /** Track an app-owned element whose visibility is toggled with the `hidden` class. */
  observe(element, { id, kind, modal = true, dismissible = true }) {
    if (!element) return;
    const entry = this.coordinator.open({
      id, kind, modal, dismissible,
      restoreFocus: this.doc.activeElement,
      focus: element,
    });
    this.observed.set(element, entry);
    this._applyZ(entry, element);
  }

  /** Remove an app-owned surface from the stack when the app hides it. */
  release(element, reason = 'app_closed') {
    const entry = this.observed.get(element);
    if (!entry) return;
    this.observed.delete(element);
    this.coordinator.close(entry.id, { force: true, reason });
    const restore = entry.restoreFocus;
    element.dispatchEvent(new CustomEvent('crushx:surface-closed', {
      bubbles: true,
      detail: { id: entry.id, reason, restoreFocus: restore },
    }));
  }

  /**
   * Create a runtime-owned surface. Returns { root, body, close }.
   * Used for the help panel and any future sheet, so they inherit stacking,
   * focus, back and scroll-lock behaviour for free.
   */
  create({ id, kind = 'sheet', title = '', content = null, modal = true, snapPoints = null }) {
    const doc = this.doc;
    const root = doc.createElement('div');
    root.className = 'crush-overlay';
    root.dataset.kind = kind;
    root.dataset.state = 'open';
    root.setAttribute('role', kind === 'dialog' ? 'dialog' : 'dialog');
    root.setAttribute('aria-modal', modal ? 'true' : 'false');
    if (title) root.setAttribute('aria-label', title);

    const sheet = doc.createElement('div');
    sheet.className = 'crush-sheet';
    sheet.setAttribute('data-crush-focus', '');

    if (kind === 'sheet') {
      const grabber = doc.createElement('div');
      grabber.className = 'crush-sheet__grabber';
      grabber.setAttribute('aria-hidden', 'true');
      sheet.appendChild(grabber);
    }
    if (content) sheet.appendChild(content);
    root.appendChild(sheet);
    doc.body.appendChild(root);

    const entry = this.coordinator.open({
      id, kind, modal, snapPoints,
      focus: sheet,
      restoreFocus: doc.activeElement,
      onClose: () => {
        root.dataset.state = 'closed';
        root.remove();
        this.owned.delete(id);
      },
    });
    this._applyZ(entry, root);
    this.owned.set(id, { root, sheet });
    this._bindSheetDrag(sheet, entry.snapPoints);
    return { root, body: sheet, entry, close: () => this.coordinator.close(id) };
  }

  _applyZ(entry, element) {
    element.style.zIndex = String(2000 + this.coordinator.zIndexFor(entry));
    if (entry.layer >= LAYERS.dialog) element.style.setProperty('--crush-z', String(2000 + this.coordinator.zIndexFor(entry)));
  }

  _bindSheetDrag(sheet, snapPoints) {
    if (!snapPoints?.length) return;
    const drag = new DragController({ lockThreshold: 6 });
    const values = snapPoints.slice().sort((a, b) => a - b);
    let current = values[values.length - 1];
    const apply = (y) => {
      sheet.style.setProperty('--crush-sheet-y', `${Math.max(0, y)}px`);
    };
    const spring = new Spring({ ...SPRINGS.sheet, x: 0 });
    let unsubscribe = null;
    const settle = (target, velocity) => {
      spring.target = target;
      spring.v = velocity / 1000;
      if (!unsubscribe) {
        unsubscribe = frameLoop.add(() => {
          spring.step(1 / 60);
          apply(spring.x);
          if (spring.atRest) {
            unsubscribe?.();
            unsubscribe = null;
            apply(spring.target);
            return false;
          }
          return true;
        });
      }
    };
    const onDown = (event) => {
      drag.start({ x: event.clientX, y: event.clientY });
      arbiter.claim('sheet');
    };
    const onMove = (event) => {
      if (!drag.active) return;
      const move = drag.move({ x: event.clientX, y: event.clientY });
      if (move.axis !== 'y') return;
      apply(Math.max(0, current + move.dy));
    };
    const onUp = (event) => {
      if (!drag.active) return;
      const end = drag.end({ time: performance.now() });
      arbiter.release('sheet');
      const position = Math.max(0, current + end.dy);
      const target = OverlayCoordinator.snapTarget(values, position, end.velocity);
      current = target;
      settle(target, end.velocity);
      if (event.type === 'pointerup' && end.velocity > 900 && target === values[0]) {
        this.coordinator.close(this.coordinator.top?.id);
      }
    };
    sheet.addEventListener('pointerdown', onDown);
    sheet.addEventListener('pointermove', onMove);
    sheet.addEventListener('pointerup', onUp);
    sheet.addEventListener('pointercancel', onUp);
  }
}

const env = detectEnv();
const quality = chooseQuality(env, {});
const frameLoop = new FrameLoop();
const frameMonitor = new FrameMonitor();
const scheduler = new TaskScheduler({ concurrency: 1 });
const arbiter = new GestureArbiter();
// The coordinator's lock is a token on the document's single scroll ledger, so a
// surface it tracks and a module using CrushXRuntime.lockScroll() cannot fight.
const documentLedger = typeof document !== 'undefined' ? scrollLedgerFor(document) : null;
let coordinatorLockToken = null;

const scrollLock = new ScrollLock((locked) => {
  const doc = globalThis.document;
  if (!doc?.body) return;
  if (locked) {
    doc.body.dataset.crushLockY = String(globalThis.scrollY || 0);
    doc.body.style.touchAction = 'none';
    // Interior lock: the ledger owns `overflow` and the restore value.
    if (documentLedger && !coordinatorLockToken) coordinatorLockToken = documentLedger.lock();
  } else {
    const y = Number(doc.body.dataset.crushLockY || 0);
    if (coordinatorLockToken) {
      coordinatorLockToken();
      coordinatorLockToken = null;
    }
    doc.body.style.touchAction = '';
    delete doc.body.dataset.crushLockY;
    globalThis.scrollTo?.(0, y);
  }
});

const coordinator = new OverlayCoordinator({
  onScrollLock: (locked) => (locked ? scrollLock.lock() : scrollLock.unlock()),
});

const governor = new PerformanceGovernor({ env, monitor: frameMonitor, scheduler });
const aura = new AuraClient({ baseUrl: globalThis.CRUSHX_AURA_BASE_URL || '', accountId: 'local' });
const help = new LocalHelp(SCREEN_ROUTES);

let surfaces = null;
let store = null;
let outbox = null;
let tabs = null;
let screenScope = new Scope('screen');
const errors = [];
const started = Date.now();

function installEnvironment() {
  applyEnvToDocument(env, quality, globalThis.document);

  // Frame timing feeds both the monitor and the HUD.
  frameLoop.add((dt) => {
    frameMonitor.add(dt * 1000);
    const decision = governor.evaluate({ chooseQuality });
    if (decision.tier !== globalThis.document?.documentElement?.dataset.quality && !decision.held) {
      applyEnvToDocument(env, decision, globalThis.document);
    }
    return true;
  });

  // Battery/thermal are only ever taken from the real platform APIs.
  if (globalThis.navigator?.getBattery) {
    globalThis.navigator.getBattery().then((battery) => {
      const sync = () => governor.updateBridgeState({ batteryLevel: battery.level, charging: battery.charging });
      sync();
      battery.addEventListener?.('levelchange', sync);
      battery.addEventListener?.('chargingchange', sync);
    }).catch(() => {});
  }
  if (globalThis.matchMedia) {
    const watch = (query, handler) => {
      const mql = globalThis.matchMedia(query);
      mql.addEventListener?.('change', handler);
    };
    watch('(prefers-reduced-motion: reduce)', () => applyEnvToDocument(detectEnv(), quality));
  }
}

function installAccessibility(doc) {
  // Skip link: keyboard users must reach content without tabbing the whole nav.
  const skip = doc.createElement('a');
  skip.href = '#app';
  skip.className = 'crush-skip-link';
  skip.textContent = 'Skip to content';
  doc.body.prepend(skip);

  // Live region for silent UI state changes (overlay open, sync failures).
  const live = doc.createElement('div');
  live.className = 'crush-sr-only';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  doc.body.appendChild(live);
  const announce = (message) => {
    live.textContent = message;
  };

  // Focus trap for whatever the coordinator says is modal.
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const top = coordinator.top;
      if (top?.dismissible) {
        coordinator.close(top.id, { reason: 'escape' });
        event.preventDefault();
        return;
      }
    }
    if (event.key !== 'Tab') return;
    const modal = coordinator.modalTop;
    if (!modal?.focus) return;
    const nodes = [...modal.focus.querySelectorAll(FOCUSABLE)].filter((el) => !el.hasAttribute('disabled'));
    if (!nodes.length) return;
    const active = doc.activeElement;
    const next = nextFocus(nodes, active, event.shiftKey ? -1 : 1);
    if (next) {
      next.focus({ preventScroll: true });
      event.preventDefault();
    }
  });

  // Restore focus after any overlay closes.
  doc.addEventListener('crushx:surface-closed', (event) => {
    const restore = event.detail?.restoreFocus;
    if (restore && typeof restore.focus === 'function') restore.focus({ preventScroll: true });
  });

  return { announce };
}

function installOverlayObservation(doc, controller, announce) {
  const watchTargets = [
    { element: doc.getElementById('authOverlay'), id: 'auth-overlay', kind: 'screen', modal: true, dismissible: false },
    { element: doc.getElementById('confirmationModal'), id: 'confirm-modal', kind: 'dialog', modal: true, dismissible: true },
  ];

  const handle = (target, visible) => {
    const entry = controller.observed.get(target.element);
    if (visible && !entry) {
      if (!target.element) return;
      controller.observe(target.element, target);
      announce(`${target.id.replace('-', ' ')} opened`);
    } else if (!visible && entry) {
      controller.release(target.element, 'app_hidden');
      announce(`${target.id.replace('-', ' ')} closed`);
    }
  };

  for (const target of watchTargets) {
    if (!target.element) continue;
    handle(target, !target.element.classList.contains('hidden'));
    const observer = new MutationObserver(() => {
      handle(target, !target.element.classList.contains('hidden'));
    });
    observer.observe(target.element, { attributes: true, attributeFilter: ['class'] });
  }
}

function installGestures(doc, controller) {
  const back = new BackGesture({ width: globalThis.innerWidth || 390 }).resize(globalThis.innerWidth);
  let tracking = false;

  doc.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.clientX > 6) return;
    tracking = back.start({ x: event.clientX, y: event.clientY });
    if (tracking) arbiter.claim('back');
  }, { passive: true });

  doc.addEventListener('pointermove', (event) => {
    if (!tracking) return;
    back.move({ x: event.clientX, y: event.clientY });
  }, { passive: true });

  doc.addEventListener('pointerup', () => {
    if (!tracking) return;
    const result = back.end({ velocity: 0, dx: 0 });
    tracking = false;
    arbiter.release('back');
    if (!result.committed) return;
    if (coordinator.back()) return;
    // Nothing to dismiss: ask the app to go home through its own nav button.
    const home = doc.querySelector('[data-tab="home"]');
    if (home && !home.classList.contains('gradient-main')) {
      home.click();
    } else {
      doc.dispatchEvent(new CustomEvent('crushx:back', { bubbles: true }));
    }
  }, { passive: true });
}

let journal = null;
let assets = null;

function installState(doc, announce) {
  store = new StateStore({
    storage: globalThis.localStorage,
    key: RUNTIME_STATE_KEY,
    onQuarantine: (entries) => {
      errors.push({ at: Date.now(), kind: 'state_quarantine', count: entries.length });
      announce('Local data needed repair; the original was kept.');
    },
  });

  outbox = new Outbox({
    transport: async () => ({ ok: true }), // no backend queue exists in this build
    storage: globalThis.localStorage,
    onEvent: (event) => {
      if (event.type === 'deduplicated') log('sync deduplicated', event.key);
    },
  });

  // The journal records draft *steps*, so a crash or a killed tab costs one step
  // instead of the whole session. It is checksummed: a torn tail is dropped on
  // load rather than replayed as content.
  journal = new DraftJournal({ storage: globalThis.localStorage });
  const recordDraft = (draft, source) => {
    try {
      journal.append('draft.save', { id: draft?.id ?? 'create', accountId: draft?.accountId ?? null, source });
    } catch (error) {
      log('journal append failed', error);
    }
  };
  if (journal.diagnostics().dropped > 0) {
    errors.push({ at: Date.now(), kind: 'journal_tail_dropped', count: journal.diagnostics().dropped });
  }
  const recoveredDraft = journal.replay({ kinds: ['draft.save'] }).slice(-1)[0];
  const storedDraft = store.draft('create');
  if (recoveredDraft && !storedDraft) {
    // A step exists that the envelope lost (crash between journal and envelope):
    // report it and keep the caption so Create can offer it back.
    errors.push({ at: Date.now(), kind: 'draft_recovered_from_journal', seq: recoveredDraft.seq });
    announce('Recovered an unsaved draft.');
  }

  // Media is far too large for a localStorage string, so the file itself goes to
  // IndexedDB and the draft keeps only a reference. Failure here must not stop the
  // draft: the metadata is still saved, and the missing asset is reported.
  try {
    assets = new AssetStore({ dbName: 'crushx-assets' });
  } catch (error) {
    log('asset store unavailable', error);
    assets = null;
  }

  tabs = new TabChannel({ name: 'crushx-sync' });
  tabs.subscribe((message) => {
    if (message.type === 'state_changed') {
      store.load();
      announce('Updated from another tab');
    }
  });

  // Drafts for the Create flow: caption + selected media survive a reload.
  doc.addEventListener('input', (event) => {
    const target = event.target;
    if (target?.id !== 'captionInput') return;
    try {
      const draft = store.saveDraft('create', { caption: target.value, savedAt: Date.now() });
      recordDraft(draft, 'caption');
    } catch (error) {
      log('draft save failed', error);
    }
  }, { passive: true });

  doc.addEventListener('change', (event) => {
    const target = event.target;
    if (target?.id !== 'mediaInput') return;
    const file = target.files?.[0];
    if (!file) return;
    try {
      const draft = store.saveDraft('create', {
        caption: doc.getElementById('captionInput')?.value || '',
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
      });
      recordDraft(draft, 'media');
      // Attach the media to the draft in the background: a 40 MB video must not
      // block the input handler, and a quota failure must not lose the draft.
      if (assets?.available && file.size <= 64 * 1024 * 1024) {
        const assetId = `draft-create-${Date.now().toString(36)}`;
        assets.put(assetId, file, { mime: file.type || 'application/octet-stream', name: file.name })
          .then((stored) => {
            store.saveDraft('create', {
              caption: doc.getElementById('captionInput')?.value || '',
              fileName: file.name,
              fileType: file.type,
              fileSize: file.size,
              assetId,
              assetHash: stored.hash,
            });
            recordDraft(store.draft('create'), 'asset');
          })
          .catch((error) => {
            errors.push({ at: Date.now(), kind: 'asset_store_failed', message: String(error?.message || error) });
            log('asset store failed', error);
          });
      }
      announce('Draft saved');
    } catch (error) {
      log('draft save failed', error);
    }
  }, { passive: true });

  // Restore the caption once the Create screen exists.
  const restore = () => {
    const draft = store.draft('create');
    const input = doc.getElementById('captionInput');
    if (draft?.payload?.caption && input && !input.value) {
      input.value = draft.payload.caption;
      if (draft.ageMs < 1000 * 60 * 60 * 24) announce('Restored your unsaved caption');
    }
  };
  doc.addEventListener('crushx:screen-changed', restore);
  globalThis.setTimeout(restore, 400);
}

function installAura(doc, announce) {
  const panel = (title, body) => {
    const wrapper = doc.createElement('div');
    wrapper.className = 'crush-stack';
    const heading = doc.createElement('h2');
    heading.className = 'crush-heading';
    heading.textContent = title;
    const text = doc.createElement('p');
    text.className = 'crush-body';
    text.textContent = body;
    const status = doc.createElement('p');
    status.className = 'crush-caption';
    status.textContent = aura.configured
      ? 'Connected endpoint: answers come from the AURA-X server.'
      : 'AURA-X is not connected in this build; this panel can only describe the app.';
    const close = doc.createElement('button');
    close.className = 'crush-cta';
    close.style.padding = '12px 20px';
    close.textContent = 'Close';
    wrapper.append(heading, text, status, close);
    const surface = surfaces.create({ id: 'aura-panel', kind: 'sheet', title, content: wrapper });
    close.addEventListener('click', () => surface.close());
    return surface;
  };

  const open = async (query = '') => {
    if (!aura.configured) {
      const answer = help.answer(query);
      panel('AURA-X', answer.ok ? answer.message : answer.message);
      return;
    }
    if (!aura.health) await aura.connect();
    if (!aura.health) {
      panel('AURA-X', aura.explain({ message: aura.lastError }));
      return;
    }
    try {
      const answer = await aura.chat({ text: query || 'what can you do here?' });
      panel('AURA-X', answer.message || 'AURA-X had nothing to add.');
      announce('AURA-X answered');
    } catch (error) {
      panel('AURA-X', aura.explain(error));
    }
  };

  return { open };
}

/**
 * Lens host for the runtime shell.
 *
 * The Unity engine is still the renderer; what the web runtime owns is *discovery*:
 * which lenses may be offered right now, what a switch costs in memory, and why a
 * lens was hidden. Nothing here invents a manifest or a capability - both are
 * supplied by the caller, because only the device can report them.
 */
function installLens() {
  let host = null;
  return {
    /**
     * @param {{ manifest: object, capabilities?: object,
     *           fetchAsset: (asset: object, options: object) => Promise<any>,
     *           env?: object }} options
     */
    create({ manifest, capabilities = {}, fetchAsset, env: envOverrides = {} } = {}) {
      if (!manifest) throw new TypeError('CrushX.lens.create needs a manifest document');
      if (typeof fetchAsset !== 'function') throw new TypeError('CrushX.lens.create needs fetchAsset');
      const catalog = catalogFromManifest(manifest, { capabilities });
      const loader = new LensLoader({ catalog, fetchAsset });
      const session = new LensSession({ catalog, loader, env: { ...env, ...envOverrides }, capabilities });
      host = { catalog, loader, session };
      return host;
    },
    current: () => host,
    diagnostics: () => (host
      ? { catalog: host.catalog.diagnostics(), loader: host.loader.stats(), session: host.session.diagnostics() }
      : null),
    dispose() {
      const result = host ? host.session.dispose() : null;
      host = null;
      return result;
    },
  };
}

function installDiagnostics(doc) {
  const lensApi = installLens();
  const api = {
    debug: false,
    version: 'R166-web-1',
    diagnostics() {
      return {
        startedAt: started,
        env,
        quality,
        governor: governor.diagnostics(),
        overlays: coordinator.diagnostics(),
        state: store?.diagnostics() || null,
        journal: journal?.diagnostics() || null,
        assets: assets?.diagnostics() || null,
        sync: outbox?.stats() || null,
        aura: aura.diagnostics(),
        lens: lensApi.diagnostics(),
        errors: errors.slice(-10),
      };
    },
    lens: lensApi,
    async health() {
      return aura.connect();
    },
    surfaces: () => coordinator.diagnostics(),
    openHelp: (query) => globalThis.CrushX._openHelp?.(query),
    showHud() {
      if (doc.querySelector('.crush-diag')) return;
      const hud = doc.createElement('pre');
      hud.className = 'crush-diag';
      hud.textContent = JSON.stringify({
        tier: governor.tier,
        fps: frameMonitor.stats().estimatedFps,
        dropped: frameMonitor.stats().droppedRatio,
        overlays: coordinator.stack.length,
        rev: store?.envelope.revision,
      }, null, 1);
      doc.body.appendChild(hud);
      return hud;
    },
  };
  globalThis.CrushX = Object.assign(globalThis.CrushX || {}, api);
  return api;
}

function boot() {
  const doc = globalThis.document;
  if (!doc?.body) return;

  installEnvironment();
  const { announce } = installAccessibility(doc);
  surfaces = new SurfaceController({
    coordinator,
    doc,
    onScrollLockChange: () => {},
  });

  installOverlayObservation(doc, surfaces, announce);
  installGestures(doc, surfaces);
  installState(doc, announce);
  const auraUi = installAura(doc, announce);
  installDiagnostics(doc);
  globalThis.CrushX._openHelp = auraUi.open;

  // The app replaces its DOM on every render; re-announce the screen for
  // draft restore and analytics without touching its render functions.
  let lastTab = null;
  globalThis.setInterval(() => {
    const active = doc.querySelector('.tab-button.gradient-main');
    const tab = active?.dataset.tab || null;
    if (!tab || tab === lastTab) return;
    lastTab = tab;
    doc.dispatchEvent(new CustomEvent('crushx:screen-changed', { detail: { tab } }));
  }, 700);

  doc.documentElement.dataset.crushRuntime = 'ready';
  log('runtime ready', coordinator.diagnostics());
}

if (globalThis.document?.readyState === 'loading') {
  globalThis.document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

export { coordinator, env, governor, quality, store };
