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
    // Strip every `export` keyword (classes, functions, async functions, consts),
    // not just the patterns the module happened to use when this test was written.
    const transformed = source
      .replace(/^export\s+(default\s+)?(?=(async\s+)?(class|function|const|let|var))/gm, '')
      .concat('\nwindow.__graphics = { detectGraphicsCapabilities, GPUCompositor, MediaEncoder, FrameMeter, OffscreenRenderer, MediaExporter, probeExportTargets, sniffContainer, imageSignature, signatureDistance, BLEND_MODES, COMPOSE_MODES, srgbToLinear, linearToSrgb, premultiplyAlpha, unpremultiplyAlpha, convertColorSpace, toLinearFloat, fromLinearFloat, normalizedPixelSample };');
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

test('export targets are measured, and unsupported formats are reported blocked', async () => {
  if (skip()) return;
  const matrix = await page.evaluate(() => window.__graphics.probeExportTargets(window));
  console.log(`# usable containers: ${matrix.usable.join(', ')}`);
  assert.ok(matrix.video.h264.supported, 'this Chromium should encode H.264');
  assert.equal(matrix.video.hevc.supported, false, 'HEVC must be reported unsupported, not guessed');
  assert.ok(matrix.containers['mp4-h264'].supported, 'MP4/H.264 must be offered');
  assert.ok(matrix.usable.includes('mp4-h264'), 'MP4/H.264 must be usable');
  // AAC: the honest claim is that whichever answer the platform gives is what we
  // report, and that MP4-with-AAC is blocked when the encoder is missing.
  if (!matrix.audio.aac.supported) {
    assert.match(matrix.blocked.mp4AAC, /AAC/);
    assert.equal(matrix.containers['mp4-h264,aac']?.supported, undefined, 'no AAC container is invented');
  }
  assert.match(matrix.blocked.hdr, /not offered|not verified/i);
});

test('H.264 MP4 export decodes back with the right dimensions, duration and frames', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { MediaExporter, probeExportTargets } = window.__graphics;
    const matrix = await probeExportTargets(window);
    if (!matrix.usable.includes('mp4-h264')) return { skipped: 'mp4-h264 unavailable' };

    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 284;
    const ctx = canvas.getContext('2d');
    const exporter = new MediaExporter({ win: window });
    const recorded = await exporter.record({
      canvas,
      frames: 24,
      fps: 30,
      mime: 'video/mp4;codecs=avc1.42001f',
      draw: (t) => {
        // A moving composition, so a frozen-frame bug would show up in the
        // signature comparison below.
        ctx.fillStyle = `hsl(${Math.round(t * 300)}, 85%, 50%)`;
        ctx.fillRect(0, 0, 160, 284);
        ctx.fillStyle = '#fff';
        ctx.fillRect(12 + Math.round(t * 120), 40, 24, 24);
      },
    });
    if (!recorded.ok) return { failed: recorded.reason };
    const verification = await exporter.verify(recorded.blob, {
      expect: { width: 160, height: 284, durationMs: 800, durationToleranceMs: 500, minFrames: 8 },
    });
    return {
      bytes: recorded.bytes,
      recorderMime: recorded.recorderMime,
      header: recorded.header,
      verification,
    };
  });
  if (result.skipped || result.failed) {
    assert.fail(`MP4/H.264 export did not run: ${result.skipped ?? result.failed}`);
  }
  console.log(`# mp4: ${result.bytes} bytes, mime ${result.recorderMime}, header ${result.header.header}`);
  assert.equal(result.header.container, 'mp4', 'not an MP4 file');
  assert.ok(result.header.videoCodecs.includes('avc1'), `expected avc1 in container, saw ${result.header.videoCodecs}`);
  assert.equal(result.verification.width, 160);
  assert.equal(result.verification.height, 284);
  assert.ok(result.verification.decodedFrames >= 8, `decoder delivered ${result.verification.decodedFrames} frames`);
  assert.ok(result.verification.durationMs > 300, `duration ${result.verification.durationMs} ms`);
  assert.deepEqual(result.verification.checks, {
    dimensions: true, duration: true, frames: true, audio: true,
  });
});

