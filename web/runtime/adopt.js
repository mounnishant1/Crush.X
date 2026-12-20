/**
 * Adoption API - the surface production modules migrate onto.
 *
 * Crush.X production is 45 root-level classic scripts, each carrying its own
 * copy of the same four primitives: a body-overflow save/restore pair, a
 * `requestAnimationFrame` chain, a touch handler, and an ad-hoc storage envelope.
 * Those copies are where the bugs are: nested overlays leak the scroll lock, rAF
 * chains keep running on hidden tabs, touch handlers fight each other, and every
 * module invents its own localStorage format.
 *
 * Rather than rewrite 600 KB of module internals, the modules call into this
 * facade. Every method:
 *   - works with zero dependencies (degrades to the platform primitive),
 *   - is safe to call before boot finishes,
 *   - never throws into the caller's event handler.
 *
 * Exposed in the bundle as `CrushXRuntime.lockScroll()` etc. and as the
 * `CrushXRuntime.adopt` object.
 */

import { ScrollLedger } from './overlays.js';
import { VelocityTracker } from './gestures.js';

export const ADOPT_VERSION = 1;

/**
 * One scroll ledger per document.
 *
 * Two independent locks that both write `body.style.overflow` cannot compose: the
 * second one captures "hidden" as the value to restore and puts it back after the
 * first has finished, which leaves the page stuck. The coordinator and the
 * adoption API share this ledger so every lock in the app is one token.
 */
const LEDGERS = new WeakMap();

export function scrollLedgerFor(doc) {
  if (!doc) return new ScrollLedger(() => '');
  let ledger = LEDGERS.get(doc);
  if (!ledger) {
    ledger = new ScrollLedger((action, saved) => {
      const body = doc.body;
      if (!body) return '';
      if (action === 'lock') {
        const previous = body.style.overflow;
        body.style.overflow = 'hidden';
        return previous;
      }
      body.style.overflow = saved ?? '';
      return '';
    });
    LEDGERS.set(doc, ledger);
  }
  return ledger;
}

/** Shared, single-instance animation pump with visibility pause. */
class AdoptFrames {
  constructor(doc) {
    this.doc = doc;
    this.tasks = new Set();
    this.running = false;
    this.hidden = false;
    this.last = 0;
    this._tick = this._tick.bind(this);
    this._onVisibility = () => {
      this.hidden = Boolean(this.doc?.hidden);
      if (this.hidden) this._stop();
      else if (this.tasks.size) this._start();
    };
    try {
      this.doc?.addEventListener?.('visibilitychange', this._onVisibility);
    } catch {
      /* no document */
    }
  }

  get raf() {
    const win = this.doc?.defaultView;
    return typeof win?.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : null;
  }

  _start() {
    if (this.running || this.hidden) return;
    this.running = true;
    this.last = 0;
    const raf = this.raf;
    if (!raf) return; // Node: callers drive frames themselves
    const loop = (ts) => {
      if (!this.running) return;
      this._tick(ts);
      if (this.running) raf(loop);
    };
    raf(loop);
  }

  _stop() {
    this.running = false;
  }

  _tick(ts = 0) {
    const dt = this.last ? Math.min(0.05, (ts - this.last) / 1000) : 0;
    this.last = ts;
    for (const task of [...this.tasks]) {
      if (!this.tasks.has(task)) continue;
      if (task.once) this.tasks.delete(task);
      try {
        task.fn(dt, ts);
      } catch (error) {
        this.tasks.delete(task);
        console.error('[crushx] frame task failed', error);
      }
    }
    if (!this.tasks.size) this._stop();
  }

  add(fn, { once = false } = {}) {
    const task = { fn, once };
    this.tasks.add(task);
    this._start();
    return () => this.tasks.delete(task);
  }

  get size() {
    return this.tasks.size;
  }
}

/**
 * Versioned, revision-checked wrapper over one localStorage key.
 * A tab holding an older revision cannot clobber a newer one (stale-write
 * protection) and unknown versions are reported instead of guessed at.
 */
export class AdoptStorage {
  constructor({ storage, key, version = 1, migrate = null, now = () => Date.now() }) {
    this.storage = storage;
    this.key = key;
    this.version = version;
    this.migrate = migrate;
    this.now = now;
    this.revision = 0;
    this.lastConflict = null;
  }

