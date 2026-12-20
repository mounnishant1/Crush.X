#!/usr/bin/env node
/**
 * Performance measurement in real Chromium against the integrated production app.
 *
 *   node tools/browser/perf.mjs --target /tmp/prod4 --out artifacts/browser/perf.json
 *
 * What this measures: startup phases, real rAF frame pacing, main-thread input
 * latency, GPU draw throughput and JS heap. What it does NOT measure: thermal
 * behaviour, battery, sustained performance under load, or anything on a phone.
 * This container has no GPU, so WebGL2 runs on SwiftShader - the numbers are
 * software-rasteriser numbers on 2 vCPU and are labelled as such in the output.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const target = resolve(opt('target', '/tmp/prod4'));
const out = resolve(opt('out', 'artifacts/browser/perf.json'));
const chromiumPath = process.env.CRUSHX_CHROMIUM || '/tmp/chromium';
const libs = process.env.CRUSHX_CHROMIUM_LIBS || '/tmp/chromium-libs/lib';
const port = Number(opt('port', '8014'));
if (existsSync(libs)) process.env.LD_LIBRARY_PATH = libs;

const { chromium } = await import('playwright-core');

const server = spawn(process.execPath, [resolve('tools/browser/serve.mjs'), '--root', target, '--port', String(port)], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((done) => {
  server.stdout.on('data', (b) => String(b).includes('listening') && done());
  setTimeout(done, 2500);
});

const evidence = {
  generatedAt: new Date().toISOString(),
  target,
  environment: {
    browser: null,
    hardware: 'container: 2 vCPU, no GPU (SwiftShader), 3 GB RAM budget',
    caveat: 'Desktop headless Chromium under software rasterisation. Not device evidence.',
  },
  startup: null,
  frames: null,
  input: null,
  gpu: null,
  memory: null,
};

const browser = await chromium.launch({
  executablePath: chromiumPath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
evidence.environment.browser = browser.version();

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true });
  const started = Date.now();
  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load', timeout: 30000 });
  // Runtime readiness is the app's own signal, not a guess based on load.
  await page.waitForFunction(() => document.documentElement.dataset.crushRuntime === 'ready', null, { timeout: 20000 });
  const readyAfter = Date.now() - started;

  evidence.startup = await page.evaluate((wallMs) => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]));
    return {
      wallClockToRuntimeReadyMs: wallMs,
      domContentLoadedMs: Math.round(nav?.domContentLoadedEventEnd || 0),
      loadEventMs: Math.round(nav?.loadEventEnd || 0),
      firstPaintMs: paints['first-paint'] ?? null,
      firstContentfulPaintMs: paints['first-contentful-paint'] ?? null,
      domNodes: document.getElementsByTagName('*').length,
      scripts: document.querySelectorAll('script[src]').length,
      bundleBytes: performance.getEntriesByType('resource')
        .filter((entry) => entry.name.includes('crushx-runtime.iife.js'))
        .reduce((total, entry) => total + (entry.transferSize || entry.encodedBodySize || 0), 0),
    };
  }, readyAfter);

  // Real frame pacing: drag-like motion driven by the shared spring at 60 Hz.
  evidence.frames = await page.evaluate(async () => {
    const { Spring } = window.CrushXRuntime.core;
    const spring = new Spring({ stiffness: 420, damping: 42, x: 0 });
    const intervals = [];
    let last = 0;
    let frames = 0;
    spring.setTarget(800);
    await new Promise((done) => {
      const loop = (ts) => {
        if (last) intervals.push(ts - last);
        last = ts;
        spring.step(1 / 60);
        frames += 1;
        if (frames < 150) requestAnimationFrame(loop);
        else done();
      };
      requestAnimationFrame(loop);
    });
    const sorted = [...intervals].sort((a, b) => a - b);
    const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] * 100) / 100;
    return {
      frames,
      meanMs: Math.round((intervals.reduce((a, b) => a + b, 0) / intervals.length) * 100) / 100,
      p50Ms: at(0.5),
      p95Ms: at(0.95),
      maxMs: at(1),
      droppedFrames: intervals.filter((v) => v > 24).length,
      impliedFps: Math.round(1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length)),
      settledWithinFrames: frames,
    };
  });

  // Input latency: dispatch a real click and measure to the next paint.
  evidence.input = await page.evaluate(async () => {
    const button = document.querySelector('.tab-button[data-tab="discover"]') || document.querySelector('.tab-button');
    if (!button) return null;
    const samples = [];
    for (let i = 0; i < 5; i += 1) {
      const before = performance.now();
      button.click();
      // Two rAFs: the handler ran, then the frame that shows it.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      samples.push(performance.now() - before);
    }
    samples.sort((a, b) => a - b);
    return {
      samples: samples.length,
      p50Ms: Math.round(samples[Math.floor(samples.length / 2)] * 100) / 100,
      maxMs: Math.round(samples[samples.length - 1] * 100) / 100,
      note: 'click handler + 2 frames; excludes compositor commit',
    };
  });

  // GPU throughput through the real compositor, not a synthetic loop.
  // Bounded: SwiftShader at a full-frame backing store can spend seconds per
  // draw, so the measurement is capped by draw count *and* a hard timeout. A
  // timeout is recorded as such - never silently replaced by a made-up number.
  evidence.gpu = await Promise.race([
    page.evaluate(async () => {
      const { GPUCompositor, detectGraphicsCapabilities } = window.CrushXRuntime.graphics;
      const caps = detectGraphicsCapabilities(window);
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      const compositor = new GPUCompositor({ canvas, quality: 'high', dpr: 1 });
      if (!compositor.available) return { available: false, renderer: caps.renderer };
      compositor.resize(390, 844, { dpr: 1 });

      const source = document.createElement('canvas');
      source.width = 390;
      source.height = 844;
      const ctx = source.getContext('2d');
      const gradient = ctx.createLinearGradient(0, 0, 390, 844);
      gradient.addColorStop(0, '#ff2d78');
      gradient.addColorStop(1, '#2d6bff');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 390, 844);
      const texture = compositor.texture('perf', source);

      const start = performance.now();
      let draws = 0;
      while (draws < 60 && performance.now() - start < 3000) {
        compositor.draw(texture, { opacity: 1 });
        draws += 1;
      }
      const elapsed = performance.now() - start;
      const pixels = compositor.readPixels(0, 0, 4, 4);
      const diagnostics = compositor.diagnostics();
      compositor.dispose();
      canvas.remove();
      return {
        available: true,
        renderer: caps.renderer,
        vendor: caps.vendor,
        maxTextureSize: caps.maxTextureSize,
        draws,
        elapsedMs: Math.round(elapsed),
        msPerDraw: draws ? Math.round((elapsed / draws) * 100) / 100 : null,
        drawsPerSecond: draws ? Math.round((draws / elapsed) * 1000) : 0,
        backingStore: diagnostics.backingStore,
        readbackAlpha: pixels ? pixels[3] : null,
      };
    }),
    new Promise((done) => setTimeout(() => done({ available: null, error: 'measurement_timeout_45s' }), 45000)),
  ]);

  evidence.memory = await page.evaluate(() => {
    const memory = performance.memory;
    return memory
      ? { usedHeapMB: Math.round(memory.usedJSHeapSize / 1048576), totalHeapMB: Math.round(memory.totalJSHeapSize / 1048576), limitMB: Math.round(memory.jsHeapSizeLimit / 1048576) }
      : null;
  });
} finally {
  await browser.close().catch(() => {});
  server.kill();
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({
  browser: evidence.environment.browser,
  startup: evidence.startup,
  frames: evidence.frames,
  input: evidence.input,
  gpu: evidence.gpu ? { available: evidence.gpu.available, drawsPerSecond: evidence.gpu.drawsPerSecond, renderer: evidence.gpu.renderer } : null,
  memory: evidence.memory,
}, null, 1));
console.log(`-> ${out}`);
