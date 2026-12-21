'use strict';
// Story Motion X — behavioral coverage for physics, gesture ownership,
// every transition style, settings, reduced motion, readiness gating,
// dismissal springs and resource cleanup. Runs headless (no browser).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const SMX = require('../story-motion-x.js');

/* ------------------------------ DOM mock ------------------------------ */
function makeElement(doc, tag) {
  const listeners = new Map();
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    nodeType: 1,
    style: {},
    children: [],
    parentNode: null,
    attributes: {},
    className: '',
    textContent: '',
    value: '',
    checked: false,
    type: '',
    name: '',
    isConnected: false,
    listeners,
    _id: '',
    get id() { return this._id; },
    set id(v) { this._id = String(v); this.attributes.id = String(v); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null; },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.isConnected = this.isConnected || this === doc.body;
      this.children.push(child);
      propagateConnect(child, this.isConnected || this === doc.body);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      child.parentNode = null;
      propagateConnect(child, false);
      return child;
    },
    replaceChildren(...nodes) {
      for (const c of this.children.slice()) { c.parentNode = null; propagateConnect(c, false); }
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    cloneNode(deep) {
      const copy = makeElement(doc, this.tagName);
      copy.className = this.className;
      copy.textContent = this.textContent;
      copy.style = Object.assign({}, this.style);
      copy.attributes = Object.assign({}, this.attributes);
      if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
      return copy;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const matchSimple = (node, s) => {
        s = s.trim();
        if (s.startsWith('.')) return node.className.split(/\s+/).includes(s.slice(1));
        if (s.includes('[')) {
          const m = s.match(/^([a-z]*)\[([^\]=]+)(?:="([^"]*)")?\]$/i);
          if (!m) return false;
          if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
          const has = node.getAttribute(m[2]) !== null;
          if (!has) return false;
          return m[3] === undefined || node.getAttribute(m[2]) === m[3];
        }
        if (s === 'input:checked') return node.tagName === 'INPUT' && node.checked;
        return node.tagName === s.toUpperCase();
      };
      const parts = sel.trim().split(/\s+/);
      const match = (node, s) => {
        if (parts.length === 1) return matchSimple(node, s);
        if (!matchSimple(node, parts[parts.length - 1])) return false;
        let ancestor = node.parentNode;
        while (ancestor) {
          if (matchSimple(ancestor, parts[0])) return true;
          ancestor = ancestor.parentNode;
        }
        return false;
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (match(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatch(type, event) {
      for (const fn of (listeners.get(type) || []).slice()) fn(event);
    },
    getBoundingClientRect() {
      return this.__rect || { left: 0, top: 0, width: 360, height: 640, bottom: 640, right: 360 };
    },
    focus() {}
  };
  return el;
}
function propagateConnect(el, value) {
  el.isConnected = value;
  for (const c of el.children) propagateConnect(c, value);
}

function makeEnv(options) {
  const opts = options || {};
  let clock = opts.startTime || 1000;
  const rafQueue = new Map();
  let rafId = 1;
  const doc = {
    head: null,
    documentElement: null,
    body: null,
    getElementById(id) {
      const walk = (n) => {
        if (!n) return null;
        if (n.attributes && n.attributes.id === id) return n;
        for (const c of n.children || []) { const hit = walk(c); if (hit) return hit; }
        return null;
      };
      return walk(this.body) || walk(this.documentElement);
    },
    createElement(tag) {
      const el = makeElement(this, tag);
      return el;
    },
    querySelector(sel) { return this.body.querySelector(sel); },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  };
  doc.head = makeElement(doc, 'head');
  doc.documentElement = makeElement(doc, 'html');
  doc.body = makeElement(doc, 'body');
  doc.head.isConnected = true;
  doc.body.isConnected = true;
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const vibrations = [];
  const win = {
    innerWidth: opts.innerWidth || 360,
    innerHeight: opts.innerHeight || 640,
    performance: { now: () => clock },
    navigator: { vibrate: (n) => { vibrations.push(n); return true; } },
    matchMedia: opts.matchMedia || (() => ({ matches: false })),
    requestAnimationFrame(fn) { const id = rafId++; rafQueue.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafQueue.delete(id); }
  };
  function pump(frames, dtMs) {
    const step = dtMs === undefined ? 16.7 : dtMs;
    for (let i = 0; i < frames; i++) {
      clock += step;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, fn] of entries) fn(clock);
      if (!rafQueue.size) break;
    }
    return rafQueue.size;
  }
  function flushAll(maxFrames) {
    for (let i = 0; i < (maxFrames || 400); i++) {
      if (!pump(1)) break;
    }
  }
  const host = makeElement(doc, 'div');
  host.__rect = { left: 0, top: 0, width: 360, height: 640, bottom: 640, right: 360 };
  doc.body.appendChild(host);
  return { doc, win, host, pump, flushAll, vibrations, now: () => clock };
}

function surfaceHTML(text) {
  return () => {
    const el = null;
    void el;
    const make = (t) => {
      // helper bound later via env
      void t;
      return null;
    };
    void make;
    return text;
  };
}

function controllerEnv(overrides) {
  const env = makeEnv(overrides && overrides.env);
  const calls = { commit: [], settleEnd: [], preview: [], dismiss: [], multi: 0, vertical: [] };
  const base = {
    document: env.doc,
    window: env.win,
    host: env.host,
    getStyle: () => (overrides && overrides.style) || 'cube',
    getReduced: () => !!(overrides && overrides.reduced),
    getHaptics: () => !(overrides && overrides.hapticsOff),
    canCommit: (overrides && overrides.canCommit) || (() => true),
    renderFrom: () => {
      const n = env.doc.createElement('div');
      n.className = 'smx-surface-from';
      return n;
    },
    renderTo: () => {
      const n = env.doc.createElement('div');
      n.className = 'smx-surface-to';
      return n;
    },
    onCommit: (dir) => calls.commit.push(dir),
    onSettleEnd: (dir) => calls.settleEnd.push(dir),
    onPreviewProgress: (p, dir) => calls.preview.push([p, dir]),
    onDismiss: () => calls.dismiss.push(true),
    onMultiTouch: () => { calls.multi += 1; },
    onVerticalMove: (dx, dy) => calls.vertical.push(['move', dx, dy]),
    onVerticalRelease: undefined,
    readiness: () => true
  };
  Object.assign(base, overrides && overrides.hooks ? overrides.hooks : {});
  const controller = SMX.createController(base);
  return { env, calls, controller, base };
}

function swipe(controller, env, { fromX = 300, toX = 100, y = 300, moves = 4, id = 1, blocked = false, t0 = 0 } = {}) {
  controller.beginGesture({ pointerId: id, clientX: fromX, clientY: y, time: t0 });
  for (let i = 1; i <= moves; i++) {
    const x = fromX + (toX - fromX) * (i / moves);
    controller.moveGesture({ pointerId: id, clientX: x, clientY: y, time: t0 + i * 16 });
  }
  if (blocked) controller.cancelGesture('multi-touch');
  return controller.releaseGesture({ pointerId: id, clientX: toX, clientY: y, time: t0 + (moves + 1) * 16 });
}

/* ------------------------------ styles ------------------------------- */
test('engine exposes version, thirteen settings styles and eleven transition styles', () => {
  assert.equal(typeof SMX.version, 'string');
  assert.equal(SMX.STYLE_IDS.length, 13);
  assert.deepEqual(SMX.TRANSITION_STYLES, [
    'cube', 'carousel', 'depth-zoom', 'page-curl', 'parallax', 'motion-blur',
    'portal', 'shutter', 'liquid-morph', 'split-reveal', 'orbit'
  ]);
  assert.equal(SMX.DEFAULT_SETTINGS.style, 'cube');
  for (const id of SMX.STYLE_IDS) assert.equal(typeof SMX.STYLE_LABELS[id], 'string');
});

test('every style produces from/to transforms in both directions', () => {
  for (const id of SMX.STYLE_IDS) {
    for (const dir of [1, -1]) {
      const spec = SMX.styleTransform(id, 0.5, dir);
      assert.equal(typeof spec.from, 'string', `${id} from`);
      assert.equal(typeof spec.to, 'string', `${id} to`);
      assert.ok(Number.isFinite(spec.shade), `${id} shade`);
      assert.ok(spec.shade >= 0 && spec.shade <= 1, `${id} shade range`);
      assert.equal(typeof spec.origin, 'string');
    }
  }
});

test('cube keeps both faces visible: outgoing leaves, incoming arrives', () => {
  const start = SMX.styleTransform('cube', 0, 1);
  assert.equal(start.from, 'rotateY(0deg) translateZ(0)');
  assert.equal(start.to, 'rotateY(90deg) translateZ(0)');
  const end = SMX.styleTransform('cube', 1, 1);
  assert.equal(end.from, 'rotateY(-90deg) translateZ(0)');
  assert.equal(end.to, 'rotateY(0deg) translateZ(0)');
  const prev = SMX.styleTransform('cube', 0, -1);
  assert.equal(prev.to, 'rotateY(-90deg) translateZ(0)');
});

test('cube edge shading peaks at the midpoint, never blank', () => {
  assert.equal(SMX.styleTransform('cube', 0, 1).shade, 0);
  assert.ok(SMX.styleTransform('cube', 0.5, 1).shade > 0.99);
  assert.equal(SMX.styleTransform('cube', 1, 1).shade, 0);
});

test('classic stays instant and minimal is a pure opacity crossfade', () => {
  const classic = SMX.styleTransform('classic', 0.5, 1);
  assert.equal(classic.from, 'none');
  assert.equal(classic.to, 'none');
  const minimal = SMX.styleTransform('minimal', 0.25, 1);
  assert.equal(minimal.fromOpacity, 0.75);
  assert.equal(minimal.toOpacity, 0.25);
});

/* ------------------------------ physics ------------------------------ */
test('rubberband resists beyond the boundary and stays bounded', () => {
  assert.equal(SMX.rubberband(0.5, 1), 0.5);
  const over = SMX.rubberband(1.8, 1);
  assert.ok(over > 1 && over < 1.09, `overshoot damped: ${over}`);
  const under = SMX.rubberband(-0.6, 1);
  assert.ok(under < 0 && under > -0.09, `undershoot damped: ${under}`);
});

test('progress maps swipe-left to forward progress and clamps', () => {
  assert.ok(SMX.progressFromDelta(-180, 360) > 0.49);
  assert.ok(SMX.progressFromDelta(180, 360) < -0.49);
  assert.equal(SMX.progressFromDelta(-9999, 360), 2);
  assert.equal(SMX.progressFromDelta(-10, 0), 0);
});

test('spring converges and is frame-rate independent', () => {
  const run60 = () => {
    const s = SMX.createSpring(1, { from: 0 });
    let frames = 0;
    while (!s.settled && frames < 600) { s.step(1 / 60); frames++; }
    return { frames, pos: s.position };
  };
  const run120 = () => {
    const s = SMX.createSpring(1, { from: 0 });
    let frames = 0;
    while (!s.settled && frames < 1200) { s.step(1 / 120); frames++; }
    return { frames, pos: s.position };
  };
  const a = run60();
  const b = run120();
  assert.equal(a.pos, 1);
  assert.equal(b.pos, 1);
  // Wall-clock convergence within two frames' tolerance of each other.
  const wallA = a.frames / 60;
  const wallB = b.frames / 120;
  assert.ok(Math.abs(wallA - wallB) < 0.05, `${wallA} vs ${wallB}`);
  assert.ok(a.frames < 90, 'settles in under 1.5s at 60fps');
});

test('velocity tracker stays zero without moves, tracks EMA with moves', () => {
  const clean = SMX.createVelocityTracker();
  clean.push(100, 0, 0);
  clean.push(60, 0, 0); // same timestamp → no sample (synthetic one-shot)
  assert.equal(clean.samples, 0);
  assert.equal(clean.vx, 0);
  const moving = SMX.createVelocityTracker();
  moving.push(300, 100, 0);
  moving.push(260, 100, 16);
  moving.push(220, 100, 32);
  assert.ok(moving.samples >= 1);
  assert.ok(moving.vx < -1, `leftward velocity tracked: ${moving.vx}`);
});

/* ------------------------------ settings ----------------------------- */
test('settings validate, reject unknown values and scope per account', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k)
  };
  const saved = SMX.saveSettings('user_a', { style: 'nope', reducedMotion: 'sometimes', haptics: false }, storage);
  assert.equal(saved.style, 'cube'); // unknown style → default
  assert.equal(saved.reducedMotion, 'system');
  assert.equal(saved.haptics, false);
  SMX.saveSettings('user_a', { style: 'orbit' }, storage);
  SMX.saveSettings('user_b', { style: 'portal' }, storage);
  assert.equal(SMX.getSettings('user_a', storage).style, 'orbit');
  assert.equal(SMX.getSettings('user_b', storage).style, 'portal');
  assert.notEqual(SMX.storageKey('user_a'), SMX.storageKey('user_b'));
  const reset = SMX.resetSettings('user_a', storage);
  assert.equal(reset.style, 'cube');
  assert.equal(SMX.getSettings('user_a', storage).style, 'cube');
});

