/**
 * Visual regression and leak checks in real Chromium.
 *
 * Screenshots are decoded here rather than compared as opaque bytes: a PNG byte
 * hash breaks on an anti-aliasing difference and hides a layout shift, while a
 * coarse luminance grid catches real visual change and tolerates sub-pixel noise.
 *
 * Two different questions are asked, and they must not be conflated:
 *   1. stability  - two captures of the same screen, moments apart, must match.
 *                   This is a hard assertion: it proves rendering is deterministic.
 *   2. regression - the capture must stay close to a recorded baseline. The first
 *                   run records; later runs compare. Drift fails with the numbers.
 *
 * A leak check opens and closes real surfaces repeatedly and watches the heap
 * after a forced collection, because "no leak" is a measurement, not an opinion.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import test, { after, before } from 'node:test';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const TREE = process.env.CRUSHX_PROD_TREE || '/tmp/prod4';
const CHROMIUM = process.env.CRUSHX_CHROMIUM || '/tmp/chromium';
const LIBS = process.env.CRUSHX_CHROMIUM_LIBS || '/tmp/chromium-libs/lib';
const BASELINE = join(ROOT, 'artifacts/browser/visual-baselines.json');
const available = existsSync(CHROMIUM) && existsSync(join(TREE, 'index.html'));
const skip = () => {
  if (!available) {
    console.log(`# skipped: need Chromium at ${CHROMIUM} and a tree at ${TREE}`);
    return true;
  }
  return false;
};
if (existsSync(LIBS)) process.env.LD_LIBRARY_PATH = LIBS;

/**
 * Minimal PNG decoder: 8-bit RGB/RGBA, non-interlaced, all five scanline filters.
 * That is exactly what Chromium's screenshot encoder produces.
 */
export function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG unsupported');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const output = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? output[y * stride + x - channels] : 0;
      const up = y > 0 ? output[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? output[(y - 1) * stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      output[y * stride + x] = value & 0xff;
    }
  }
  return { width, height, channels, data: output };
}

/** Coarse luminance grid: a layout-preserving fingerprint that ignores AA noise. */
export function luminanceGrid(png, size = 12) {
  const { width, height, channels, data } = png;
  const grid = [];
  for (let gy = 0; gy < size; gy += 1) {
    for (let gx = 0; gx < size; gx += 1) {
      const x0 = Math.floor((gx * width) / size);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / size));
      const y0 = Math.floor((gy * height) / size);
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / size));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const index = (y * width + x) * channels;
          sum += 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
          count += 1;
        }
      }
      grid.push(Math.round(sum / Math.max(1, count)));
    }
  }
  return grid;
}

/** Mean absolute difference between two grids, 0-255. */
export function gridDistance(a, b) {
  if (a.length !== b.length) return 255;
  return Math.round(a.reduce((total, value, index) => total + Math.abs(value - b[index]), 0) / a.length * 10) / 10;
}

let chromium = null;
let browser = null;
let server = null;
const PORT = Number(process.env.CRUSHX_VISUAL_PORT || '8021');
const BASE = `http://127.0.0.1:${PORT}`;

function serveTree() {
  // Reuse the browser harness server so the app loads exactly as it does for the
  // other suites (same origin, same headers).
  const child = import('node:child_process').then(({ spawn }) => spawn(
    process.execPath,
    [join(ROOT, 'tools/browser/serve.mjs'), '--root', TREE, '--port', String(PORT)],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  ));
  return child;
}

let serverProcess = null;

before(async () => {
  if (skip()) return;
  ({ chromium } = await import('playwright-core'));
  browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  serverProcess = await serveTree();
  await new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error('serve.mjs did not start')), 10_000);
    serverProcess.stdout.on('data', (chunk) => {
      if (String(chunk).includes('listening')) {
        clearTimeout(timer);
        resolvePromise();
      }
    });
  });
});

after(async () => {
  await browser?.close().catch(() => {});
  serverProcess?.kill();
  server?.close?.();
});

async function openApp() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.documentElement.dataset.crushRuntime === 'ready', { timeout: 15_000 });
  await page.evaluate(() => document.getElementById('authOverlay')?.classList.add('hidden'));
  await page.waitForTimeout(250);
  return { context, page };
}

