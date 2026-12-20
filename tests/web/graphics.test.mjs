/**
 * Colour and worker-rendering primitives, tested without a browser.
 *
 * The point of these numbers: colour maths is the one part of a graphics stack
 * that can be verified exactly on a CPU. Anything that depends on the GPU is
 * tested in tests/browser/graphics-media.test.mjs, where real pixels exist.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OffscreenRenderer,
  convertColorSpace,
  fromLinearFloat,
  linearToSrgb,
  premultiplyAlpha,
  srgbToLinear,
  toLinearFloat,
  unpremultiplyAlpha,
} from '../../web/runtime/graphics.js';

test('sRGB transfer function hits its anchors and is monotonic', () => {
  assert.equal(srgbToLinear(0), 0);
  assert.equal(srgbToLinear(1), 1);
  assert.equal(linearToSrgb(0), 0);
  assert.equal(linearToSrgb(1), 1);
  // The piecewise breakpoint must not introduce a step.
  const below = srgbToLinear(0.04045);
  const above = srgbToLinear(0.04046);
  assert.ok(Math.abs(above - below) < 1e-4, `breakpoint discontinuity: ${below} vs ${above}`);
  let previous = -1;
  for (let i = 0; i <= 255; i += 1) {
    const linear = srgbToLinear(i / 255);
    assert.ok(linear > previous, `not monotonic at ${i}`);
    previous = linear;
  }
});

test('linear light is darker than sRGB for every midtone', () => {
  for (let i = 1; i < 255; i += 1) {
    assert.ok(srgbToLinear(i / 255) < i / 255, `channel ${i} did not darken`);
  }
});

test('8-bit linear storage is lossy and float storage is not - stated, not hidden', () => {
  const rgba = new Uint8ClampedArray([16, 32, 64, 255]);
  const float = toLinearFloat(rgba);
  assert.deepEqual(Array.from(fromLinearFloat(float)), [16, 32, 64, 255], 'float round trip must be exact');

  const bytes = convertColorSpace(rgba, { from: 'srgb', to: 'linear' });
  assert.equal(bytes[0], 1, 'sRGB 16 in 8-bit linear is a single level');
  const backAgain = convertColorSpace(bytes, { from: 'linear', to: 'srgb' });
  // The byte path is allowed to drift; asserting the drift keeps it honest.
  const drift = Math.abs(backAgain[0] - 16);
  assert.ok(drift >= 1, `byte path was expected to drift, drifted ${drift}`);
});

test('unsupported conversions fail loudly instead of returning approximates', () => {
  const rgba = new Uint8ClampedArray([1, 2, 3, 4]);
  assert.throws(() => convertColorSpace(rgba, { from: 'display-p3', to: 'srgb' }), /unsupported colour conversion/);
  assert.throws(() => convertColorSpace(rgba, { from: 'rec2020', to: 'linear' }), /unsupported colour conversion/);
  // Same space in and out is a copy, not an error.
  const copy = convertColorSpace(rgba, { from: 'srgb', to: 'srgb' });
  assert.deepEqual(Array.from(copy), [1, 2, 3, 4]);
  assert.notEqual(copy, rgba, 'the copy must not alias the input');
});

test('premultiply is bounded and identity for opaque or empty pixels', () => {
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0, 10, 20, 30, 51]);
  const premultiplied = premultiplyAlpha(rgba);
  assert.deepEqual(Array.from(premultiplied.slice(0, 4)), [255, 255, 255, 255], 'opaque white must not change');
  assert.deepEqual(Array.from(premultiplied.slice(4, 8)), [0, 0, 0, 0], 'transparent black must stay zero');
  assert.deepEqual(Array.from(premultiplied.slice(8, 12)), [2, 4, 6, 51], 'alpha 51 is a 20% scale');

  // No channel may exceed its alpha once premultiplied: that invariant is what
  // stops dark fringes when the GPU blends.
  for (let i = 0; i < premultiplied.length; i += 4) {
    const alpha = premultiplied[i + 3];
    assert.ok(premultiplied[i] <= alpha && premultiplied[i + 1] <= alpha && premultiplied[i + 2] <= alpha,
      `channel exceeded alpha at pixel ${i / 4}`);
  }

  const back = unpremultiplyAlpha(premultiplied);
  for (let i = 0; i < rgba.length; i += 4) {
    for (let channel = 0; channel < 4; channel += 1) {
      assert.ok(Math.abs(back[i + channel] - rgba[i + channel]) <= 6, `channel drift too large at ${i + channel}`);
    }
  }
});

test('OffscreenRenderer reports why it cannot run instead of failing silently', () => {
  const renderer = new OffscreenRenderer({ win: {} });
  assert.equal(renderer.supported, false);
  assert.match(renderer.reason, /OffscreenCanvas or Worker unavailable/);
  return assert.rejects(() => renderer.start(), /OffscreenCanvas or Worker unavailable/);
});

test('OffscreenRenderer refuses to draw before start', async () => {
  const fakeWin = {
    Worker: class {},
    OffscreenCanvas: class {},
    URL: { createObjectURL: () => 'blob:stub', revokeObjectURL: () => {} },
  };
  const renderer = new OffscreenRenderer({ win: fakeWin });
  assert.equal(renderer.supported, true);
  await assert.rejects(() => renderer.draw(), /renderer not started/);
  renderer.dispose(); // must be safe on a renderer that never started
});
