/**
 * DOM integration tests (jsdom).
 *
 * Two targets, both real:
 *   1. a fixture document that mirrors the production overlay pattern
 *      (`hidden` class toggling) - deterministic, no external assets
 *   2. the production `index.html` when a checkout is available at
 *      $CRUSHX_PROD_TREE (or /tmp/prod), with its own scripts NOT executed so
 *      the runtime is the only thing under test
 *
 * These are DOM-level tests: real elements, real events, real MutationObserver,
 * real localStorage. They are still not a browser (no layout, no compositor, no
 * rAF timing), so nothing here is evidence of frame rate or device behaviour.
 */

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test, { afterEach } from 'node:test';

let JSDOM;
try {
  ({ JSDOM } = await import('jsdom'));
} catch {
  JSDOM = null;
}

const runtimeSource = (() => {
  try {
    return readFileSync(new URL('../../integration/crushx-runtime.iife.js', import.meta.url), 'utf8');
  } catch {
    return null;
  }
})();

const prodTree = process.env.CRUSHX_PROD_TREE || '/tmp/prod';
const prodIndex = `${prodTree}/index.html`;

if (process.env.DEBUG_SKIP) console.log('SKIPREASON', JSON.stringify(skipReason));
const skipReason = !JSDOM
  ? 'jsdom not installed (npm i -D jsdom)'
  : !runtimeSource
    ? 'runtime bundle missing (node integration/build-iife.mjs)'
    : null;

afterEach(closeAll);

const requireEnv = () => {
  if (skipReason) {
    console.log(`# skipped: ${skipReason}`);
    return false;
  }
  return true;
};

const FIXTURE = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
  <div id="app" class="min-h-screen">
    <nav><button class="tab-button gradient-main" data-tab="home">Home</button>
    <button class="tab-button" data-tab="create">Create</button></nav>
    <section id="createScreen"><input id="captionInput" /><input id="mediaInput" type="file" /></section>
  </div>
  <div id="authOverlay" class="fixed inset-0 hidden"><p>auth</p></div>
  <div id="confirmationModal" class="fixed inset-0 hidden"><p>confirm</p></div>