test('VP9 + Opus WebM export carries a decodable audio track', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { MediaExporter } = window.__graphics;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const exporter = new MediaExporter({ win: window });
    const recorded = await exporter.record({
      canvas,
      frames: 20,
      fps: 30,
      mime: 'video/webm;codecs=vp9,opus',
      audio: { frequency: 440, gain: 0.4 },
      draw: (t) => {
        ctx.fillStyle = `rgb(${Math.round(255 * t)}, 40, 90)`;
        ctx.fillRect(0, 0, 128, 128);
      },
    });
    if (!recorded.ok) return { failed: recorded.reason };
    const verification = await exporter.verify(recorded.blob, {
      expect: { width: 128, height: 128, minFrames: 6, audio: true, minRms: 0.0005 },
      measureAudio: true,
    });
    return {
      bytes: recorded.bytes,
      header: recorded.header,
      recorderMime: recorded.recorderMime,
      audioMuxed: recorded.audioMuxed,
      sourceRms: recorded.sourceRms,
      verification,
    };
  });
  if (result.failed) assert.fail(`WebM export failed: ${result.failed}`);
  console.log(`# webm: ${result.bytes} bytes, recorder mime ${result.recorderMime}, codecs ${result.header.videoCodecs}/${result.header.audioCodecs}, source rms ${result.sourceRms}`);
  assert.equal(result.header.container, 'webm', `expected webm, saw ${result.header.container} (${result.header.header})`);
  assert.match(result.recorderMime, /opus/i, 'the recorder did not mux an audio track');
  assert.ok(
    result.header.videoCodecs.some((codec) => /vp0[89]|V_VP[89]/.test(codec)),
    `expected a VPx codec marker, saw ${JSON.stringify(result.header)}`,
  );
  assert.ok(
    result.header.audioCodecs.some((codec) => /A_OPUS|Opus/.test(codec)),
    `expected an Opus marker, saw ${JSON.stringify(result.header)}`,
  );
  assert.ok(result.verification.decodedFrames >= 6, `frames ${result.verification.decodedFrames}`);
  assert.equal(result.audioMuxed, true, 'the muxed file must declare an audio codec');
  assert.ok(result.sourceRms > 0.001, `tone at the encoder input had rms ${result.sourceRms}`);
  // Playback-level RMS needs an audio output device; headless has none, so the
  // measured flag - not a fabricated number - is what gets asserted here.
  if (result.verification.audio.measured) {
    assert.ok(result.verification.audio.rms > 0.0005, `playback rms ${result.verification.audio.rms}`);
  } else {
    console.log(`# webm playback level unavailable: ${result.verification.audio.note}`);
  }
});

test('preview and export agree on the composition, within codec tolerance', async () => {
  if (skip()) return;
  const result = await page.evaluate(async () => {
    const { MediaExporter, imageSignature, signatureDistance } = window.__graphics;
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 160;
    const ctx = canvas.getContext('2d');
    const draw = (t) => {
      ctx.fillStyle = '#0b3d91';
      ctx.fillRect(0, 0, 160, 160);
      ctx.fillStyle = '#f4c430';
      ctx.fillRect(Math.round(t * 80), 40, 60, 60);
    };
    // Preview signature from the live canvas composition.
    draw(0.5);
    const preview = imageSignature(ctx.getImageData(0, 0, 160, 160));

    const exporter = new MediaExporter({ win: window });
    const recorded = await exporter.record({
      canvas, frames: 20, fps: 30, mime: 'video/mp4;codecs=avc1.42001f', draw,
    });
    if (!recorded.ok) return { failed: recorded.reason };
    const verification = await exporter.verify(recorded.blob, { expect: { minFrames: 6 }, captureAt: 0.5 });
    if (!verification.signature || verification.signature.error) return { failed: 'no decoded signature' };
    return {
      preview,
      exported: verification.signature,
      distance: signatureDistance(preview, verification.signature),
      frames: verification.decodedFrames,
    };
  });
  if (result.failed) assert.fail(`parity check could not run: ${result.failed}`);
  console.log(`# parity: preview ${JSON.stringify(result.preview.mean)} vs export ${JSON.stringify(result.exported.mean)} (distance ${result.distance})`);
  // The codec is lossy and the capture is at a different instant of the motion,
  // so the assertion is on composition, not on bytes: the same dominant colours
  // within a generous per-channel mean tolerance.
  assert.ok(result.distance <= 24, `mean colour distance ${result.distance} between preview and export`);
  assert.ok(result.exported.mean.b > 40, 'export lost the blue field');
});

