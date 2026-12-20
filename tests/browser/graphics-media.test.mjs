/**
 * Graphics and media qualification in real Chromium.
 *
 * These tests do not simulate a GPU: they create a WebGL2 context, compile and
 * link shaders, upload textures, draw, and read the pixels back. The media tests
 * encode frames with WebCodecs and decode them again, so "the export works" is
 * an observed round trip rather than an assertion about intent.
 *
 * Honest limits: this container has no GPU, so WebGL2 runs on SwiftShader
 * (software rasterisation) and there is no camera. Frame numbers here are
 * software-rasteriser numbers on 2 vCPU - not phone numbers.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import test, { after, before } from 'node:test';

const CHROMIUM = process.env.CRUSHX_CHROMIUM || '/tmp/chromium';
const LIBS = process.env.CRUSHX_CHROMIUM_LIBS || '/tmp/chromium-libs/lib';
const available = existsSync(CHROMIUM);
const skip = () => {
  if (!available) {
    console.log(`# skipped: no Chromium at ${CHROMIUM}`);
    return true;
  }
  return false;
};
if (existsSync(LIBS)) process.env.LD_LIBRARY_PATH = LIBS;

let chromium = null;
let browser = null;
let page = null;
let moduleSource = '';
let server = null;
const PORT = Number(process.env.CRUSHX_GRAPHICS_PORT || '8013');

/**
 * WebCodecs and WebGL are gated on a secure context. `page.setContent` produces
 * an opaque origin where `VideoEncoder` is undefined, which is exactly how a
 * capability probe can lie to you. Serve over http://127.0.0.1 (a trusted
 * origin) instead, so the probe measures the real API surface.
 */
function startServer() {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><canvas id="c"></canvas></body></html>');
    });
    server.listen(PORT, '127.0.0.1', resolve);
  });
}

before(async () => {
  if (skip()) return;
  ({ chromium } = await import('playwright-core'));
  browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  // Load the ESM module straight from the repo over a data-free HTTP server we
  // control: simplest is to import it through the page as a module script.
  const { readFileSync } = await import('node:fs');
  moduleSource = readFileSync(new URL('../../web/runtime/graphics.js', import.meta.url), 'utf8');
  await startServer();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  // Evaluate the module by rewriting its `export` keywords and exposing the result.
  await page.evaluate((source) => {
    const transformed = source
      .replace(/^export (class|function|const|let)/gm, '$1')
      .concat('\nwindow.__graphics = { detectGraphicsCapabilities, GPUCompositor, MediaEncoder, FrameMeter, OffscreenRenderer, srgbToLinear, linearToSrgb, premultiplyAlpha, unpremultiplyAlpha, convertColorSpace, toLinearFloat, fromLinearFloat, normalizedPixelSample };');
    // eslint-disable-next-line no-new-func
    new Function(transformed)();
  }, moduleSource);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.close();
});

test('capability probe reports the truth about this browser', async () => {
  if (skip()) return;
  const caps = await page.evaluate(() => window.__graphics.detectGraphicsCapabilities(window));
  assert.equal(caps.webgl2, true, 'expected WebGL2 in Chromium');
  assert.equal(caps.webcodecs, true, 'expected WebCodecs in Chromium');
  assert.equal(caps.offscreenCanvas, true);
  assert.equal(caps.wasm, true);
  assert.ok(caps.maxTextureSize >= 1024, `maxTextureSize ${caps.maxTextureSize}`);
  assert.equal(typeof caps.renderer, 'string');
  console.log(`# renderer: ${caps.vendor} / ${caps.renderer} (max texture ${caps.maxTextureSize})`);
});