</body></html>`;

const openWindows = [];
function boot(html, { url = 'https://crushx.test/', reducedMotion = false, runAppScripts = false, seed = null } = {}) {
  const dom = new JSDOM(html, {
    url,
    runScripts: runAppScripts ? 'dangerously' : 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  // Seed storage *before* the runtime boots: the runtime reads localStorage while
  // initialising, so copying bytes in afterwards tests nothing.
  if (seed) Object.entries(seed).forEach(([key, value]) => window.localStorage.setItem(key, value));
  // jsdom has no rAF-driven paint loop and no matchMedia: provide the minimum the
  // runtime expects, and record what it asked for.
  window.matchMedia = (query) => ({
    matches: reducedMotion && query.includes('reduce'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  window.scrollTo = () => {};
  window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(window.performance.now()), 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  window.eval(runtimeSource);
  openWindows.push(dom);
  return { dom, window };
}

/** jsdom timers keep the event loop alive; close every window after each test. */
function closeAll() {
  while (openWindows.length) {
    try {
      openWindows.pop().window.close();
    } catch {
      /* already closed */
    }
  }
}

test('runtime boots in a DOM and installs the accessibility scaffolding', () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  assert.equal(window.document.documentElement.dataset.crushRuntime, 'ready');
  assert.ok(window.document.querySelector('.crush-skip-link'), 'skip link missing');
  const live = window.document.querySelector('[role="status"][aria-live="polite"]');
  assert.ok(live, 'live region missing');
  assert.ok(window.CrushX, 'diagnostics API missing');
  const diag = window.CrushX.diagnostics();
  assert.ok(diag.env.sizeClass);
  assert.ok(['minimal', 'balanced', 'high', 'ultra'].includes(diag.quality.tier));
});

test('app-owned overlay is observed through its class toggle', () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  const overlay = window.document.getElementById('authOverlay');
  assert.equal(window.CrushXRuntime.coordinator.stack.length, 0);

  overlay.classList.remove('hidden');
  return new Promise((resolve) => setTimeout(() => {
    const stack = window.CrushXRuntime.coordinator.stack;
    assert.equal(stack.length, 1, `expected 1 surface, got ${JSON.stringify(stack)}`);
    assert.equal(stack[0].id, 'auth-overlay');
    assert.equal(stack[0].modal, true);
    assert.equal(window.document.body.style.overflow, 'hidden', 'scroll not locked');

    overlay.classList.add('hidden');
    setTimeout(() => {
      assert.equal(window.CrushXRuntime.coordinator.stack.length, 0);
      assert.equal(window.document.body.style.overflow, '');
      resolve();
    }, 0);
  }, 0));
});

test('Escape closes a dismissible app modal and restores scroll', async () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  const modal = window.document.getElementById('confirmationModal');
  modal.classList.remove('hidden');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(window.CrushXRuntime.coordinator.stack.length, 1);

  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  // The coordinator closes its record; the app still owns visibility, which is
  // why the runtime must not force-hide elements it does not own.
  assert.equal(window.CrushXRuntime.coordinator.stack.length, 0);
  assert.equal(window.document.body.style.overflow, '');
});

test('captions are drafted to localStorage and survive a reload', async () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  const input = window.document.getElementById('captionInput');
  input.value = 'golden hour';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));

  const raw = window.localStorage.getItem('crushx_runtime_state');
  assert.ok(raw, 'nothing persisted');
  // The app's own key must stay untouched: it is not ours to rewrite.
  assert.equal(window.localStorage.getItem('crushx_single_file_state'), null);
  const saved = JSON.parse(raw);
  const drafts = Object.values(saved.drafts || {});
  assert.equal(drafts.length, 1, `drafts: ${JSON.stringify(saved.drafts)}`);
  assert.equal(drafts[0].payload.caption, 'golden hour');

  // Same origin + same storage: a fresh document must see the draft.
  const reopened = boot(FIXTURE);
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    reopened.window.localStorage.setItem(key, window.localStorage.getItem(key));
  }
  const store = reopened.window.CrushXRuntime.store();
  store.load();
  const draft = store.draft('create');
  assert.ok(draft, 'draft lost across reload');
  assert.equal(draft.payload.caption, 'golden hour');
});

test('draft edits are journaled with checksums, and a torn tail is dropped on reboot', async () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  const input = window.document.getElementById('captionInput');
  input.value = 'first pass';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.value = 'second pass';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));

  const raw = window.localStorage.getItem('crushx_draft_journal');
  assert.ok(raw, 'nothing journaled');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.schema, 'crushx-journal');
  assert.equal(parsed.entries.length, 2, `journal entries: ${parsed.entries.length}`);
  assert.deepEqual(parsed.entries.map((entry) => entry.seq), [1, 2]);
  assert.ok(parsed.entries.every((entry) => typeof entry.checksum === 'string' && entry.checksum.length === 8));
  assert.equal(parsed.entries[1].payload.source, 'caption');
  assert.equal(window.CrushX.diagnostics().journal.entries, 2);

  // Corrupt the tail the way a killed tab would, then reboot with that storage
  // seeded: the runtime must keep the valid head and report the drop.
  parsed.entries[1].payload.source = 'tampered';
  const restarted = boot(FIXTURE, {
    seed: { crushx_draft_journal: JSON.stringify(parsed) },
  });
  const diagnostics = restarted.window.CrushX.diagnostics();
  assert.equal(diagnostics.journal.entries, 1, 'the tampered entry and its tail must be dropped');
  assert.ok(diagnostics.journal.dropped >= 1, 'the drop must be reported, not hidden');
  assert.ok(
    diagnostics.errors.some((error) => error.kind === 'journal_tail_dropped'),
    'the boot diagnostics must record the dropped tail',
  );
});

test('reduced motion is honoured at boot', () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE, { reducedMotion: true });
  assert.equal(window.document.documentElement.dataset.reducedMotion, 'true');
  assert.ok(window.document.documentElement.classList.contains('crush-reduced-motion'));
  assert.equal(window.CrushXRuntime.quality.tier, 'minimal');
});

test('duplicate overlay opens do not stack twice', async () => {
  if (!requireEnv()) return;
  const { window } = boot(FIXTURE);
  const overlay = window.document.getElementById('authOverlay');
  overlay.classList.remove('hidden');
  overlay.classList.add('hidden');
  overlay.classList.remove('hidden');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(window.CrushXRuntime.coordinator.stack.length, 1);
});

test('production index.html keeps its overlays and ids after installation', () => {
  if (!requireEnv()) return;
  if (!existsSync(prodIndex)) return; // production checkout not present in this environment
  const html = readFileSync(prodIndex, 'utf8');
  assert.ok(html.includes('data-crushx-runtime'), 'production copy is not installed');
  const { window } = boot(html);
  assert.equal(window.document.documentElement.dataset.crushRuntime, 'ready');
  const diag = window.CrushX.diagnostics();
  assert.ok(diag.env, 'no environment snapshot from the production document');
  for (const id of ['authOverlay', 'confirmationModal', 'app']) {
    assert.ok(window.document.getElementById(id), `production document lost #${id}`);
  }
  // The production markup ships the auth overlay *visible* (its own script adds
  // `hidden` after restoreSession). With the app scripts not executed here, the
  // coordinator must have observed exactly that one surface - not zero, not two.
  const stack = window.CrushXRuntime.coordinator.stack;
  assert.equal(stack.length, 1, JSON.stringify(stack));
  assert.equal(stack[0].id, 'auth-overlay');
  assert.equal(window.document.body.style.overflow, 'hidden');
});

test('production overlay opens exactly once under the coordinator', async () => {
  if (!requireEnv()) return;
  if (!existsSync(prodIndex)) return;
  const { window } = boot(readFileSync(prodIndex, 'utf8'));
  const overlay = window.document.getElementById('authOverlay');
  overlay.classList.remove('hidden');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(window.CrushXRuntime.coordinator.stack.length, 1);
  assert.equal(window.CrushXRuntime.coordinator.stack[0].id, 'auth-overlay');
  assert.equal(window.document.body.style.overflow, 'hidden');
});