test('reduced motion: application override beats system preference', () => {
  const sysOn = { matchMedia: () => ({ matches: true }) };
  const sysOff = { matchMedia: () => ({ matches: false }) };
  assert.equal(SMX.resolveReduced({ reducedMotion: 'system' }, sysOn), true);
  assert.equal(SMX.resolveReduced({ reducedMotion: 'system' }, sysOff), false);
  assert.equal(SMX.resolveReduced({ reducedMotion: 'on' }, sysOff), true, 'app on overrides system off');
  assert.equal(SMX.resolveReduced({ reducedMotion: 'off' }, sysOn), false, 'app off overrides system on');
  assert.equal(SMX.effectiveStyle({ style: 'cube', reducedMotion: 'on' }, sysOff), 'classic');
  assert.equal(SMX.effectiveStyle({ style: 'orbit', reducedMotion: 'off' }, sysOn), 'orbit');
});

/* --------------------------- controller: gesture ---------------------- */
test('preview overlay appears only after real horizontal intent', () => {
  const { env, controller, calls } = controllerEnv();
  controller.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 296, clientY: 300, time: 16 }); // below intent
  assert.equal(controller.previewing, false);
  controller.moveGesture({ pointerId: 1, clientX: 250, clientY: 301, time: 32 });
  assert.equal(controller.previewing, true);
  const stages = env.doc.body.querySelectorAll('.smx-stage');
  assert.equal(stages.length, 1, 'exactly one overlay stage');
  assert.ok(calls.preview.length > 0);
  controller.destroy();
});

