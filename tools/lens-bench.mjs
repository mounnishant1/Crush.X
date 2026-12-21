#!/usr/bin/env node
/**
 * Lens runtime benchmark.
 *
 * Measures the web half of Lens X on this machine and writes
 * `artifacts/lens/perf.json`. These are **Node numbers for the discovery and
 * loading path** — they say nothing about frame rate on a phone, which needs a
 * device. Reporting them as device performance would be a lie, so the artifact
 * records the environment and the scope.
 */
import { performance } from 'node:perf_hooks';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LensCatalog, LensLoader, LensSession, catalogFromManifest } from '../web/runtime/lens.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'web/lenses/manifest.json'), 'utf8'));
const capabilities = { faceTracking: true, rearCamera: true };

const time = (fn, iterations = 1) => {
  const started = performance.now();
  for (let i = 0; i < iterations; i += 1) fn();
  const elapsed = performance.now() - started;
  return { totalMs: Number(elapsed.toFixed(3)), perOpMs: Number((elapsed / iterations).toFixed(4)) };
};

const synthetic = (count) => ({
  schema: 'crushx-lens-manifest-v1',
  generatedBy: 'tools/lens-bench.mjs',
  lenses: Array.from({ length: count }, (_, i) => ({
    id: `bench-lens-${i}`,
    name: `Bench Lens ${i}`,
    category: ['animals', 'beauty', 'scifi', 'fantasy'][i % 4],
    rig: 'face',
    status: 'qualified',
    usesExpressions: i % 3 === 0,
    effects: [`BenchEffect${i}`],
    requires: ['faceTracking'],
    intensity: { min: 0, max: 1, default: 0.5 },
    score: (i % 100) / 100,
    assets: [{ key: `procedural:${i}`, kind: 'procedural-mesh', bytes: 1024 }],
  })),
});

const results = {};

// 1. Real catalog: how long discovery costs for the shipped ten.
const real = catalogFromManifest(manifest, { capabilities });
results.realCatalog = {
  lenses: real.diagnostics().total,
  construct: time(() => catalogFromManifest(manifest, { capabilities }), 200),
  revalidate: time(() => real.active(), 5000),
};

// 2. Scaling: 500 lenses must not turn discovery into a frame hitch.
const big = synthetic(500);
const bigCatalog = catalogFromManifest(big, { capabilities });
results.scaling = {
  lenses: bigCatalog.diagnostics().total,
  construct500: time(() => catalogFromManifest(big, { capabilities }), 20),
  active500: time(() => bigCatalog.active(), 1000),
};

// 3. Loader: coalescing under a burst, and cache hits after.
const fetchAsset = async (asset) => new Uint8Array(asset.bytes);
const loader = new LensLoader({ catalog: real, fetchAsset, budgetBytes: 4 * 1024 * 1024 });
const ids = real.active().map((lens) => lens.id);

const burstStart = performance.now();
await Promise.all(ids.map((id) => loader.load(id)));
await Promise.all(ids.map((id) => loader.load(id)));
results.loader = {
  lenses: ids.length,
  burstAndReplayMs: Number((performance.now() - burstStart).toFixed(3)),
  stats: loader.stats(),
};

// 4. Session churn: enter/switch/applyFace/dispose repeated, the carousel path.
const session = new LensSession({ catalog: real, loader, env: { dpr: 2, sizeClass: 'phone' }, capabilities });
let switches = 0;
const churnStart = performance.now();
for (let round = 0; round < 50; round += 1) {
  for (const id of ids) {
    const entered = await session.enter(id, { thermal: 'nominal' });
    if (!entered.ok) throw new Error(`enter failed: ${entered.reason}`);
    session.setIntensity(0.7);
    session.applyFace({ mouthOpen: 0.5, smile: 0.2, browRaise: 0.1 });
    switches += 1;
  }
}
const churnMs = performance.now() - churnStart;
session.dispose();
results.session = {
  switches,
  totalMs: Number(churnMs.toFixed(2)),
  perSwitchMs: Number((churnMs / switches).toFixed(4)),
};

results.environment = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  scope: 'web runtime discovery + loading only; no GPU, no device, no frame timing',
};

mkdirSync(join(root, 'artifacts/lens'), { recursive: true });
writeFileSync(join(root, 'artifacts/lens/perf.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 1));