test('compositor compiles a program, caches it, and draws real pixels', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.getElementById('c');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1 });
    if (!compositor.available) return { available: false };

    compositor.resize(300, 200, { dpr: 1 });
    const size = { width: canvas.width, height: canvas.height };

    // A solid colour source, so a readback proves the pipeline end to end.
    const source = document.createElement('canvas');
    source.width = 64;
    source.height = 64;
    const ctx = source.getContext('2d');
    ctx.fillStyle = 'rgb(0, 200, 120)';
    ctx.fillRect(0, 0, 64, 64);

    const texture = compositor.texture('solid', source);
    const drawn = compositor.draw(texture, { opacity: 1 });
    const again = compositor.texture('solid', source); // must hit the pool

    const gl = canvas.getContext('webgl2');
    const pixels = compositor.readPixels(0, 0, canvas.width, canvas.height);
    gl.finish();
    let coloured = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0 && pixels[i + 1] > 40) coloured += 1;

    compositor.program(); // second call must be a cache hit
    const diagnostics = compositor.diagnostics();
    compositor.dispose();
    return {
      available: true,
      size,
      drawn,
      sameHandle: texture === again,
      colouredRatio: coloured / (canvas.width * canvas.height),
      diagnostics,
    };
  });
  assert.equal(result.available, true, 'WebGL2 compositor unavailable');
  assert.equal(result.drawn, true);
  assert.equal(result.sameHandle, true, 'texture pool returned a new handle for a cached key');
  assert.ok(result.colouredRatio > 0.9, `readback not painted (${result.colouredRatio})`);
  assert.equal(result.diagnostics.textureHits, 1);
  assert.equal(result.diagnostics.textureMisses, 1);
  assert.equal(result.diagnostics.compiles, 1);
  assert.ok(result.diagnostics.shaderHits >= 1, 'shader cache did not hit');
});

test('adaptive quality changes the backing store, not the CSS size', async () => {
  if (skip()) return;
  const sizes = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 2 });
    compositor.resize(400, 300, { dpr: 2 });
    const high = { w: canvas.width, h: canvas.height };
    compositor.setQuality('minimal');
    const minimal = { w: canvas.width, h: canvas.height };
    compositor.setQuality('balanced');
    const balanced = { w: canvas.width, h: canvas.height };
    compositor.dispose();
    return { high, minimal, balanced };
  });
  assert.ok(sizes.high.w > sizes.balanced.w, 'quality drop did not reduce the backing store');
  assert.ok(sizes.balanced.w > sizes.minimal.w);
  assert.equal(sizes.high.w, 800, 'high quality at dpr 2 of 400 css px should be 800');
});

test('texture pool evicts under pressure instead of growing without bound', async () => {
  if (skip()) return;
  const stats = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', maxTextures: 3 });
    const make = (colour) => {
      const source = document.createElement('canvas');
      source.width = 16;
      source.height = 16;
      const ctx = source.getContext('2d');
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 16, 16);
      return source;
    };
    for (const colour of ['#f00', '#0f0', '#00f', '#ff0', '#0ff']) {
      compositor.texture(colour, make(colour));
    }
    const result = compositor.diagnostics();
    compositor.dispose();
    return result;
  });
  assert.ok(stats.textures <= 3, `pool grew to ${stats.textures}`);
  assert.ok(stats.evictions >= 2, `expected evictions, got ${stats.evictions}`);
});

test('context loss is detected and the pipeline recompiles on restore', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const compositor = new GPUCompositor({ canvas, quality: 'high' });
    const source = document.createElement('canvas');
    source.width = 8;
    source.height = 8;
    source.getContext('2d').fillRect(0, 0, 8, 8);
    compositor.texture('t', source);
    compositor.program();

    const gl = compositor.gl;
    const extension = gl.getExtension('WEBGL_lose_context');
    extension.loseContext();
    await new Promise((r) => setTimeout(r, 60));
    const afterLoss = compositor.diagnostics();

    extension.restoreContext();
    await new Promise((r) => setTimeout(r, 250));
    const afterRestore = compositor.diagnostics();
    // Redraw after restore: the compositor must be usable again, which means the
    // program and texture caches were invalidated, not reused.
    const redrawn = compositor.available
      ? compositor.draw(compositor.texture('t2', source), { opacity: 1 })
      : false;
    const finalStats = compositor.diagnostics();
    compositor.dispose();
    return { afterLoss, afterRestore, redrawn, finalStats };
  });
  assert.equal(result.afterLoss.lost !== false || result.afterLoss.contextLosses >= 1, true, 'context loss not observed');
  assert.ok(result.afterRestore.restores >= 1, 'restore was not observed');
  assert.equal(result.redrawn, true, 'compositor unusable after restore');
  assert.ok(result.finalStats.compiles >= 2, 'program was not recompiled after restore');
});