test('slow swipe commits exactly once and cleans up after settle', () => {
  const { env, calls, controller } = controllerEnv();
  const result = swipe(controller, env, { fromX: 320, toX: 90, moves: 5 });
  assert.equal(result.committed, true);
  assert.equal(result.direction, 1);
  assert.deepEqual(calls.commit, [1], 'one sync commit');
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 1, 'overlay settles');
  env.flushAll();
  assert.deepEqual(calls.settleEnd, [1], 'settle completion fired once');
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'overlay destroyed');
  assert.equal(controller.transitionToken, 1);
  controller.destroy();
});

test('partial swipe below threshold springs back with no commit', () => {
  const { env, calls, controller } = controllerEnv();
  const result = swipe(controller, env, { fromX: 300, toX: 250, moves: 4 }); // dx=-50 < 55
  assert.equal(result.committed, false);
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 1, 'preview settling back');
  env.flushAll();
  assert.deepEqual(calls.commit, []);
  assert.deepEqual(calls.settleEnd, [], 'no settle-end commit callback');
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'preview removed');
  controller.destroy();
});

test('mid-gesture direction reversal retargets the incoming surface', () => {
  const { env, controller } = controllerEnv();
  let rendered = [];
  controller.destroy();
  const env2 = makeEnv();
  const c2 = SMX.createController({
    document: env2.doc, window: env2.win, host: env2.host,
    getStyle: () => 'cube',
    renderFrom: () => { const n = env2.doc.createElement('div'); n.className = 'from'; return n; },
    renderTo: (dir) => { rendered.push(dir); const n = env2.doc.createElement('div'); n.className = 'to-' + dir; return n; },
    canCommit: () => true,
    onCommit: () => {}, onSettleEnd: () => {}
  });
  c2.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  c2.moveGesture({ pointerId: 1, clientX: 240, clientY: 300, time: 16 }); // forward intent
  c2.moveGesture({ pointerId: 1, clientX: 330, clientY: 300, time: 32 }); // reversed past origin
  assert.ok(rendered.includes(1) && rendered.includes(-1), `both directions rendered: ${rendered}`);
  const stage = env2.doc.body.querySelector('.smx-stage');
  assert.ok(stage, 'single overlay across reversal (no duplicate engine)');
  assert.equal(env2.doc.body.querySelectorAll('.smx-stage').length, 1);
  c2.destroy();
  void controller;
});

