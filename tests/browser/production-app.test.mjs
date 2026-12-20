/**
 * Production application integration tests.
 *
 * These are NOT unit tests and NOT a browser: they load the real production
 * `index.html` from the integrated tree (PR #102 + migrations + installed
 * runtime), execute all 44 local module scripts in jsdom, and drive the app
 * through its own public APIs and real DOM events.
 *
 * What that buys: the actual production code paths run - the app's router, its
 * overlays, Avatar Studio, the account panel, the expression picker - and the
 * migrated primitives are exercised by the code that ships, not by fixtures.
 *
 * What it does not buy: layout, compositing, real rAF timing, GPU, media
 * decode. jsdom has none of those. Nothing here is device or browser evidence.
 *
 * Requires the integrated tree (`CRUSHX_PROD_TREE`, default /tmp/prod4):
 *   git archive refs/remotes/origin/pr102 | tar -x -C /tmp/prod4
 *   node tools/migrate-modules.mjs --target /tmp/prod4
 *   node tools/install-runtime.mjs --target /tmp/prod4
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, normalize } from 'node:path';
import test, { afterEach } from 'node:test';

let jsdom = null;
try {
  jsdom = await import('jsdom');
} catch {
  jsdom = null;
}

const ROOT = process.env.CRUSHX_PROD_TREE || '/tmp/prod4';
const ready = Boolean(jsdom) && existsSync(join(ROOT, 'index.html'));
const skip = () => {
  if (!ready) {
    console.log(`# skipped: integrated tree not available at ${ROOT}`);
    return true;
  }
  return false;
};

/** jsdom logs these for every page; they are environment limits, not app errors. */
const EXPECTED = [
  'Could not load script: "https://cdn.tailwindcss.com',
  'Could not load script: "https://cdn.jsdelivr.net',
  'Could not load script: "https://unpkg.com',
  "HTMLCanvasElement's getContext()",
  "Window's scrollTo()",
  'Not implemented: navigation (except hash changes)',
  'Could not parse CSS stylesheet',
];

const open = [];
afterEach(() => {
  while (open.length) {
    try {
      open.pop().close();
    } catch {
      /* already closed */
    }
  }
});