test('WebCodecs encodes frames and decodes the same number back', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { MediaEncoder } = window.__graphics;
    const encoder = new MediaEncoder({ win: window });
    if (!encoder.available) return { ok: false, reason: 'unavailable' };
    const width = 160;
    const height = 284;
    const frames = [];
    for (let i = 0; i < 12; i += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      const hue = (i * 30) % 360;
      ctx.fillStyle = `hsl(${hue}, 80%, 50%)`;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(10 + i * 8, 40, 40, 120);
      frames.push(canvas);
    }
    const roundTrip = await encoder.roundTrip(frames, { codec: 'vp8', width, height, framerate: 30 });
    return { ok: roundTrip.ok, reason: roundTrip.reason, encoded: roundTrip.encoded, decoded: roundTrip.decoded };
  });
  assert.equal(result.ok, true, `round trip failed: ${result.reason}`);
  assert.equal(result.decoded.frames, 12, `decoded ${result.decoded.frames} of 12 frames`);
  assert.equal(result.decoded.width, 160);
  assert.equal(result.decoded.height, 284);
  assert.ok(result.encoded.bytes > 1000, `suspiciously small encode: ${result.encoded.bytes} bytes`);
  const expected = Math.round((11 * 1e6) / 30);
  assert.ok(
    Math.abs(result.decoded.lastTimestamp - expected) < 40000,
    `timestamps drifted: ${result.decoded.lastTimestamp} vs ~${expected}`,
  );
});

test('frame meter measures real rAF intervals during a spring animation', async () => {
  if (skip()) return;
  const meter = await page.evaluate(async () => {
    const { FrameMeter } = window.__graphics;
    const result = new FrameMeter({ window: 120 });
    let frames = 0;
    await new Promise((done) => {
      const loop = (ts) => {
        result.tick(ts);
        frames += 1;
        if (frames < 90) requestAnimationFrame(loop);
        else done();
      };
      requestAnimationFrame(loop);
    });
    return result.report();
  });
  assert.ok(meter.samples > 30, `only ${meter.samples} intervals`);
  assert.ok(meter.fps > 10, `measured ${meter.fps} fps - implausible for rAF`);
  assert.ok(meter.p50 > 1 && meter.p50 < 200, `p50 ${meter.p50}ms`);
  console.log(`# frame meter: ${JSON.stringify(meter)}`);
});

test('shader compilation errors are reported, not swallowed', async () => {
  if (skip()) return;
  const error = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas });
    try {
      compositor.program({ fragment: '#version 300 es\nprecision mediump float;\nout vec4 c;\nvoid main(){ c = undefined_thing; }' });
      return null;
    } catch (thrown) {
      return String(thrown.message);
    } finally {
      compositor.dispose();
    }
  });
  assert.ok(error && /shader compile failed|undefined_thing/.test(error), `expected a compile error, got ${error}`);
});

test('sRGB transfer functions are the real curves, not a 2.2 gamma stand-in', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { srgbToLinear, linearToSrgb } = window.__graphics;
    const samples = [0, 0.04, 0.04045, 0.2, 0.5, 0.9, 1];
    return samples.map((value) => {
      const linear = srgbToLinear(value);
      return { value, linear, back: linearToSrgb(linear) };
    });
  });
  result.forEach((row) => {
    assert.ok(Math.abs(row.back - row.value) < 1e-6, `round trip drifted at ${row.value}: ${row.back}`);
  });
  const mid = result.find((row) => row.value === 0.5);
  // 0.5 sRGB is ~0.2140 linear; the 2.2 approximation would give ~0.2176.
  assert.ok(Math.abs(mid.linear - 0.2140) < 0.001, `0.5 sRGB -> ${mid.linear} linear`);
  assert.ok(Math.abs(mid.linear - 0.5 ** 2.2) > 0.002, 'the exact curve must differ from the gamma approximation');
});