  read(fallback = null) {
    try {
      const raw = this.storage?.getItem(this.key);
      if (!raw) return fallback;
      const envelope = JSON.parse(raw);
      if (!envelope || typeof envelope !== 'object') return fallback;
      this.revision = Number(envelope.revision) || 0;
      if (envelope.version === this.version) return envelope.data;
      if (typeof this.migrate === 'function') {
        const migrated = this.migrate(envelope.data, envelope.version);
        if (migrated !== undefined) return migrated;
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  write(data) {
    try {
      const raw = this.storage?.getItem(this.key);
      const current = raw ? Number(JSON.parse(raw)?.revision) || 0 : 0;
      if (current > this.revision) {
        this.lastConflict = { reason: 'stale_write', stored: current, local: this.revision };
        return { ok: false, ...this.lastConflict };
      }
      const revision = Math.max(current, this.revision) + 1;
      this.storage.setItem(
        this.key,
        JSON.stringify({ version: this.version, revision, savedAt: this.now(), data }),
      );
      this.revision = revision;
      this.lastConflict = null;
      return { ok: true, revision };
    } catch (error) {
      return { ok: false, reason: 'unavailable', error: String(error?.message || error) };
    }
  }

  clear() {
    try {
      this.storage?.removeItem(this.key);
      this.revision = 0;
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Build the adoption API.
 *
 * `coordinator` and `governor` are optional: when the shared runtime is booted
 * they make overlays and quality tier authoritative; when they are absent the
 * facade still behaves correctly on its own.
 */
export function createAdoptAPI({
  doc = typeof document !== 'undefined' ? document : null,
  coordinator = null,
  governor = null,
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  const ledger = scrollLedgerFor(doc);

  const frames = new AdoptFrames(doc);
  const overlays = new Map();

  const api = {
    version: ADOPT_VERSION,

    /** Lock background scrolling; returns an idempotent release. */
    lockScroll() {
      return ledger.lock();
    },

    get scrollLockDepth() {
      return ledger.depth;
    },

    /** Run `fn` on the next shared frame. Returns a cancel function. */
    frame(fn) {
      return frames.add(fn, { once: true });
    },

    /** Run `step(dt, ts)` every frame until the returned function is called. */
    loop(step) {
      return frames.add(step, { once: false });
    },

    get frameCount() {
      return frames.size;
    },

    /** Whether the document is currently visible (true when unknown). */
    isVisible() {
      const state = doc?.visibilityState;
      if (typeof state === 'string') return state !== 'hidden';
      return doc?.hidden !== true;
    },

    /**
     * Wrap a timer/interval callback so it does nothing while the tab is hidden.
     * Hidden tabs still fire `setInterval`, which is how a background Reels
     * viewer keeps waking the CPU 12 times a second on a phone. The wrapper keeps
     * the timer id and the callback signature, so `clearInterval` still works.
     */
    guardVisible(fn, options = {}) {
      if (typeof fn !== 'function') return fn;
      const api = this;
      const shouldRun = typeof options.when === 'function' ? options.when : null;
      let skipped = 0;
      const wrapped = function guardedVisible(...args) {
        const visible = shouldRun ? Boolean(shouldRun()) : api.isVisible();
        if (!visible) {
          skipped += 1;
          return undefined;
        }
        return fn.apply(this, args);
      };
      wrapped.skipped = () => skipped;
      wrapped.unwrap = fn;
      return wrapped;
    },

    /**
     * Register an app-owned overlay element with the shared coordinator.
     * The app keeps showing/hiding it; this only makes stacking, Back, focus and
     * scroll lock behave. Returns a release function.
     */
    overlay(element, options = {}) {
      if (!element) return () => false;
      const id = options.id || element.id || `surface-${overlays.size + 1}`;
      let entry = null;
      try {
        entry = coordinator?.open?.({
          id,
          kind: options.kind || 'sheet',
          modal: options.modal !== false,
          dismissible: options.dismissible !== false,
          focus: element,
        }) || null;
      } catch {
        entry = null;
      }
      const release = api.lockScroll();
      let done = false;
      const close = () => {
        if (done) return false;
        done = true;
        try {
          if (entry) coordinator.close(entry);
        } catch {
          /* coordinator already reset */
        }
        release();
        overlays.delete(element);
        return true;
      };
      overlays.set(element, { id, close });
      return close;
    },

    /** Close a previously registered overlay. */
    releaseOverlay(element) {
      const record = overlays.get(element);
      return record ? record.close() : false;
    },

    /**
     * Finger-following drag with axis arbitration and velocity handoff.
     * Handles pointer events where available and falls back to touch.
     */
    drag(element, handlers = {}) {
      if (!element?.addEventListener) return () => {};
      const {
        axis = 'y',
        threshold = 72,
        dismissVelocity = 520,
        // Which way the finger must travel to dismiss. 'positive' (the default)
        // is a sheet dragged down/right; 'negative' is a banner flicked up/left;
        // 'either' accepts both. Without this the helper could only ever dismiss
        // in one direction, which silently inverted the gesture it replaced.
        dismissDirection = 'positive',
        onStart,
        onMove,
        onEnd,
        onDismiss,
      } = handlers;
      const tracker = new VelocityTracker({ windowMs: 90 });
      let active = false;
      let startX = 0;
      let startY = 0;
      let lastX = 0;
      let lastY = 0;

      const point = (event) => {
        const t = event.touches?.[0] || event.changedTouches?.[0] || event;
        return { x: t.clientX ?? 0, y: t.clientY ?? 0 };
      };

      const begin = (event) => {
        if (active) return;
        const { x, y } = point(event);
        active = true;
        startX = x;
        startY = y;
        lastX = x;
        lastY = y;
        tracker.reset();
        tracker.add(axis === 'x' ? x : y, now());
        onStart?.({ x, y });
      };

      const move = (event) => {
        if (!active) return;
        const { x, y } = point(event);
        lastX = x;
        lastY = y;
        tracker.add(axis === 'x' ? x : y, now());
        const dx = x - startX;
        const dy = y - startY;
        const delta = axis === 'x' ? dx : dy;
        onMove?.({ dx, dy, delta });
        if (Math.abs(delta) > 6 && event.cancelable) event.preventDefault();
      };

      const end = () => {
        if (!active) return;
        active = false;
        const dx = lastX - startX;
        const dy = lastY - startY;
        const delta = axis === 'x' ? dx : dy;
        const velocity = tracker.velocity(now());
        const travel = dismissDirection === 'negative' ? -delta : delta;
        const speed = dismissVelocity < 0 ? -dismissVelocity : dismissVelocity;
        // Velocity is signed the same way as travel, so negate it for an
        // upward/leftward flick instead of comparing a negative to a positive.
        const velocityForDirection = dismissDirection === 'negative' ? -velocity : velocity;
        const dismiss =
          typeof onDismiss === 'function' &&
          (dismissDirection === 'either'
            ? Math.abs(delta) > threshold || Math.abs(velocity) > speed
            : travel > threshold || velocityForDirection > speed);
        if (dismiss) onDismiss({ dx, dy, delta, velocity });
        else onEnd?.({ dx, dy, delta, velocity, settled: true });
      };

      const cancel = () => {
        if (!active) return;
        active = false;
        onEnd?.({ dx: 0, dy: 0, delta: 0, velocity: 0, cancelled: true });
      };

      element.addEventListener('pointerdown', begin, { passive: true });
      element.addEventListener('pointermove', move, { passive: false });
      element.addEventListener('pointerup', end, { passive: true });
      element.addEventListener('pointercancel', cancel, { passive: true });
      element.addEventListener('touchstart', begin, { passive: true });
      element.addEventListener('touchmove', move, { passive: false });
      element.addEventListener('touchend', end, { passive: true });
      element.addEventListener('touchcancel', cancel, { passive: true });

      return () => {
        element.removeEventListener('pointerdown', begin);
        element.removeEventListener('pointermove', move);
        element.removeEventListener('pointerup', end);
        element.removeEventListener('pointercancel', cancel);
        element.removeEventListener('touchstart', begin);
        element.removeEventListener('touchmove', move);
        element.removeEventListener('touchend', end);
        element.removeEventListener('touchcancel', cancel);
      };
    },

    /** Versioned, stale-write-protected storage for one module key. */
    storage(key, options = {}) {
      return new AdoptStorage({
        storage: doc?.defaultView?.localStorage ?? null,
        key,
        ...options,
        now,
      });
    },

    /** Current adaptive quality tier (balanced when the governor is absent). */
    tier() {
      return governor?.tier || 'balanced';
    },

    diagnostics() {
      return {
        version: ADOPT_VERSION,
        scrollLock: ledger.depth,
        frames: frames.size,
        overlays: overlays.size,
        tier: api.tier(),
      };
    },
  };

  return api;
}