test('blend modes composite the way their names promise', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1 });
    if (!compositor.available) return { available: false };
    compositor.resize(64, 64, { dpr: 1 });

    const solid = (r, g, b) => {
      const source = document.createElement('canvas');
      source.width = 64; source.height = 64;
      const ctx = source.getContext('2d');
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, 64, 64);
      return source;
    };
    const base = compositor.texture('red', solid(255, 0, 0));
    const over = compositor.texture('blue', solid(0, 0, 255));
    const pixel = () => {
      const data = compositor.readPixels(32, 32, 1, 1);
      return [data[0], data[1], data[2], data[3]];
    };

    const out = {};
    // Baseline: draw red with a clear, then blue on top with each blend mode.
    compositor.draw(base, { blend: 'normal' });
    out.red = pixel();
    compositor.draw(over, { blend: 'normal', clear: false });
    out.normal = pixel();
    compositor.draw(base, { blend: 'normal' });
    compositor.draw(over, { blend: 'multiply', clear: false });
    out.multiply = pixel();
    compositor.draw(base, { blend: 'normal' });
    compositor.draw(over, { blend: 'screen', clear: false });
    out.screen = pixel();
    compositor.draw(base, { blend: 'normal' });
    compositor.draw(over, { blend: 'add', clear: false });
    out.add = pixel();
    return out;
  });
  assert.ok(result.available !== false, 'compositor unavailable');
  assert.deepEqual(result.red.slice(0, 3), [255, 0, 0]);
  assert.deepEqual(result.normal.slice(0, 3), [0, 0, 255], 'normal must replace');
  // multiply: red (1,0,0) * blue (0,0,1) = black.
  result.multiply.slice(0, 3).forEach((value) => assert.ok(value <= 8, `multiply gave ${result.multiply}`));
  // screen: 1-(1-r)(1-b) = magenta.
  assert.ok(result.screen[0] > 240 && result.screen[1] < 16 && result.screen[2] > 240, `screen gave ${result.screen}`);
  // add: red + blue = magenta, clamped.
  assert.ok(result.add[0] > 240 && result.add[2] > 240, `add gave ${result.add}`);
});

test('effects and masks are real shader work, verified by readback', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1 });
    compositor.resize(64, 64, { dpr: 1 });

    const source = document.createElement('canvas');
    source.width = 64; source.height = 64;
    const ctx = source.getContext('2d');
    ctx.fillStyle = 'rgb(200,200,200)';
    ctx.fillRect(0, 0, 64, 64);
    const grey = compositor.texture('grey', source);

    const sample = (x) => {
      const data = compositor.readPixels(x, 32, 1, 1);
      return [data[0], data[1], data[2], data[3]];
    };
    const out = {};
    compositor.draw(grey, {});
    out.plain = sample(32);
    compositor.draw(grey, { effect: { brightness: 0.5 } });
    out.halfBrightness = sample(32);
    compositor.draw(grey, { effect: { saturation: 0 } });
    out.desaturated = sample(32);
    compositor.draw(grey, { effect: { tint: [1, 0.5, 0.25, 1] } });
    out.tinted = sample(32);

    // Mask: left half opaque, right half transparent.
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = 64; maskCanvas.height = 64;
    const maskCtx = maskCanvas.getContext('2d');
    maskCtx.fillStyle = 'rgba(255,255,255,1)';
    maskCtx.fillRect(0, 0, 32, 64);
    const mask = compositor.texture('mask', maskCanvas);
    compositor.draw(grey, { mask });
    out.maskedLeft = sample(8);
    out.maskedRight = sample(56);
    return out;
  });
  assert.ok(Math.abs(result.plain[0] - 200) <= 3, `plain ${result.plain}`);
  assert.ok(Math.abs(result.halfBrightness[0] - 100) <= 6, `half brightness ${result.halfBrightness}`);
  // Desaturating grey changes nothing - that is the correct result for a neutral input.
  assert.ok(Math.abs(result.desaturated[0] - result.plain[0]) <= 2, `desaturated grey ${result.desaturated}`);
  assert.ok(result.tinted[1] < result.plain[1] * 0.65, `tint did not reduce green: ${result.tinted}`);
  assert.equal(result.maskedLeft[3], 255, 'masked-in pixel must be opaque');
  assert.equal(result.maskedRight[3], 0, 'masked-out pixel must be discarded');
});