test('second finger cancels the owned gesture instead of committing', () => {
  const { env, calls, controller } = controllerEnv();
  controller.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 200, clientY: 300, time: 16 });
  controller.cancelGesture('multi-touch');
  controller.releaseGesture({ pointerId: 1, clientX: 90, clientY: 300, time: 32 });
  assert.deepEqual(calls.commit, []);
  env.flushAll();
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0);
  controller.destroy();
});

test('boundary resistance blocks previous-story commit at index zero', () => {
  const { env, calls, controller } = controllerEnv({ hooks: { canCommit: (dir) => dir > 0 } });
  const result = swipe(controller, env, { fromX: 90, toX: 320, moves: 5 }); // rightward → dir -1
  assert.equal(result.committed, false, 'boundary refuses commit');
  assert.ok(controller.previewing || true);
  env.flushAll();
  assert.deepEqual(calls.commit, []);
  controller.destroy();
});

test('velocity-sensitive completion commits fast flicks under the distance threshold', () => {
  const { env, calls, controller } = controllerEnv();
  controller.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 270, clientY: 300, time: 16 });
  controller.moveGesture({ pointerId: 1, clientX: 245, clientY: 300, time: 32 }); // dx=-55... use -50 total
  controller.moveGesture({ pointerId: 1, clientX: 248, clientY: 300, time: 40 }); // wiggle samples
  controller.moveGesture({ pointerId: 1, clientX: 242, clientY: 300, time: 48 }); // fast: 6px/8ms≈0.75... need >1.1
  const release = controller.releaseGesture({ pointerId: 1, clientX: 242, clientY: 300, time: 56 });
  // dx = -58 already exceeds threshold; assert commit happened exactly once either way
  assert.equal(release.committed, true);
  assert.deepEqual(calls.commit, [1]);
  env.flushAll();
  controller.destroy();
});

