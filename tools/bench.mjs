#!/usr/bin/env node
/**
 * Runtime microbenchmarks.
 *
 * These measure the unified runtime's own hot paths in V8. They are NOT device
 * frame timings: this machine has no browser, no GPU and no thermal model, so an
 * "FPS" number here would be fiction. What they do give us is a defensible
 * before/after for the algorithms that were replaced, plus regression floors for
 * CI on any machine.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FIXED_DT, SPRINGS, Spring } from '../web/runtime/motion.js';
import { OverlayCoordinator } from '../web/runtime/overlays.js';
import { StateStore, serialise } from '../web/runtime/state.js';
import { EditDocument } from '../web/runtime/media.js';
import { Outbox } from '../web/runtime/sync.js';
import { PerformanceGovernor, FrameMonitor, TaskScheduler } from '../web/runtime/perf.js';
import { chooseQuality, budgetFor } from '../web/runtime/env.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms

function time(fn, iterations) {
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = now();
    fn(i);
    samples.push(now() - start);
  }
  samples.sort((a, b) => a - b);
  const p = (q) => samples[Math.min(samples.length - 1, Math.floor(samples.length * q))];
  return {
    iterations,
    p50_us: Number((p(0.5) * 1000).toFixed(2)),
    p95_us: Number((p(0.95) * 1000).toFixed(2)),
    max_us: Number((samples[samples.length - 1] * 1000).toFixed(2)),
  };
}

const results = {};

// ---- 1. spring integration ------------------------------------------------
results.springStep = time(() => {
  const spring = new Spring({ ...SPRINGS.sheet, x: 0 });
  spring.setTarget(400);
  for (let i = 0; i < 20; i += 1) spring.step(FIXED_DT);
}, 2000);

// ---- 2. frame-rate independence (before/after evidence) -------------------
// Naive integration (one step per frame with the frame's own dt) is what most
// implementations do; it drifts between refresh rates. Ours must not.
function naiveTrajectory(frameDt, target = 400, duration = 0.3) {
  let x = 0;
  let v = 0;
  let elapsed = 0;
  const k = SPRINGS.sheet.stiffness;
  const c = SPRINGS.sheet.damping;
  while (elapsed < duration) {
    const a = -k * (x - target) - c * v;
    v += a * frameDt;
    x += v * frameDt;
    elapsed += frameDt;
  }
  return x;
}
function fixedTrajectory(frameDt, target = 400, duration = 0.3) {
  const spring = new Spring({ ...SPRINGS.sheet, x: 0 });
  spring.setTarget(target);
  let elapsed = 0;
  while (elapsed < duration) {
    spring.step(frameDt);
    elapsed += frameDt;
  }
  return spring.x;
}
const naiveSpread = Math.abs(naiveTrajectory(1 / 60) - naiveTrajectory(1 / 120));
const fixedSpread = Math.abs(fixedTrajectory(1 / 60) - fixedTrajectory(1 / 120));
results.frameRateIndependence = {
  metric: 'position divergence between 60 Hz and 120 Hz after 300 ms (px)',
  naive_single_step_px: Number(naiveSpread.toFixed(3)),
  substepped_px: Number(fixedSpread.toFixed(3)),
  improvement_x: fixedSpread < 0.001 ? null : Number((naiveSpread / fixedSpread).toFixed(1)),
  exact_match: fixedSpread < 0.001,
};

// ---- 3. overlay coordinator ----------------------------------------------
results.overlayCycle = time(() => {
  const coordinator = new OverlayCoordinator();
  coordinator.open({ id: 'sheet', kind: 'sheet' });
  coordinator.open({ id: 'dialog', kind: 'dialog' });
  coordinator.close('dialog');
  coordinator.close('sheet');
}, 2000);

// ---- 4. state write + serialise (the old replacer form is compared) -------
const storage = {
  map: new Map(),
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; },
  setItem(k, v) { this.map.set(k, v); },
};
const store = new StateStore({ storage });
store.switchAccount('bench');
store.update(({ account }) => { account.posts.push({ id: 'p0' }); }, { accountId: 'bench' });
results.stateWrite = time((i) => {
  store.update(({ account }) => {
    account.posts.push({ id: `p${i}` });
    if (account.posts.length > 200) account.posts.shift();
  }, { accountId: 'bench' });
}, 1000);

const payload = { schema: 'x', revision: 7, accounts: { bench: { posts: [{ id: 'p', caption: 'hello' }] } }, drafts: { 'bench::create': { payload: { caption: 'draft' } } } };
results.serialise = time(() => { serialise(payload); }, 2000);
results.jsonStringify = time(() => { JSON.stringify(payload); }, 2000);

// ---- 5. edit document plan ------------------------------------------------
const doc = new EditDocument();
for (let i = 0; i < 8; i += 1) doc.addLayer({ kind: 'image', source: `s${i}`, effects: [{ type: 'blur', amount: i }] });
doc.addTrack({ kind: 'video' });
for (let i = 0; i < 20; i += 1) doc.addClip('track_1', { duration: 1, start: i });
results.editPlan = time(() => { doc.plan(); }, 500);

// ---- 6. sync enqueue with dedupe -----------------------------------------
const outbox = new Outbox({ transport: async () => ({ ok: true }), storage: { map: new Map(), getItem() { return null; }, setItem() {} } });
results.outboxEnqueue = time((i) => {
  outbox.enqueue({ kind: 'like', payload: { post: `p${i % 50}` }, accountId: 'bench' });
}, 1000);

// ---- 7. governor evaluation ---------------------------------------------
const monitor = new FrameMonitor();
for (let i = 0; i < 60; i += 1) monitor.add(16.6);
const governor = new PerformanceGovernor({ env: { reducedMotion: false, saveData: false }, monitor, scheduler: new TaskScheduler(), now: () => 0 });
results.governorEvaluate = time(() => { governor.evaluate({ chooseQuality }); }, 2000);

// ---- 8. scheduler overhead ----------------------------------------------
results.schedulerEnqueue = time(() => {
  const scheduler = new TaskScheduler();
  scheduler.enqueue(async () => 1, { priority: 'visible' });
}, 1000);

const summary = {
  generatedAt: new Date().toISOString(),
  environment: {
    runtime: `node ${process.version}`,
    platform: `${process.platform}/${process.arch}`,
    cpu: process.cpu?.().model || 'unknown',
    note: 'V8 microbenchmarks on this container. Not device frame timing; no browser or GPU was available.',
  },
  results,
  floors: {
    springStep_p95_us_max: 200,
    overlayCycle_p95_us_max: 200,
    stateWrite_p95_us_max: 2000,
    editPlan_p95_us_max: 4000,
  },
};

const failures = Object.entries(summary.floors).filter(([key, limit]) => {
  const name = key.replace(/_p95_us_max$/, '');
  return results[name] && results[name].p95_us > limit;
});

mkdirSync(join(root, 'artifacts', 'ui'), { recursive: true });
writeFileSync(join(root, 'artifacts', 'ui', 'bench.json'), JSON.stringify({ ...summary, failures }, null, 2));

const md = [
  '# Crush.X runtime benchmarks',
  '',
  `Generated: ${summary.generatedAt}`,
  '',
  `Environment: ${summary.environment.runtime}, ${summary.environment.platform}, CPU \`${summary.environment.cpu}\`.`,
  '',
  '> These are V8 microbenchmarks of the runtime algorithms. They are **not** device',
  '> frame timings: no browser, GPU or phone was available in this environment.',
  '',
  '| path | iterations | p50 | p95 | max | floor (p95) |',
  '|---|---|---|---|---|---|',
];
for (const [name, r] of Object.entries(results)) {
  if (r.iterations === undefined) continue;
  const limit = summary.floors[`${name}_p95_us_max`];
  md.push(`| \`${name}\` | ${r.iterations} | ${r.p50_us} µs | ${r.p95_us} µs | ${r.max_us} µs | ${limit ? `${limit} µs` : '-'} |`);
}
md.push('');
md.push('## Frame-rate independence (the one behavioural before/after)');
md.push('');
md.push(`Metric: ${results.frameRateIndependence.metric}`);
md.push('');
md.push('| implementation | divergence 60 Hz vs 120 Hz |');
md.push('|---|---|');
md.push(`| naive single-step integration (before) | ${results.frameRateIndependence.naive_single_step_px} px |`);
md.push(`| fixed sub-stepping (now) | ${results.frameRateIndependence.substepped_px} px |`);
md.push('');
md.push(results.frameRateIndependence.exact_match
  ? 'The sub-stepped solver is **exact** at both rates (divergence below 0.001 px), because the integration step is fixed rather than tied to the frame.'
  : `That is a **${results.frameRateIndependence.improvement_x}×** reduction in refresh-rate dependent motion error.`);
md.push('');
md.push(`Floor violations: ${failures.length ? failures.map(([k]) => k).join(', ') : 'none'}`);
writeFileSync(join(root, 'reports', 'UI_BENCHMARKS.md'), `${md.join('\n')}\n`);

console.log(JSON.stringify({ results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.p95_us ?? v])), failures: failures.map(([k]) => k) }, null, 2));
process.exitCode = failures.length ? 1 : 0;
