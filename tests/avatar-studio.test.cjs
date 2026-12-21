// node --test tests/avatar-studio.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('index.html');
const studio = read('avatar-studio.js');
const css = read('avatar-studio.css');
const profile = read('app-improvements.js');
const core = require('../avatar-core.js');

function loadStudio() {
  const stubWindow = {
    CrushXAvatarCore: core,
    document: { addEventListener() {}, querySelectorAll() { return []; } },
    bindRepairEvents() {},
    addEventListener() {},
    devicePixelRatio: 1,
    getState: () => ({ currentUserId: 'me' })
  };
  // Fresh module instance per test through the global window stub.
  delete require.cache[require.resolve('../avatar-studio.js')];
  global.window = stubWindow;
  try { require('../avatar-studio.js'); } finally { delete global.window; }
  return stubWindow.CrushXAvatarStudio;
}

test('studio module loads on the app after core and every bindRepairEvents provider', () => {
  assert.match(html, /<script src="\.\/avatar-core\.js"><\/script>/);
  assert.match(html, /<script src="\.\/avatar-studio\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/avatar-studio\.css"/);
  assert.ok(html.indexOf('avatar-core.js') < html.indexOf('avatar-studio.js'), 'core must load first');
  assert.ok(html.lastIndexOf('avatar-studio.js') > html.lastIndexOf('app-improvements.js'),
    'studio must load after app-improvements so the event wrapper composes');
  assert.ok(html.lastIndexOf('avatar-studio.js') > html.lastIndexOf('aura-x-assistant.js'),
    'studio must load after aura-x-assistant so both bindRepairEvents wrappers compose');
});

test('own profile exposes Avatar Studio entry and portrait slot', () => {
  assert.match(profile, /data-avatar-studio/);
  assert.match(profile, /data-cx-avatar-pic/);
  assert.match(profile, /canvas data-cx-avatar-pic[^>]*aria-label="Your saved 3D avatar"/);
  // Existing profile controls keep their hooks.
  assert.match(profile, /data-edit-sample/);
  assert.match(profile, /data-profile-filter="reposts"/);
});

test('studio exposes control schema whose paths all exist on a valid avatar', () => {
  const api = loadStudio();
  assert.ok(api, 'CrushXAvatarStudio must be exposed');
  const controls = api.controls();
  assert.ok(controls.length >= 30, 'expected a full customization schema, got ' + controls.length);
  const groups = api.groups();
  for (const required of ['Face', 'Skin', 'Eyes', 'Hair', 'Body', 'Outfit', 'Accessories', 'Expressions', 'Presets', 'Export']) {
    assert.ok(groups.includes(required), 'missing group ' + required);
  }
  const getPath = (obj, p) => p.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
  for (const control of controls) {
    const value = getPath(core.defaultAvatar(), control.path);
    assert.notEqual(value, undefined, control.path + ' must exist on the avatar schema');
    assert.equal(typeof control.label, 'string');
    if (control.type === 'select') {
      assert.ok(control.options.includes(value), control.path + ' default must be in options');
    }
    if (control.type === 'swatch') {
      assert.ok(control.colors.includes(value) || /^#[0-9a-f]{6}$/i.test(value),
        control.path + ' default must be a listed swatch or hex color');
    }
  }
});

test('every control path survives validation when applied', () => {
  const api = loadStudio();
  const setPath = (obj, p, v) => {
    const keys = p.split('.');
    let acc = obj;
    for (let i = 0; i < keys.length - 1; i++) acc = acc[keys[i]];
    acc[keys[keys.length - 1]] = v;
  };
  for (const control of api.controls()) {
    const avatar = core.defaultAvatar();
    if (control.type === 'range') setPath(avatar, control.path, 0.73);
    else if (control.type === 'toggle') setPath(avatar, control.path, true);
    else if (control.type === 'select') setPath(avatar, control.path, control.options[control.options.length - 1]);
    else if (control.type === 'swatch') setPath(avatar, control.path, control.colors[control.colors.length - 1]);
    assert.deepEqual(core.validateAvatar(avatar), [], control.path + ' must stay valid');
    const mesh = core.createRenderableAvatar(avatar);
    assert.ok(mesh.triangleCount > 500, control.path + ' must still build a mesh');
  }
});