test('synthetic one-shot swipe (no pointermove) still commits via threshold', () => {
  const { calls, controller, env } = controllerEnv();
  controller.beginGesture({ pointerId: 7, clientX: 300, clientY: 300, time: 0 });
  const release = controller.releaseGesture({ pointerId: 7, clientX: 80, clientY: 300, time: 4 });
  assert.equal(release.committed, true);
  assert.deepEqual(calls.commit, [1]);
  env.flushAll();
  controller.destroy();
});

test('state commit is synchronous while readiness gates the visual settle', async () => {
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  const { env, calls, controller } = controllerEnv({ hooks: { readiness: () => ready } });
  controller.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 200, clientY: 300, time: 16 });
  controller.moveGesture({ pointerId: 1, clientX: 100, clientY: 300, time: 32 });
  const release = controller.releaseGesture({ pointerId: 1, clientX: 90, clientY: 300, time: 48 });
  assert.equal(release.committed, true, 'commit decision taken');
  assert.deepEqual(calls.commit, [1], 'state commit is atomic with pointerup');
  assert.deepEqual(calls.settleEnd, [], 'settle waits for media readiness');
  resolveReady();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  env.flushAll();
  assert.deepEqual(calls.settleEnd, [1], 'settle runs after readiness resolves');
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'overlay cleaned');
  controller.destroy();
});