test('premultiplied alpha round-trips within 8-bit quantisation, and transparent stays transparent', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { premultiplyAlpha, unpremultiplyAlpha, normalizedPixelSample } = window.__graphics;
    const rgba = [200, 100, 50, 255, 200, 100, 50, 128, 200, 100, 50, 0];
    const premultiplied = premultiplyAlpha(rgba);
    return {
      premultiplied: Array.from(premultiplied),
      back: Array.from(unpremultiplyAlpha(premultiplied)),
      normalised: Array.from(normalizedPixelSample(premultiplied)),
    };
  });
  assert.deepEqual(result.premultiplied.slice(0, 8), [200, 100, 50, 255, 100, 50, 25, 128]);
  // Un-premultiplying 100 at alpha 128 is 199.2, so 8-bit storage cannot be exact.
  // Assert the real bound instead of hiding it behind a loose deepEqual: at most
  // one level of drift per channel, and opaque pixels must be untouched.
  const back = result.back.slice(0, 8);
  assert.deepEqual(back.slice(0, 4), [200, 100, 50, 255], 'opaque pixels must round-trip exactly');
  [200, 100, 50, 128].forEach((expected, index) => {
    assert.ok(Math.abs(back[4 + index] - expected) <= 1, `channel ${index}: ${back[4 + index]} vs ${expected}`);
  });
  // A fully transparent pixel must stay transparent rather than becoming black paint.
  assert.deepEqual(result.normalised.slice(8), [0, 0, 0, 0]);
});

test('colour-space conversion: float path is exact, byte path is honestly lossy, P3 is refused', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { convertColorSpace, toLinearFloat, fromLinearFloat } = window.__graphics;
    const rgba = new Uint8ClampedArray([128, 64, 32, 255, 16, 8, 4, 128]);
    let refusal = null;
    try {
      convertColorSpace(rgba, { from: 'display-p3', to: 'srgb' });
    } catch (error) {
      refusal = String(error.message);
    }
    const linearFloat = toLinearFloat(rgba);
    return {
      linearBytes: Array.from(convertColorSpace(rgba, { from: 'srgb', to: 'linear' })),
      linearFloat: Array.from(linearFloat).map((value) => Number(value.toFixed(6))),
      floatBack: Array.from(fromLinearFloat(linearFloat)),
      refusal,
    };
  });
  assert.deepEqual(result.linearBytes.slice(0, 4), [55, 13, 4, 255], 'sRGB 128/64/32 in linear bytes');
  assert.ok(Math.abs(result.linearFloat[0] - 0.215861) < 0.0005, `float linear ${result.linearFloat[0]}`);
  // sRGB 16 is 0.00518 linear: two significant figures in float, but only the
  // single byte value 1 in 8-bit linear storage - a ~40% relative error.
  assert.ok(result.linearFloat[4] > 0.005 && result.linearFloat[4] < 0.0055, `shadow float ${result.linearFloat[4]}`);
  assert.equal(result.linearBytes[4], 1, 'byte storage crushes the shadow to one level');
  assert.deepEqual(result.floatBack.slice(0, 4), [128, 64, 32, 255], 'float round trip must be exact to the byte');
  assert.ok(
    Math.abs(result.linearBytes[2] - 4) <= 1 && result.floatBack[2] === 32,
    'byte storage shows the quantisation the float path avoids',
  );
  assert.match(result.refusal ?? '', /unsupported colour conversion/, 'wide-gamut conversion must be refused, not faked');
});

test('OffscreenCanvas renders in a Worker while the main thread stays free', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { OffscreenRenderer } = window.__graphics;
    const renderer = new OffscreenRenderer({ width: 32, height: 32, win: window });
    if (!renderer.supported) return { supported: false, reason: renderer.reason };
    const started = await renderer.start();
    // Count main-thread frames while the worker draws: a main-thread renderer
    // would compete for these, a transferred canvas must not.
    let mainThreadTicks = 0;
    const tick = () => { mainThreadTicks += 1; if (mainThreadTicks < 30) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const draw = await renderer.draw({ color: [1, 0.5, 0.25, 1], frames: 10 });
    renderer.dispose();
    return { supported: true, renderer: started.renderer, draw, mainThreadTicks };
  });
  assert.ok(result.supported, `worker rendering unavailable: ${result.reason}`);
  assert.equal(result.draw.frames, 10);
  const [r, g, b, a] = result.draw.sample;
  assert.ok(a >= 250, `alpha ${a}`);
  assert.ok(Math.abs(r - 255) < 6 && Math.abs(g - 128) < 8 && Math.abs(b - 64) < 8, `pixel ${r},${g},${b}`);
  assert.ok(result.mainThreadTicks > 0, 'main thread must keep running its own frames');
  console.log(`# worker renderer: ${String(result.renderer).slice(0, 60)} (main-thread ticks ${result.mainThreadTicks})`);
});