test('mood API maps through the AURA-X expression table', () => {
  const api = loadStudio();
  assert.equal(typeof api.applyMood, 'function');
  assert.equal(core.expressionForMood('happy'), 'smile');
  assert.equal(core.expressionForMood('unknown'), 'neutral');
  assert.equal(typeof api.setExpression, 'function');
  assert.equal(typeof api.isOpen, 'function');
  assert.equal(api.isOpen(), false);
});

test('studio is privacy-preserving: no camera, no network, no biometric storage', () => {
  for (const forbidden of ['getUserMedia', 'mediaDevices', 'XMLHttpRequest', 'fetch(', 'RTCPeerConnection']) {
    assert.ok(!studio.includes(forbidden), 'studio must not reference ' + forbidden);
  }
  // localStorage only through the account-scoped store helper and one optional
  // expression-pref key; no raw biometric or face data keys.
  assert.ok(!/localStorage\.(get|set)Item\(['"][^'"]*face/i.test(studio), 'no face-data storage keys');
  assert.match(studio, /Manual expression previews\. These are not face tracking/);
  assert.match(studio, /no camera is used/);
  // Persistence goes through the account-scoped store.
  assert.match(studio, /createAvatarStore/);
});

test('studio keeps existing app navigation and dialog contracts intact', () => {
  // Profile filters and sample edit button remain (repost/story tests depend on them).
  assert.match(profile, /data-profile-filter="posts"/);
  assert.match(profile, /data-profile-filter="saved"/);
  assert.match(profile, /data-edit-sample/);
  // The studio overlay is its own dialog and never hijacks the app dialog.
  assert.match(studio, /setAttribute\('role', 'dialog'\)/);
  assert.match(studio, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(studio, /aria-label', 'Close Avatar Studio'/);
  assert.match(studio, /dataset\.cxExpressionIgnore/);
  // No new bottom-nav tabs: the mobile tab table stays exactly as home-ui pins it.
  const mobile = html.match(/const mobileTabs = \[([\s\S]*?)\];/)?.[1] || '';
  assert.deepEqual(Array.from(mobile.matchAll(/\['([^']+)'/g), m => m[1]),
    ['home', 'reels', 'messages', 'discover', 'profile']);
});

test('studio styles ship with reduced-motion and desktop layout support', () => {
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /@media \(min-width: 900px\)/);
  assert.match(css, /\.cx-avatar-studio/);
  assert.match(css, /touch-action: none/);
  assert.match(css, /height: 100dvh/);
  assert.match(css, /overflow-x: auto/);
  assert.match(css, /scroll-snap-type: x proximity/);
  assert.ok(css.includes('env(safe-area-inset-bottom, 0px)'));
  assert.match(css, /min-height: 0/);
  assert.ok(studio.includes("root.visualViewport.addEventListener('resize'"));
  assert.ok(studio.includes("root.removeEventListener('resize', viewportResizeHandler"));
});

test('export surface: PNG, sticker, GLB, JSON import and feature-detected video', () => {
  assert.match(studio, /Download PNG/);
  assert.match(studio, /Download transparent PNG \(sticker\)/);
  assert.match(studio, /Download GLB/);
  assert.match(studio, /Download avatar JSON/);
  assert.match(studio, /Import avatar JSON/);
  assert.match(studio, /pickRecordingMime/);
  assert.match(studio, /MediaRecorder/);
  // Video must degrade to an explicit unavailable state, never fake success.
  assert.match(studio, /Video export unavailable in this browser/);
  assert.match(studio, /It shows the preview render, not camera footage/);
  // Oversized imports are rejected before parsing.
  assert.match(studio, /larger than 64 KB/);
});

test('gesture and accessibility affordances are present', () => {
  for (const handler of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'dblclick']) {
    assert.ok(studio.includes(handler), 'missing gesture ' + handler);
  }
  assert.match(studio, /setPointerCapture/);
  assert.match(studio, /aria-label', 'Undo'/);
  assert.match(studio, /setAttribute\('role', 'status'\)/);
  assert.match(studio, /setAttribute\('aria-live', 'polite'\)/);
  assert.match(studio, /Escape/);
});