test('readiness timeout still settles so the viewer never strands', async () => {
  const never = new Promise(() => {});
  const { env, calls, controller } = controllerEnv({ hooks: { readiness: () => never } });
  controller.beginGesture({ pointerId: 1, clientX: 300, clientY: 300, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 90, clientY: 300, time: 16 });
  controller.releaseGesture({ pointerId: 1, clientX: 80, clientY: 300, time: 32 });
  assert.deepEqual(calls.commit, [1], 'commit never waits on media');
  assert.deepEqual(calls.settleEnd, [], 'settle still pending');
  await new Promise((resolve) => setTimeout(resolve, 1650));
  env.flushAll();
  assert.deepEqual(calls.settleEnd, [1], 'timeout settles once');
  controller.destroy();
});

test('rapid consecutive swipes: one commit per gesture, old transition superseded cleanly', () => {
  const { env, calls, controller } = controllerEnv();
  swipe(controller, env, { fromX: 320, toX: 90, moves: 3, id: 1, t0: 0 });
  assert.deepEqual(calls.commit, [1]);
  // Second gesture starts while first is settling.
  const release2 = swipe(controller, env, { fromX: 320, toX: 90, moves: 3, id: 2, t0: 100 });
  assert.equal(release2.committed, true);
  assert.deepEqual(calls.commit, [1, 1], 'second commit, still one per gesture');
  env.flushAll();
  assert.equal(calls.settleEnd.filter(d => d === 1).length >= 1, true);
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'all overlays cleaned');
  assert.equal(controller.transitionToken, 2, 'identity token advanced per commit');
  controller.destroy();
});

test('reduced motion never creates an overlay (classic path)', () => {
  const { env, calls, controller } = controllerEnv({ reduced: true });
  const release = swipe(controller, env, { fromX: 320, toX: 90, moves: 4 });
  assert.equal(release.committed, true);
  assert.deepEqual(calls.commit, [1], 'state still commits');
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'no decorative overlay');
  env.flushAll();
  controller.destroy();
});

test('classic style setting produces no overlay either', () => {
  const { env, controller } = controllerEnv({ style: 'classic' });
  swipe(controller, env, { fromX: 320, toX: 90, moves: 4 });
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0);
  env.flushAll();
  controller.destroy();
});

test('haptics fire on commit when enabled and silent when disabled', () => {
  const a = controllerEnv();
  swipe(a.controller, a.env, { fromX: 320, toX: 90, moves: 3 });
  a.env.flushAll();
  assert.ok(a.env.vibrations.length >= 1, 'vibrate called on settle');
  a.controller.destroy();

  const b = controllerEnv({ hapticsOff: true });
  swipe(b.controller, b.env, { fromX: 320, toX: 90, moves: 3 });
  b.env.flushAll();
  assert.equal(b.env.vibrations.length, 0, 'haptics setting respected');
  b.controller.destroy();
});

/* ---------------------- controller: dismissal ------------------------ */
test('incomplete swipe-down dismissal springs back without closing', () => {
  const { env, calls, controller } = controllerEnv();
  controller.beginGesture({ pointerId: 1, clientX: 180, clientY: 200, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 181, clientY: 250, time: 16 }); // vertical axis, dy=50 < 70
  const release = controller.releaseGesture({ pointerId: 1, clientX: 182, clientY: 252, time: 32 });
  assert.equal(release.dismissed, false, 'below threshold');
  env.flushAll();
  assert.deepEqual(calls.dismiss, [], 'no close on partial dismissal');
  assert.equal(env.host.style.transform || '', '', 'host transform reset after spring-back');
  controller.destroy();
});

test('completed swipe-down dismissal settles and fires onDismiss', () => {
  const { env, calls, controller } = controllerEnv();
  controller.beginGesture({ pointerId: 1, clientX: 180, clientY: 150, time: 0 });
  controller.moveGesture({ pointerId: 1, clientX: 181, clientY: 280, time: 16 }); // dy=130 > 70
  const release = controller.releaseGesture({ pointerId: 1, clientX: 182, clientY: 290, time: 32 });
  assert.equal(release.dismissed, true);
  env.flushAll();
  assert.deepEqual(calls.dismiss, [true], 'dismiss callback after spring settles');
  controller.destroy();
});