test('compose modes express overlay and difference that fixed-function blending cannot', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1 });
    compositor.resize(64, 64, { dpr: 1 });
    const solid = (r, g, b) => {
      const source = document.createElement('canvas');
      source.width = 64; source.height = 64;
      const ctx = source.getContext('2d');
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, 64, 64);
      return source;
    };
    const white = compositor.texture('w', solid(255, 255, 255));
    const grey = compositor.texture('g', solid(64, 64, 64));
    const sample = () => {
      const data = compositor.readPixels(32, 32, 1, 1);
      return [data[0], data[1], data[2], data[3]];
    };
    const out = {};
    compositor.compose(white, grey, { mode: 'difference' });
    out.difference = sample();
    compositor.compose(grey, white, { mode: 'multiply' });
    out.multiply = sample();
    compositor.compose(white, grey, { mode: 'screen' });
    out.screen = sample();
    compositor.compose(grey, white, { mode: 'overlay' });
    out.overlay = sample();
    out.passes = compositor.stats.composePasses;
    return out;
  });
  // |255 - 64| = 191.
  assert.ok(Math.abs(result.difference[0] - 191) <= 4, `difference ${result.difference}`);
  // 255*64/255 = 64.
  assert.ok(Math.abs(result.multiply[0] - 64) <= 4, `multiply ${result.multiply}`);
  // screen(255, 64) = 255.
  assert.ok(result.screen[0] >= 250, `screen ${result.screen}`);
  // overlay with base 255 stays white.
  assert.ok(result.overlay[0] >= 250, `overlay ${result.overlay}`);
  assert.equal(result.passes, 4);
});

test('render targets ping-pong offscreen, and the memory budget refuses instead of crashing', async () => {
  if (skip()) return;
  const result = await page.evaluate(() => {
    const { GPUCompositor } = window.__graphics;
    const canvas = document.createElement('canvas');
    const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1, budgetBytes: 256 * 1024 });
    compositor.resize(64, 64, { dpr: 1 });

    const solid = (r, g, b) => {
      const source = document.createElement('canvas');
      source.width = 64; source.height = 64;
      const ctx = source.getContext('2d');
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, 64, 64);
      return source;
    };
    const red = compositor.texture('red', solid(255, 0, 0));
    const blue = compositor.texture('blue', solid(0, 0, 255));
    const target = compositor.createTarget('scratch', 64, 64);

    const executed = compositor.runGraph([
      { op: 'target', name: 'scratch' },
      { op: 'draw', texture: red },
      { op: 'canvas' },
      { op: 'compose', top: blue, bottom: target.texture, mode: 'multiply' },
    ]);
    const data = compositor.readPixels(32, 32, 1, 1);

    // Now blow the budget: 512x512 = 1 MB per upload, budget is 256 KB.
    const big = document.createElement('canvas');
    big.width = 512; big.height = 512;
    big.getContext('2d').fillRect(0, 0, 512, 512);
    const refused = compositor.texture('big', big);
    return {
      executed,
      pixel: [data[0], data[1], data[2], data[3]],
      refused: refused === null,
      refusals: compositor.stats.budgetRefusals,
      diagnostics: compositor.diagnostics(),
    };
  });
  assert.equal(result.executed, 4, 'the graph did not run every step');
  // red multiplied by blue = black.
  result.pixel.slice(0, 3).forEach((value) => assert.ok(value <= 8, `graph pixel ${result.pixel}`));
  assert.equal(result.refused, true, 'an over-budget upload must be refused');
  assert.ok(result.refusals >= 1);
  assert.ok(result.diagnostics.textureBytes <= result.diagnostics.budgetBytes, 'budget exceeded');
  assert.equal(result.diagnostics.targets, 1);
});

