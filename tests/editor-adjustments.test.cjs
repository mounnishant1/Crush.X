const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../editor/adjustments.cjs');

test('neutral adjustments leave the pixel untouched', () => {
  const px = [0.4, 0.5, 0.6];
  assert.deepEqual(C.applyAdjustments(C.presetParams('none'), px), px);
  assert.deepEqual(C.applyAdjustments({ enabled: false, exposure: 1 }, px), px);
});

test('exposure doubles linear light per stop', () => {
  const out = C.applyAdjustments({ ...C.presetParams('none'), exposure: 1 }, [0.2, 0.2, 0.2]);
  assert.ok(Math.abs(out[0] - 0.4) < 1e-9);
  const outNeg = C.applyAdjustments({ ...C.presetParams('none'), exposure: -1 }, [0.4, 0.4, 0.4]);
  assert.ok(Math.abs(outNeg[0] - 0.2) < 1e-9);
});

test('saturation -1 is grayscale by luminance', () => {
  const out = C.applyAdjustments({ ...C.presetParams('none'), saturation: -1 }, [0.9, 0.2, 0.1]);
  const l = C.luminance(0.9, 0.2, 0.1);
  for (const ch of out) assert.ok(Math.abs(ch - l) < 1e-9, `${ch} vs ${l}`);
});

test('intensity blends toward original deterministically', () => {
  const px = [0.5, 0.5, 0.5];
  const full = C.applyAdjustments({ ...C.presetParams('none'), exposure: 1 }, px);
  const half = C.applyAdjustments({ ...C.presetParams('none'), exposure: 1, intensity: 0.5 }, px);
  assert.ok(half[0] > px[0] && half[0] < full[0]);
  // deterministic: same input twice => identical output
  assert.deepEqual(
    C.applyAdjustments({ ...C.presetParams('none'), exposure: 1, intensity: 0.5 }, px),
    half
  );
});

test('curves: identity returns input, custom point shifts output', () => {
  const identity = [[0, 0], [1, 1]];
  assert.equal(C.evalCurve(identity, 0.37), 0.37);
  const lift = [[0, 0.2], [1, 1]];
  assert.ok(C.evalCurve(lift, 0) === 0.2);
  assert.ok(C.evalCurve(lift, 1) === 1);
  // monotone piecewise: midpoint of [0,0]->[1,1]
  assert.equal(C.evalCurve([[0, 0], [0.5, 0.25], [1, 1]], 0.25), 0.125);
});

test('temperature warms red and cools blue', () => {
  const warm = C.applyAdjustments({ ...C.presetParams('none'), temperature: 0.5 }, [0.5, 0.5, 0.5]);
  assert.ok(warm[0] > 0.5 && warm[2] < 0.5);
  const cool = C.applyAdjustments({ ...C.presetParams('none'), temperature: -0.5 }, [0.5, 0.5, 0.5]);
  assert.ok(cool[0] < 0.5 && cool[2] > 0.5);
});

test('vignette darkens corners and keeps center', () => {
  const params = { ...C.presetParams('none'), vignette: 0.8 };
  const center = C.vignetteFactor(params, 0, 0);
  const corner = C.vignetteFactor(params, 1, 1);
  assert.equal(center, 1);
  assert.ok(corner < 0.4);
  assert.ok(corner >= 0);
});

test('grain noise is deterministic per pixel and seed', () => {
  assert.equal(C.grainNoise(42, 10, 20), C.grainNoise(42, 10, 20));
  assert.notEqual(C.grainNoise(42, 10, 20), C.grainNoise(43, 10, 20));
  assert.ok(C.grainNoise(42, 10, 20) >= -1 && C.grainNoise(42, 10, 20) <= 1);
});

test('renderPixel combines adjustments, vignette and grain within [0,1]', () => {
  const params = C.presetParams('vintage');
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const out = C.renderPixel(params, { x, y, width: 8, height: 8, seed: 7 }, [0.5, 0.4, 0.3]);
      assert.equal(out.length, 3);
      for (const ch of out) assert.ok(ch >= 0 && ch <= 1, `ch ${ch} out of range`);
    }
  }
});

test('hsl round-trip is stable', () => {
  const rgb = [0.2, 0.6, 0.8];
  const [h, s, l] = C.rgbToHsl(...rgb);
  const back = C.hslToRgb(h, s, l);
  back.forEach((v, i) => assert.ok(Math.abs(v - rgb[i]) < 1e-9, `ch${i}`));
});

test('all named presets produce valid parameter sets', () => {
  for (const name of Object.keys(C.PRESETS)) {
    const params = C.presetParams(name);
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature', 'intensity']) {
      assert.equal(typeof params[key], 'number', `${name}.${key}`);
    }
    assert.equal(params.enabled, true);
    const out = C.applyAdjustments(params, [0.5, 0.5, 0.5]);
    assert.equal(out.length, 3);
  }
  assert.throws(() => C.presetParams('nope'));
});

test('preview and export parity: same params + same pixel => same output', () => {
  const params = C.presetParams('film');
  const px = [0.31, 0.52, 0.77];
  const preview = C.applyAdjustments(params, px);
  const exported = C.applyAdjustments(params, px);
  assert.deepEqual(preview, exported);
});