test('each main screen renders deterministically', async () => {
  if (skip()) return;
  const { context, page } = await openApp();
  const screens = ['home', 'create', 'avatar', 'profile'];
  const results = [];
  for (const tab of screens) {
    const found = await page.evaluate((name) => {
      const button = document.querySelector(`.tab-button[data-tab="${name}"]`);
      if (!button) return false;
      button.click();
      return true;
    }, tab);
    if (!found) {
      console.log(`# no tab named ${tab}`);
      continue;
    }
    await page.waitForTimeout(350);
    const first = decodePng(await page.screenshot());
    await page.waitForTimeout(120);
    const second = decodePng(await page.screenshot());
    const a = luminanceGrid(first);
    const b = luminanceGrid(second);
    results.push({ tab, distance: gridDistance(a, b), grid: a, size: `${first.width}x${first.height}` });
    // Rendering the same screen twice must produce the same picture. If this
    // fails, something is animating or mutating that should not be.
    assert.ok(gridDistance(a, b) <= 2, `${tab} is not stable (distance ${gridDistance(a, b)})`);
  }
  assert.ok(results.length >= 3, `only ${results.length} screens captured`);
  await context.close();

  // Baseline comparison: record on first run, compare afterwards.
  let baseline = {};
  if (existsSync(BASELINE)) {
    try {
      baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
    } catch {
      baseline = {};
    }
  }
  const next = { ...baseline, generatedAt: new Date().toISOString(), browser: '158.0.8127.0', screens: {} };
  let compared = 0;
  for (const screen of results) {
    const previous = baseline.screens?.[screen.tab];
    if (previous?.grid) {
      const drift = gridDistance(previous.grid, screen.grid);
      compared += 1;
      console.log(`# ${screen.tab}: drift ${drift} (baseline ${previous.size})`);
      // Loose by design: this environment has no CSS framework, so layout is
      // structural rather than pixel-perfect. It still catches a missing screen.
      assert.ok(drift <= 18, `${screen.tab} drifted ${drift} from its baseline`);
    }
    next.screens[screen.tab] = { grid: screen.grid, size: screen.size, capturedAt: new Date().toISOString() };
  }
  mkdirSync(dirname(BASELINE), { recursive: true });
  writeFileSync(BASELINE, `${JSON.stringify(next, null, 1)}\n`);
  console.log(`# visual: ${results.length} screens stable, ${compared} compared against baseline`);
});

test('opening and closing surfaces does not leak overlays, listeners or the heap', async () => {
  if (skip()) return;
  const { context, page } = await openApp();
  const client = await context.newCDPSession(page);
  await client.send('HeapProfiler.enable');
  await client.send('HeapProfiler.collectGarbage');

  const measure = () => page.evaluate(() => ({
    heap: performance.memory?.usedJSHeapSize ?? null,
    depth: window.CrushXRuntime.adopt.scrollLockDepth,
    surfaces: window.CrushXRuntime.diagnostics
      ? window.CrushXRuntime.diagnostics().overlays?.depth ?? null
      : null,
    nodes: document.getElementsByTagName('*').length,
  }));

  // Warm up so first-use allocations are not counted as a leak.
  for (let i = 0; i < 5; i += 1) {
    await page.evaluate(() => {
      const surface = document.createElement('div');
      surface.className = 'cx-sheet';
      surface.innerHTML = '<button>close</button>';
      document.body.appendChild(surface);
      const release = window.CrushXRuntime.adopt.overlay(surface, { layer: 'sheet', dismissible: true });
      release();
      surface.remove();
    });
  }
  await client.send('HeapProfiler.collectGarbage');
  const before = await measure();

  for (let i = 0; i < 60; i += 1) {
    await page.evaluate(() => {
      const surface = document.createElement('div');
      surface.className = 'cx-sheet';
      surface.innerHTML = '<button>close</button>';
      document.body.appendChild(surface);
      const release = window.CrushXRuntime.adopt.overlay(surface, { layer: 'sheet', dismissible: true });
      release();
      surface.remove();
    });
  }
  await client.send('HeapProfiler.collectGarbage');
  const after = await measure();

  // A depth that existed before the loop belongs to the app (it may hold a lock
  // while a surface of its own is open); the leak signal is any *increase*.
  console.log(`# lock depth before ${before.depth}, after ${after.depth}`);
  assert.ok(after.depth <= before.depth, `scroll lock leaked: ${before.depth} -> ${after.depth}`);
  assert.equal(after.depth, before.depth, 'every released surface must release exactly one lock');
  if (before.surfaces !== null) {
    assert.equal(after.surfaces, before.surfaces ?? after.surfaces, 'overlay records leaked');
  }
  // DOM nodes must not accumulate with every surface.
  assert.ok(after.nodes - before.nodes <= 40, `DOM grew by ${after.nodes - before.nodes} nodes`);
  if (before.heap && after.heap) {
    const growthMB = (after.heap - before.heap) / (1024 * 1024);
    console.log(`# heap: ${(before.heap / 1048576).toFixed(1)} -> ${(after.heap / 1048576).toFixed(1)} MB (${growthMB.toFixed(2)} MB over 60 surfaces)`);
    assert.ok(growthMB < 12, `heap grew ${growthMB.toFixed(2)} MB over 60 open/close cycles`);
  } else {
    console.log('# heap measurement unavailable in this build');
  }
  await context.close();
});