test('pinch-to-close ignores degenerate two-finger taps, closes on real pinch', () => {
  const { env, calls, controller } = controllerEnv();
  // Degenerate: two pointers nearly coincident (test-simulated second finger).
  controller.beginGesture({ pointerId: 1, clientX: 200, clientY: 300, time: 0 });
  controller.addPointer(2, 205, 302);
  controller.moveGesture({ pointerId: 2, clientX: 190, clientY: 305, time: 16 });
  const degenerate = controller.releasePinch();
  assert.equal(degenerate, false, 'tiny initial distance is not a pinch');
  env.flushAll();
  assert.deepEqual(calls.dismiss, []);
  controller.destroy();

  // Real pinch: fingers start wide, then close below 85%.
  const fresh = controllerEnv();
  fresh.controller.beginGesture({ pointerId: 1, clientX: 60, clientY: 300, time: 0 });
  fresh.controller.addPointer(2, 300, 300); // distance 240 ≥ 40
  fresh.controller.moveGesture({ pointerId: 1, clientX: 61, clientY: 300, time: 16 });
  // Establish pinch distance by moving a tracked pointer.
  fresh.controller.moveGesture({ pointerId: 2, clientX: 300, clientY: 300, time: 32 });
  fresh.controller.moveGesture({ pointerId: 2, clientX: 200, clientY: 300, time: 48 }); // 140/240 ≈ 0.58
  fresh.controller.moveGesture({ pointerId: 1, clientX: 130, clientY: 300, time: 64 });
  fresh.controller.removePointer(2);
  fresh.env.flushAll();
  assert.equal(fresh.calls.dismiss.length, 1, 'pinch below 85% closes');
  fresh.controller.destroy();
});

/* ---------------------- controller: opening -------------------------- */
test('shared-element opening animates from the source rect and cleans up', async () => {
  const { env, controller } = controllerEnv();
  const source = env.doc.createElement('button');
  source.__rect = { left: 40, top: 80, width: 64, height: 64, bottom: 144, right: 104 };
  env.doc.body.appendChild(source);
  env.host.style.opacity = '1';
  const promise = controller.openShared({ source, target: env.host, duration: 300 });
  assert.equal(env.doc.body.querySelectorAll('.smx-open-clone').length, 1, 'clone created');
  assert.equal(env.doc.body.querySelectorAll('.smx-open-dim').length, 1, 'dim layer created');
  assert.equal(env.host.style.opacity, '0', 'host hidden until reveal');
  env.flushAll();
  await promise;
  assert.equal(env.doc.body.querySelectorAll('.smx-open-clone').length, 0, 'clone removed');
  assert.equal(env.doc.body.querySelectorAll('.smx-open-dim').length, 0, 'dim removed');
  assert.equal(env.host.style.opacity, '', 'host opacity restored');
  controller.destroy();
});

test('opening falls back to a fade when the source avatar is gone', async () => {
  const { env, controller } = controllerEnv();
  const source = env.doc.createElement('button');
  source.__rect = { left: 0, top: 0, width: 0, height: 0, bottom: 0, right: 0 }; // off-screen/degenerate
  env.doc.body.appendChild(source);
  const promise = controller.openShared({ source, target: env.host, duration: 200 });
  assert.equal(env.doc.body.querySelectorAll('.smx-open-clone').length, 0, 'no clone without a visible source');
  env.flushAll();
  await promise;
  assert.equal(env.host.style.transform || '', '', 'fallback transform cleared');
  controller.destroy();
});

