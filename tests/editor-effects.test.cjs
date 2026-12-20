const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../editor/effects.cjs');

test('transition registry covers cinematic set with bounded durations', () => {
  const names = Object.keys(E.TRANSITIONS);
  for (const need of ['crossfade', 'zoom', 'glitch', 'rgbSplit', 'lightLeak', 'maskWipe', 'whipPan', 'spinZoom'])
    assert.ok(names.includes(need), need);
  for (const [name, def] of Object.entries(E.TRANSITIONS)) {
    assert.ok(Number.isInteger(def.durationFrames) && def.durationFrames >= 0, name);
  }
  assert.throws(() => E.transitionAt('nope', 0.5), /unknown transition/);
});

test('transition states are deterministic and continuous at endpoints', () => {
  for (const name of Object.keys(E.TRANSITIONS)) {
    const a = E.transitionAt(name, 0.37);
    const b = E.transitionAt(name, 0.37);
    assert.deepEqual(a, b, name);
    assert.ok(a.opacityA >= 0 && a.opacityA <= 1, name);
    assert.ok(a.opacityB >= 0 && a.opacityB <= 1, name);
  }
  const start = E.transitionAt('crossfade', 0);
  assert.equal(start.opacityA, 1);
  assert.equal(start.opacityB, 0);
  const end = E.transitionAt('crossfade', 1);
  assert.equal(end.opacityA, 0);
  assert.equal(end.opacityB, 1);
});

test('blend modes implement real compositing math', () => {
  const white = [1, 1, 1];
  const black = [0, 0, 0];
  const mid = [0.5, 0.5, 0.5];
  assert.deepEqual(E.blend('multiply', white, black), [0, 0, 0]);
  assert.deepEqual(E.blend('screen', black, black), [0, 0, 0]);
  const screenWB = E.blend('screen', white, black);
  assert.deepEqual(screenWB, [1, 1, 1]);
  assert.deepEqual(E.blend('normal', mid, black), black);
  assert.ok(Math.abs(E.blend('overlay', mid, mid)[0] - 0.5) < 1e-9);
  // difference is symmetric on magnitudes
  assert.deepEqual(E.blend('difference', [0.8, 0.2, 0.5], [0.3, 0.1, 0.4]),
    E.blend('difference', [0.3, 0.1, 0.4], [0.8, 0.2, 0.5]));
  assert.throws(() => E.blend('nope', mid, mid), /blend/);
  for (const m of E.BLEND_MODES) E.blend(m, mid, [0.2, 0.7, 0.4]);
});

test('glitch and rgb-split are seed-stable and bounded', () => {
  const sample = (x, y) => [x / 100, y / 100, 0.5];
  const g1 = E.glitchPixel(sample, 50, 50, 100, 100, { intensity: 0.8, seed: 7 });
  const g2 = E.glitchPixel(sample, 50, 50, 100, 100, { intensity: 0.8, seed: 7 });
  assert.deepEqual(g1, g2);
  for (const v of g1) assert.ok(v >= 0 && v <= 1);
  const base = sample(50, 50);
  const split = E.rgbSplitPixel(sample, 50, 50, 100, 4);
  assert.notDeepEqual(split, base);
  assert.deepEqual(E.rgbSplitPixel(sample, 50, 50, 100, 0), base);
  const off = E.glitchPixel(sample, 50, 50, 100, 100, { intensity: 0 });
  assert.deepEqual(off, base);
});

test('lens distortion and chromatic aberration remap sanely', () => {
  const [cx, cy] = E.lensDistortCoords(50, 50, 100, 100, 0);
  assert.equal(cx, 50);
  assert.equal(cy, 50);
  const [dx, dy] = E.lensDistortCoords(10, 10, 100, 100, 0.2);
  assert.ok(dx < 10 && dy < 10, 'barrel pushes corners inward');
  const sample = (x, y) => [x / 100, y / 100, 0.4];
  const ca = E.chromaticSample(sample, 50, 50, 100, 100, 0.02);
  assert.equal(ca.length, 3);
  assert.deepEqual(E.chromaticSample(sample, 50, 50, 100, 100, 0), sample(50, 50));
});

test('bloom pipeline bright-passes, blurs and combines', () => {
  assert.deepEqual(E.brightPass([0.2, 0.2, 0.2], 0.75), [0, 0, 0]);
  const hot = E.brightPass([1, 0.9, 0.8], 0.75);
  assert.ok(hot[0] > 0);
  const w = 8, h = 8;
  const grid = new Array(w * h * 3).fill(0);
  grid[0] = 1; grid[1] = 1; grid[2] = 1;
  const blurred = E.boxBlurGrid(grid, w, h, 2, 1);
  assert.equal(blurred.length, w * h * 3);
  assert.ok(blurred[(1 * w + 1) * 3] > 0, 'energy spread within radius');
  assert.ok(blurred[(0 * w + 0) * 3] < 1, 'source dimmed after blur');
  const combined = E.bloomCombine([0.1, 0.1, 0.1], [0.5, 0.5, 0.5], 0.6);
  assert.ok(Math.abs(combined[0] - 0.4) < 1e-9);
});

test('light leak, grain, speed and reactive envelopes are deterministic', () => {
  const leak = E.lightLeak(95, 5, 100, 100, 0.5);
  assert.ok(leak && leak[0] > 0);
  assert.equal(E.lightLeak(50, 50, 100, 100, 0), null);
  const px = [0.5, 0.5, 0.5];
  const g1 = E.filmGrain(px, 3, 4, 10, 0.6);
  const g2 = E.filmGrain(px, 3, 4, 10, 0.6);
  assert.deepEqual(g1, g2);
  assert.notDeepEqual(E.filmGrain(px, 3, 4, 11, 0.6), g1, 'grain changes per frame');
  assert.equal(E.speedEffectIntensity(1, 0.5), 0, 'no effect at 1x');
  assert.ok(E.speedEffectIntensity(3, 0.5) > 0);
  assert.ok(E.reactiveIntensity(1) > E.reactiveIntensity(0));
  assert.ok(E.reactiveIntensity(0) >= 0.15, 'floor keeps base presence');
});

test('effect instances validate type, intensity and timing', () => {
  const fx = E.validateEffect({ type: 'color.glitch', intensity: 0.6 });
  assert.equal(fx.type, 'color.glitch');
  assert.throws(() => E.validateEffect({ type: 'nope' }), /unknown effect/);
  assert.throws(() => E.validateEffect({ type: 'color.glitch', intensity: 5 }), /intensity/);
  assert.throws(() => E.validateEffect({ type: 'color.glitch', timing: { startFrame: -1, durationFrames: 10 } }), /startFrame/);
  assert.equal(E.effectActiveAt(fx, 10), true);
  assert.equal(E.effectActiveAt({ ...fx, timing: { startFrame: 100, durationFrames: 10 } }, 10), false);
  assert.ok(Object.keys(E.EFFECT_TYPES).length >= 14);
});