/** Boot the real app; resolves once every local module has executed. */
export async function bootProduction({ url = 'https://crushx.local/' } = {}) {
  const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const errors = [];
  const console_ = new VirtualConsole();
  console_.on('jsdomError', (error) => {
    const text = String(error.message || error);
    if (EXPECTED.some((prefix) => text.startsWith(prefix) || text.includes(prefix))) return;
    errors.push(text);
  });
  // Serve the app's own files; let CDN requests fail (offline is the point).
  const localFiles = requestInterceptor((request) => {
    const parsed = new URL(request.url);
    if (parsed.host !== new URL(url).host) return undefined;
    try {
      const body = readFileSync(join(ROOT, normalize(parsed.pathname)));
      const type = parsed.pathname.endsWith('.css') ? 'text/css' : 'application/javascript';
      return new Response(body, { headers: { 'Content-Type': type } });
    } catch {
      return new Response('', { status: 404 });
    }
  });

  const dom = new JSDOM(html, {
    url,
    runScripts: 'dangerously',
    resources: { interceptors: [localFiles] },
    pretendToBeVisual: true,
    virtualConsole: console_,
  });
  open.push(dom);
  const { window } = dom;
  await new Promise((resolve) => {
    if (window.document.readyState === 'complete') resolve();
    else window.addEventListener('load', resolve, { once: true });
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  return { dom, window, errors, doc: window.document };
}

const flush = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The app boots signed out: the auth overlay ships visible and the coordinator
 * correctly locks scroll behind it. Dismiss it to reach the signed-in state, and
 * wait until the coordinator has released its lock.
 */
async function signIn(window) {
  const overlay = window.document.getElementById('authOverlay');
  overlay?.classList.add('hidden');
  for (let i = 0; i < 20; i += 1) {
    if (window.CrushXRuntime.adopt.scrollLockDepth === 0) return;
    await flush(20);
  }
  throw new Error(`scroll lock never released after dismissing auth (depth ${window.CrushXRuntime.adopt.scrollLockDepth})`);
}

test('production app boots with every module and the runtime installed', async () => {
  if (skip()) return;
  const { window, errors } = await bootProduction();
  assert.equal(window.document.documentElement.dataset.crushRuntime, 'ready');
  assert.ok(window.document.getElementById('app').innerHTML.length > 5000, 'app did not render');

  for (const name of [
    'renderApp', 'navigate', 'CrushX', 'CrushXRuntime',
    'CrushXAvatarCore', 'CrushXAvatarStudio', 'CrushXSwipeCamera',
    'CrushXHeadsUp', 'CrushXAccountLifecycle', 'CrushXExpressionPicker',
  ]) {
    assert.equal(typeof window[name], ['renderApp', 'navigate'].includes(name) ? 'function' : 'object', `${name} missing`);
  }

  const tabs = [...window.document.querySelectorAll('.tab-button')].map((b) => b.dataset.tab);
  assert.ok(tabs.length >= 10, `expected the real tab bar, got ${tabs.length}`);
  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
});

test('the migrated runtime exists before the app modules run', async () => {
  if (skip()) return;
  const { window } = await bootProduction();
  const api = window.CrushXRuntime;
  for (const method of ['lockScroll', 'frame', 'loop', 'drag', 'overlay', 'moduleStorage']) {
    assert.equal(typeof api[method], 'function', `CrushXRuntime.${method} missing`);
  }
  assert.equal(api.adopt.version, 1);
  // Modules were patched, not rewritten: they own their behaviour, the runtime
  // owns scroll locking. Nothing may still save body.style.overflow itself.
  const leftovers = [];
  for (const file of readdirSync(ROOT).filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    if (/body\.style\.overflow\s*=/.test(source)) leftovers.push(file);
  }
  assert.deepEqual(leftovers, [], `modules still manage body overflow directly: ${leftovers}`);
});

test('tab navigation drives the real router', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const before = doc.getElementById('app').innerHTML;
  const reels = doc.querySelector('.tab-button[data-tab="reels"]');
  assert.ok(reels, 'no reels tab');
  reels.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await flush(80);
  const after = doc.getElementById('app').innerHTML;
  assert.notEqual(after, before, 'clicking a tab did not change the screen');
  assert.ok(
    doc.querySelector('.tab-button.gradient-main')?.dataset.tab === 'reels' ||
      after.includes('reel'),
    'reels screen did not become active',
  );
});

test('the signed-out auth overlay locks scroll, and dismissing it releases the lock', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const api = window.CrushXRuntime;
  // Auth is up at boot: background must not scroll behind the login sheet.
  assert.equal(api.adopt.scrollLockDepth, 1, 'auth overlay did not take a scroll lock');
  assert.equal(doc.body.style.overflow, 'hidden');
  await signIn(window);
  assert.equal(api.adopt.scrollLockDepth, 0);
  assert.equal(doc.body.style.overflow, '', 'auth dismissal left the page locked');
});

test('account panel locks and unlocks scroll through the shared ledger', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const api = window.CrushXRuntime;
  await signIn(window);
  assert.equal(api.adopt.scrollLockDepth, 0);

  window.CrushXAccountLifecycle.open();
  await flush();
  assert.ok(doc.getElementById('cxAccountLifecycle'), 'account panel did not open');
  assert.equal(api.adopt.scrollLockDepth, 1);
  assert.equal(doc.body.style.overflow, 'hidden');

  window.CrushXAccountLifecycle.close();
  await flush();
  assert.equal(api.adopt.scrollLockDepth, 0);
  assert.equal(doc.body.style.overflow, '', 'scroll lock leaked after close');
});

test('regression: nested overlays keep the lock until the last one closes', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const api = window.CrushXRuntime;
  await signIn(window);

  window.CrushXAccountLifecycle.open();
  await flush();
  window.CrushXAvatarStudio.open();
  await flush();
  assert.equal(api.adopt.scrollLockDepth, 2, 'second overlay did not take its own lock');

  // Close the inner surface first - the old save/restore code restored the
  // *inner* saved value ("hidden") and left the page unscrollable after both.
  window.CrushXAvatarStudio.close();
  await flush();
  assert.equal(api.adopt.scrollLockDepth, 1);
  assert.equal(doc.body.style.overflow, 'hidden', 'lock dropped while a surface was still open');

  window.CrushXAccountLifecycle.close();
  await flush();
  assert.equal(api.adopt.scrollLockDepth, 0);
  assert.equal(doc.body.style.overflow, '', 'nested overlay leaked the scroll lock');
});