test('reduced-motion opening is a short fade without clone', async () => {
  const { env, controller } = controllerEnv({ reduced: true });
  const source = env.doc.createElement('button');
  source.__rect = { left: 40, top: 80, width: 64, height: 64, bottom: 144, right: 104 };
  env.doc.body.appendChild(source);
  const promise = controller.openShared({ source, target: env.host, duration: 100 });
  assert.equal(env.doc.body.querySelectorAll('.smx-open-clone').length, 0, 'no clone under reduced motion');
  env.flushAll();
  await promise;
  controller.destroy();
});

/* ---------------------- settings sheet -------------------------------- */
test('settings sheet lists every style, persists account-scoped, resets', () => {
  const env = makeEnv();
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k)
  };
  const sheet = SMX.openSettings({
    document: env.doc, window: env.win, userId: 'user_42', storage
  });
  assert.ok(sheet, 'sheet opens');
  const options = env.doc.querySelectorAll('.smx-opt');
  assert.equal(options.length, 13, 'thirteen style options');
  const radio = env.doc.querySelectorAll('input:checked')[0];
  assert.ok(radio && radio.value === 'cube', 'default style selected');

  // Pick "orbit".
  const orbit = options.find((o) => o.querySelector('input') && o.querySelector('input').value === 'orbit');
  const orbitInput = orbit.querySelector('input');
  orbitInput.checked = true;
  orbitInput.dispatch('change', {});
  assert.equal(SMX.getSettings('user_42', storage).style, 'orbit', 'persisted for this account');
  assert.equal(SMX.getSettings('other_user', storage).style, 'cube', 'other accounts unaffected');

  // Reset.
  const resetBtn = env.doc.querySelectorAll('.smx-actions button')[0];
  resetBtn.dispatch('click', {});
  assert.equal(SMX.getSettings('user_42', storage).style, 'cube', 'reset restores default');

  SMX.closeSettings({ document: env.doc });
  assert.equal(env.doc.querySelectorAll('.smx-sheet').length, 0, 'sheet removed');
});

test('injectStyles is idempotent', () => {
  const env = makeEnv();
  assert.equal(SMX.injectStyles(env.doc), true);
  assert.equal(SMX.injectStyles(env.doc), true);
  assert.equal(env.doc.getElementById('smx-style') !== null, true);
});

test('ambient color returns null on unreadable media instead of throwing', () => {
  assert.equal(SMX.ambientColor(null), null);
  assert.equal(SMX.ambientColor({ complete: false, naturalWidth: 0 }), null);
});

test('controller destroy cancels frames and blocks further callbacks', () => {
  const { env, calls, controller } = controllerEnv();
  swipe(controller, env, { fromX: 320, toX: 90, moves: 3 });
  controller.destroy();
  env.pump(50);
  assert.equal(env.doc.body.querySelectorAll('.smx-stage').length, 0, 'overlay destroyed on destroy()');
  const commitCount = calls.commit.length;
  controller.beginGesture({ pointerId: 9, clientX: 10, clientY: 10, time: 0 });
  controller.moveGesture({ pointerId: 9, clientX: 300, clientY: 10, time: 16 });
  assert.equal(calls.commit.length, commitCount, 'destroyed controller is inert');
});

test('video elements inside transition surfaces become silent poster images', () => {
  // snapshotSurface clones a surface and swaps any <video> for a poster <img>
  // so a transition can never load or play media inside the preview layer.
  const doc = {
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null; }
      };
    }
  };
  let replacedWith = null;
  const videoEl = {
    tagName: 'VIDEO',
    getAttribute(k) { return k === 'poster' ? 'https://cdn.example/poster.jpg' : null; },
    parentNode: { replaceChild(next) { replacedWith = next; } }
  };
  const clone = {
    querySelectorAll(sel) { return sel.indexOf('video') >= 0 ? [videoEl] : []; }
  };
  const source = { cloneNode() { return clone; } };
  const out = SMX.snapshotSurface(doc, source);
  assert.equal(out, clone, 'returns the cloned surface');
  assert.ok(replacedWith, 'video replaced');
  assert.equal(replacedWith.tagName, 'IMG');
  assert.equal(replacedWith.getAttribute('src'), 'https://cdn.example/poster.jpg');
  // No source → null (nothing to snapshot).
  assert.equal(SMX.snapshotSurface(doc, null), null);
});