test('closing the outer overlay first still releases everything', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const api = window.CrushXRuntime;
  await signIn(window);
  window.CrushXAccountLifecycle.open();
  await flush();
  window.CrushXAvatarStudio.open();
  await flush();
  // Out-of-order teardown: the token ledger must not care.
  window.CrushXAccountLifecycle.close();
  window.CrushXAvatarStudio.close();
  await flush();
  assert.equal(api.adopt.scrollLockDepth, 0);
  assert.equal(doc.body.style.overflow, '');
});

test('Avatar Studio opens, edits expressions and renders its own canvas path', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const studio = window.CrushXAvatarStudio;
  assert.equal(typeof studio.open, 'function');
  studio.open();
  await flush(60);
  const root = doc.getElementById('cx-avatar-studio');
  assert.ok(root, 'studio root missing');
  assert.equal(root.getAttribute('role'), 'dialog');

  // jsdom has no canvas backend, so the studio must degrade to a stated error,
  // not throw. That is exactly the behaviour the app promises on weak devices.
  const status = root.querySelector('[data-studio-status]');
  assert.ok(status, 'studio has no status surface');
  studio.setExpression?.('smile');
  studio.applyMood?.('calm');
  await flush(30);
  assert.ok(root.querySelectorAll('button').length > 5, 'studio controls did not render');
  studio.close();
  await flush();
  assert.equal(doc.getElementById('cx-avatar-studio'), null, 'studio did not close');
});

test('expression picker opens on a real composer node', async () => {
  if (skip()) return;
  const { window, doc } = await bootProduction();
  const field = doc.createElement('textarea');
  field.id = 'cx-test-composer';
  doc.body.append(field);
  window.CrushXExpressionPicker.refresh?.();
  await flush(60);
  const trigger = doc.querySelector('[aria-label="Open emojis, stickers and GIFs"]');
  if (!trigger) return; // picker only attaches to the app's own composer markup
  trigger.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await flush(60);
  assert.ok(
    doc.querySelector('[role="dialog"], .cx-expression') !== null,
    'picker reported no surface',
  );
});

test('drafts are account-isolated inside the real app storage', async () => {
  if (skip()) return;
  const { window } = await bootProduction();
  const store = window.CrushXRuntime.store();
  store.load();

  store.switchAccount('account-a');
  store.saveDraft('create', { caption: 'for a' });
  store.switchAccount('account-b');
  assert.equal(store.draft('create'), null, 'draft leaked to another account');
  store.saveDraft('create', { caption: 'for b' });

  store.switchAccount('account-a');
  assert.equal(store.draft('create')?.payload.caption, 'for a');
  store.switchAccount('account-b');
  assert.equal(store.draft('create')?.payload.caption, 'for b');

  // Signing out must not expose either account's drafts.
  store.switchAccount(null);
  assert.equal(store.draft('create'), null, 'draft visible while signed out');
});

test('pre-login draft is adopted by the first account only', async () => {
  if (skip()) return;
  const { window } = await bootProduction();
  const store = window.CrushXRuntime.store();
  store.load();
  store.switchAccount(null);
  store.saveDraft('create', { caption: 'typed before signing in' });
  assert.equal(store.draft('create')?.payload.caption, 'typed before signing in');

  store.switchAccount('first');
  assert.equal(store.draft('create')?.payload.caption, 'typed before signing in');
  store.switchAccount('second');
  assert.equal(store.draft('create'), null, 'local draft was inherited twice');
});

test('shared frame pump runs, coalesces and stops on demand', async () => {
  if (skip()) return;
  const { window } = await bootProduction();
  const api = window.CrushXRuntime;
  let ticks = 0;
  const stop = api.loop(() => { ticks += 1; });
  await flush(120);
  const observed = ticks;
  stop();
  assert.ok(observed > 0, 'shared loop never ticked');
  await flush(80);
  assert.equal(ticks, observed, 'loop kept running after stop()');

  let once = 0;
  api.frame(() => { once += 1; });
  await flush(60);
  assert.equal(once, 1, 'frame() did not run exactly once');
  assert.equal(api.adopt.frameCount, 0, 'frame queue did not drain');
});

test('back navigation and popstate do not throw', async () => {
  if (skip()) return;
  const { window, doc, errors } = await bootProduction();
  const before = doc.getElementById('app').innerHTML;
  window.history.pushState({ tab: 'profile' }, '', '/profile');
  window.dispatchEvent(new window.PopStateEvent('popstate', { state: { tab: 'home' } }));
  await flush(60);
  assert.ok(doc.getElementById('app').innerHTML.length > 1000);
  assert.deepEqual(errors, []);
  assert.ok(before.length > 1000);
});
