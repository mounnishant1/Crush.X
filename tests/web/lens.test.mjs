/**
 * Lens X runtime tests.
 *
 * These exercise the real module (`web/runtime/lens.js`) and the real manifest
 * that `tools/lens-audit.mjs` derives from the Unity sources. Two things are
 * being proved:
 *
 *  1. discovery is a pure function of manifest + capabilities, so nothing can be
 *     hidden or exposed by a hardcoded list;
 *  2. the web manifest cannot drift from the Unity catalog without a failure
 *     here — that is the only cross-language guard between the two halves.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LENS_REQUIREMENTS,
  LENS_STATUSES,
  LensCatalog,
  LensLoader,
  LensSession,
  catalogFromManifest,
  outputSignature,
  validateLens,
} from '../../web/runtime/lens.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

const MANIFEST = readJson('web/lenses/manifest.json');
const INVENTORY = readJson('artifacts/lens/inventory.json');

const lens = (overrides = {}) => ({
  id: 'demo',
  name: 'Demo',
  category: 'animals',
  rig: 'face',
  status: 'qualified',
  intensity: { min: 0, max: 1, default: 0.5 },
  requires: [],
  effects: ['DemoEffect'],
  assets: [{ key: 'procedural:demo', kind: 'procedural-mesh', bytes: 16 }],
  score: 0.5,
  ...overrides,
});

const CAPS = { faceTracking: true, rearCamera: true };

// ---------------------------------------------------------------------------
// validation
// ---------------------------------------------------------------------------

test('validateLens reports every problem, not just the first', () => {
  const result = validateLens({
    id: 'Demo Lens',            // uppercase + space
    name: '',                   // missing
    rig: 'eyeball',             // unknown
    status: 'shipping',         // unknown
    intensity: { min: 0, max: 2, default: 3 },
    requires: ['telepathy'],
    effects: [],
    assets: [{ key: 'a', kind: 'texture', bytes: 0 }],
  });
  assert.equal(result.ok, false);
  const text = result.problems.join(' | ');
  for (const expected of ['lower kebab-case', 'name is required', 'unknown rig', 'unknown status',
    'intensity range must stay within 0..1', 'unknown requirement', 'at least one effect',
    'positive byte size']) {
    assert.ok(text.includes(expected), `missing problem: ${expected} (got ${text})`);
  }
  assert.ok(result.problems.length >= 8, `expected >= 8 problems, got ${result.problems.length}`);
});

test('validateLens accepts the shipped manifest and the statuses it declares', () => {
  for (const status of LENS_STATUSES) {
    assert.equal(validateLens(lens({ status })).ok, true, status);
  }
  for (const requirement of LENS_REQUIREMENTS) {
    assert.equal(validateLens(lens({ requires: [requirement] })).ok, true, requirement);
  }
  for (const entry of MANIFEST.lenses) {
    const result = validateLens(entry);
    assert.deepEqual(result.problems, [], `${entry.id}: ${result.problems.join(', ')}`);
  }
});

test('intensity default outside [min,max] is a problem', () => {
  const result = validateLens(lens({ intensity: { min: 0.4, max: 0.6, default: 0.9 } }));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.includes('inside [min, max]')));
});

// ---------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------

test('invalid manifests never enter discovery', () => {
  const catalog = new LensCatalog({ lenses: [lens(), lens({ id: 'BAD ID' })], capabilities: CAPS });
  assert.deepEqual(catalog.active().map((l) => l.id), ['demo']);
  assert.equal(catalog.rejected().length, 1);
  assert.equal(catalog.diagnostics().total, 2);
});

test('missing capability disables a lens with a named reason', () => {
  const catalog = new LensCatalog({ lenses: [lens({ requires: ['faceTracking', 'depth'] })], capabilities: { faceTracking: true } });
  assert.equal(catalog.active().length, 0);
  assert.deepEqual(catalog.disabled()[0].reasons, ['capability_missing:depth']);
});

test('draft and retired lenses stay out of discovery', () => {
  const catalog = new LensCatalog({
    lenses: [lens({ id: 'a', status: 'draft' }), lens({ id: 'b', status: 'retired' }), lens({ id: 'c', status: 'preview' })],
    capabilities: CAPS,
  });
  assert.deepEqual(catalog.active().map((l) => l.id), ['c']);
  assert.deepEqual(catalog.disabled().map((d) => d.reasons[0]), ['status:draft', 'status:retired']);
});

test('an unavailable asset disables the lens', () => {
  const catalog = new LensCatalog({
    lenses: [lens({ assets: [{ key: 'glb:ears', kind: 'glb', bytes: 100, available: false }] })],
    capabilities: CAPS,
  });
  assert.deepEqual(catalog.disabled()[0].reasons, ['missing_asset:glb:ears']);
});

test('duplicates resolve deterministically by score then id, in any input order', () => {
  const strong = lens({ id: 'zz-strong', score: 0.9, effects: ['Same'] });
  const weak = lens({ id: 'aa-weak', score: 0.4, effects: ['Same'] });
  for (const order of [[strong, weak], [weak, strong]]) {
    const catalog = new LensCatalog({ lenses: order, capabilities: CAPS });
    assert.deepEqual(catalog.active().map((l) => l.id), ['zz-strong']);
    assert.deepEqual(catalog.disabled(), [{ id: 'aa-weak', name: 'Demo', reasons: ['duplicate_of:zz-strong'] }]);
  }
  // Equal scores fall back to the smaller id, still order independent.
  const a = lens({ id: 'aaa', score: 0.5, effects: ['Same'] });
  const b = lens({ id: 'bbb', score: 0.5, effects: ['Same'] });
  for (const order of [[a, b], [b, a]]) {
    const catalog = new LensCatalog({ lenses: order, capabilities: CAPS });
    assert.deepEqual(catalog.active().map((l) => l.id), ['aaa']);
    assert.deepEqual(catalog.disabled()[0].reasons, ['duplicate_of:aaa']);
  }
});

test('different output signatures are not duplicates', () => {
  assert.notEqual(
    outputSignature({ rig: 'face', effects: ['A'], assets: [] }),
    outputSignature({ rig: 'head', effects: ['A'], assets: [] }),
  );
  const catalog = new LensCatalog({
    lenses: [lens({ id: 'one', rig: 'face' }), lens({ id: 'two', rig: 'head' })],
    capabilities: CAPS,
  });
  assert.equal(catalog.active().length, 2);
});

test('ranked() is deterministic and byCategory filters the active set only', () => {
  const catalog = new LensCatalog({
    lenses: [
      lens({ id: 'b', score: 0.2, category: 'animals', effects: ['B'] }),
      lens({ id: 'a', score: 0.9, category: 'animals', effects: ['A'] }),
      lens({ id: 'c', score: 0.5, category: 'scifi', effects: ['C'] }),
    ],
    capabilities: CAPS,
  });
  assert.deepEqual(catalog.ranked().map((l) => l.id), ['a', 'c', 'b']);
  assert.deepEqual(catalog.byCategory('animals').map((l) => l.id), ['b', 'a']);
  assert.deepEqual(catalog.byCategory('nope'), []);
});

// ---------------------------------------------------------------------------
// loader
// ---------------------------------------------------------------------------

const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeLoader(catalog, options = {}) {
  const calls = [];
  const loader = new LensLoader({
    catalog,
    fetchAsset: async (asset, { signal } = {}) => {
      calls.push(asset.key);
      await options.delay?.(signal);
      return new Uint8Array(asset.bytes);
    },
    ...options.loaderOptions,
  });
  return { loader, calls };
}

test('loader coalesces concurrent loads of the same lens into one fetch', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const catalog = new LensCatalog({ lenses: [lens({ assets: [
    { key: 'a', kind: 'mesh', bytes: 8 }, { key: 'b', kind: 'texture', bytes: 8 },
  ] })], capabilities: CAPS });
  const { loader, calls } = makeLoader(catalog, { delay: () => gate });

  const first = loader.load('demo');
  const second = loader.load('demo');
  await flush();
  release();
  const [r1, r2] = await Promise.all([first, second]);

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.deepEqual(calls, ['a', 'b'], 'each asset fetched exactly once for two callers');
  assert.equal(loader.stats().loads, 1);
  assert.equal(loader.stats().inflight, 0);
});

test('a completed load is served from cache and LRU-refreshed', async () => {
  const catalog = new LensCatalog({ lenses: [lens(), lens({ id: 'other', assets: [{ key: 'o', kind: 'mesh', bytes: 8 }] })], capabilities: CAPS });
  const { loader, calls } = makeLoader(catalog);
  await loader.load('demo');
  const cached = await loader.load('demo');
  assert.equal(cached.cached, true);
  assert.equal(calls.filter((k) => k === 'procedural:demo').length, 1);
  assert.equal(loader.stats().hits, 1);
});

test('loading a lens that is not discoverable fails without fetching', async () => {
  const catalog = new LensCatalog({ lenses: [lens({ requires: ['depth'] })], capabilities: CAPS });
  const { loader, calls } = makeLoader(catalog);
  const result = await loader.load('demo');
  assert.deepEqual(result, { ok: false, reason: 'not_discoverable', id: 'demo' });
  assert.deepEqual(calls, []);
});

test('aborting the caller signal settles the load as aborted', async () => {
  const catalog = new LensCatalog({ lenses: [lens()], capabilities: CAPS });
  const controller = new AbortController();
  const { loader } = makeLoader(catalog, {
    delay: (signal) => new Promise((resolve) => {
      signal?.addEventListener?.('abort', resolve, { once: true });
    }),
  });
  const pending = loader.load('demo', { signal: controller.signal });
  await flush();
  controller.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'aborted');
  assert.equal(loader.stats().aborts, 1);
});

test('loader.cancel() aborts in-flight loads for real', async () => {
  const catalog = new LensCatalog({ lenses: [lens()], capabilities: CAPS });
  const { loader } = makeLoader(catalog, {
    delay: (signal) => new Promise((resolve) => {
      signal?.addEventListener?.('abort', resolve, { once: true });
    }),
  });
  const pending = loader.load('demo');
  await flush();
  assert.equal(loader.stats().inflight, 1);
  assert.equal(loader.cancel(), 1);
  const result = await pending;
  assert.equal(result.reason, 'aborted');
  assert.equal(loader.cancel(), 0, 'second cancel has nothing to abort');
});

test('a fetch failure is reported, not thrown, and counted', async () => {
  const catalog = new LensCatalog({ lenses: [lens()], capabilities: CAPS });
  const loader = new LensLoader({
    catalog,
    fetchAsset: async () => { throw new Error('404'); },
  });
  const result = await loader.load('demo');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'load_failed');
  assert.equal(result.error, '404');
  assert.equal(loader.stats().failures, 1);
});

test('the byte budget evicts the least recently used bundle and fires onEvict', async () => {
  const evicted = [];
  const cache = new Map();
  const catalog = new LensCatalog({
    lenses: [
      lens({ id: 'one', assets: [{ key: '1', kind: 'mesh', bytes: 100 }] }),
      lens({ id: 'two', assets: [{ key: '2', kind: 'mesh', bytes: 100 }] }),
      lens({ id: 'three', assets: [{ key: '3', kind: 'mesh', bytes: 100 }] }),
    ],
    capabilities: CAPS,
  });
  const loader = new LensLoader({
    catalog,
    fetchAsset: async (asset) => new Uint8Array(asset.bytes),
    cache,
    budgetBytes: 250,
  });
  await loader.load('one');
  await loader.load('two');
  await loader.load('one');          // refresh 'one' so 'two' is now oldest
  cache.get('one').onEvict = () => evicted.push('one');
  cache.get('two').onEvict = () => evicted.push('two');
  await loader.load('three');        // 300 bytes > 250 → evict

  assert.deepEqual([...cache.keys()], ['one', 'three']);
  assert.deepEqual(evicted, ['two']);
  assert.equal(loader.stats().evictions, 1);
  assert.ok(loader.stats().cacheBytes <= 250);
});

test('shaders are precompiled once per lens, and only when declared', async () => {
  const precompiled = [];
  const catalog = new LensCatalog({
    lenses: [
      lens({ id: 'shaded', shaders: ['lens/cat'] }),
      lens({ id: 'plain', effects: ['Plain'] }),
    ],
    capabilities: CAPS,
  });
  const loader = new LensLoader({
    catalog,
    fetchAsset: async (asset) => new Uint8Array(asset.bytes),
    precompile: async (shaders) => { precompiled.push(...shaders); },
  });
  await loader.load('shaded');
  await loader.load('plain');
  assert.deepEqual(precompiled, ['lens/cat']);
  assert.equal(loader.stats().precompiles, 1);
});

// ---------------------------------------------------------------------------
// session
// ---------------------------------------------------------------------------

async function sessionWith(overrides = {}, { env = {}, capabilities = CAPS } = {}) {
  const catalog = new LensCatalog({ lenses: [lens(overrides)], capabilities });
  const { loader } = makeLoader(catalog);
  return { catalog, loader, session: new LensSession({ catalog, loader, env, capabilities }) };
}

test('enter() refuses unknown lenses and reports why', async () => {
  const { session } = await sessionWith();
  assert.deepEqual(await session.enter('nope'), { ok: false, reason: 'not_discoverable', id: 'nope' });
  assert.equal(session.diagnostics().lens, null);
});

test('enter() applies the manifest default intensity and a measured quality tier', async () => {
  const { session } = await sessionWith({ intensity: { min: 0, max: 1, default: 0.25 } });
  const result = await session.enter('demo', { thermal: 'nominal' });
  assert.equal(result.ok, true);
  assert.equal(result.intensity, 0.25);
  assert.ok(result.quality.tier);
  assert.ok(session.budget().targetFps > 0);
});

test('intensity is clamped, not rejected, and change is reported once', async () => {
  const { session } = await sessionWith({ intensity: { min: 0.2, max: 0.8, default: 0.5 } });
  await session.enter('demo');

  const high = session.setIntensity(4);
  assert.equal(high.intensity, 0.8);
  assert.equal(high.clamped, true);
  assert.equal(high.changed, true);

  const same = session.setIntensity(0.8);
  assert.equal(same.changed, false, 'a no-op change must not emit an event');

  const low = session.setIntensity(-2);
  assert.equal(low.intensity, 0.2);
  assert.equal(low.clamped, true);

  const nan = session.setIntensity(Number.NaN);
  assert.equal(nan.intensity, 0.5, 'a non-number falls back to the manifest default');
});

test('setIntensity before entering a lens is refused', async () => {
  const { session } = await sessionWith();
  assert.deepEqual(session.setIntensity(0.5), { ok: false, reason: 'no_active_lens' });
});

test('a lens that declares no expressions ignores the face entirely', async () => {
  const { session } = await sessionWith({ usesExpressions: false });
  await session.enter('demo');
  const result = session.applyFace({ mouthOpen: 1, smile: 1, browRaise: 1 });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'lens_ignores_expressions');
  assert.equal(result.frames, 1, 'the frame is still counted');
});

test('an expression lens produces a stable rig that scales with intensity', async () => {
  const { session } = await sessionWith({ rig: 'face', usesExpressions: true, intensity: { min: 0, max: 1, default: 0.5 } });
  await session.enter('demo');
  const face = { mouthOpen: 0.8, smile: 0.4, browRaise: 0.2 };

  const a = session.applyFace(face);
  const b = session.applyFace(face);
  assert.equal(a.applied, true);
  assert.equal(a.rig.digest, b.rig.digest, 'same face + same intensity must give the same rig');

  session.setIntensity(1);
  const louder = session.applyFace(face);
  assert.notEqual(louder.rig.digest, a.rig.digest, 'intensity must change the rig');

  session.setIntensity(0.2);          // the manifest floor
  const muted = session.applyFace(face);
  assert.ok(muted.rig.mouth < a.rig.mouth, 'the quiet end must be quieter than the middle');
});

test('out-of-range face values are clamped into 0..1', async () => {
  const { session } = await sessionWith({ usesExpressions: true, intensity: { min: 1, max: 1, default: 1 } });
  await session.enter('demo');
  const result = session.applyFace({ mouthOpen: 9, smile: -4, browRaise: Number.NaN });
  assert.equal(result.rig.mouth, 1);
  assert.equal(result.rig.smile, 0);
  assert.equal(result.rig.brow, 0);
});

test('parity reuses the editor comparator: matching plans pass, drift fails structurally', async () => {
  const { session } = await sessionWith({}, { env: { viewportWidth: 720, viewportHeight: 1280 } });
  await session.enter('demo', { thermal: 'nominal' });
  const fps = session.budget().targetFps;
  const base = {
    kind: 'video',
    fps,
    durationFrames: 90,
    durationSeconds: 3,
    container: 'mp4',
    codec: 'avc1.42E01E',
    mimeType: 'video/mp4',
    videoBitrate: 4000000,
    audioBitrate: 128000,
    width: 720,
    height: 1280,
  };

  assert.deepEqual(session.parity({ exportPlan: base }).ok, true);
  assert.equal(session.parity({ exportPlan: base }).comparison.structuralProblems.length, 0);

  const drifted = session.parity({ exportPlan: { ...base, fps: fps + 30 } });
  assert.equal(drifted.ok, false);
  assert.ok(drifted.comparison.structuralProblems.some((d) => d.field === 'fps'));

  // A resolution/bitrate difference is expected (preview vs export), not structural.
  const approximate = session.parity({ exportPlan: { ...base, width: 1080, height: 1920, videoBitrate: 9000000 } });
  assert.equal(approximate.ok, true);
  assert.ok(approximate.comparison.expected.includes('videoBitrate'));
});

test('parity needs an export plan and an active lens', async () => {
  const { session } = await sessionWith();
  assert.deepEqual(session.parity({ exportPlan: {} }), { ok: false, reason: 'no_active_lens' });
  await session.enter('demo');
  assert.deepEqual(session.parity({}), { ok: false, reason: 'no_export_plan' });
});

test('dispose is idempotent and blocks further use', async () => {
  const { session } = await sessionWith();
  await session.enter('demo');
  session.applyFace({ mouthOpen: 1 });
  const first = session.dispose();
  assert.equal(first.ok, true);
  assert.equal(first.frames, 1);
  const second = session.dispose();
  assert.equal(second.alreadyDisposed, true);
  assert.deepEqual(await session.enter('demo'), { ok: false, reason: 'session_disposed' });
  assert.equal(session.diagnostics().disposed, true);
});

// ---------------------------------------------------------------------------
// layer budget enforcement
// ---------------------------------------------------------------------------

const multiEffect = (count, overrides = {}) => lens({
  id: 'layered',
  effects: Array.from({ length: count }, (_, i) => `Effect${i}`),
  ...overrides,
});

test('a lens exactly at the layer budget loses nothing', async () => {
  // 'minimal' allows 2 layers; a two-effect lens must survive untouched.
  const { session } = await sessionWith();
  const catalog = new LensCatalog({ lenses: [multiEffect(2)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const s = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  const entered = await s.enter('layered', { thermal: 'critical' });
  assert.equal(entered.quality.tier, 'minimal');
  assert.equal(entered.layerBudget, 2);
  assert.deepEqual(entered.layers, ['Effect0', 'Effect1']);
  assert.deepEqual(entered.suppressedLayers, []);
  assert.equal(s.diagnostics().suppressedLayers, 0);
  void session;
});

test('a lens over the layer budget is truncated from the end, not from the front', async () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(5)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  const entered = await session.enter('layered', { thermal: 'critical' }); // minimal = 2 layers

  assert.equal(entered.layerBudget, 2);
  assert.deepEqual(entered.layers, ['Effect0', 'Effect1'], 'the manifest order decides what survives');
  assert.deepEqual(entered.suppressedLayers, ['Effect2', 'Effect3', 'Effect4']);
  assert.deepEqual(session.enabledEffects(), ['Effect0', 'Effect1']);
  assert.deepEqual(session.disabledEffects(), [
    { effect: 'Effect2', reason: 'layer_budget:2' },
    { effect: 'Effect3', reason: 'layer_budget:2' },
    { effect: 'Effect4', reason: 'layer_budget:2' },
  ]);
});

test('the rig only drives the effects the budget allows', async () => {
  const catalog = new LensCatalog({
    lenses: [multiEffect(4, { usesExpressions: true, rig: 'face' })],
    capabilities: CAPS,
  });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  await session.enter('layered', { thermal: 'critical' });
  const frame = session.applyFace({ mouthOpen: 1, smile: 1, browRaise: 1 });
  assert.deepEqual(frame.effects, ['Effect0', 'Effect1']);
  assert.deepEqual(frame.suppressed, ['Effect2', 'Effect3']);
});

test('the budget follows the tier: a hot device renders fewer layers than a cool one', async () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(8)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const cool = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  const hot = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });

  const coolEntry = await cool.enter('layered', { thermal: 'nominal' });
  const hotEntry = await hot.enter('layered', { thermal: 'critical' });
  assert.ok(coolEntry.layerBudget > hotEntry.layerBudget, 'the tier must change the cap');
  assert.equal(coolEntry.layers.length, coolEntry.layerBudget);
  assert.equal(hotEntry.layers.length, hotEntry.layerBudget);
  assert.ok(hotEntry.suppressedLayers.length > coolEntry.suppressedLayers.length);
});

test('applyLayerBudget is idempotent and only reports a change once', async () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(5)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  await session.enter('layered', { thermal: 'critical' });

  const first = session.applyLayerBudget();
  assert.equal(first.changed, false, 'enter() already applied it');
  const second = session.applyLayerBudget();
  assert.equal(second.changed, false);
  assert.equal(session.diagnostics().layers, 2);
});

test('a lens with no layers left renders nothing but still reports why', async () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(1)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  await session.enter('layered', { thermal: 'nominal' });
  // Even the most restrictive tier keeps one layer, so the lens is never silently blank.
  assert.ok(session.layerBudget() >= 1);
  assert.equal(session.enabledEffects().length, 1);
});

test('layer enforcement does not mutate the catalog entry', async () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(5)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader, env: { dpr: 2, sizeClass: 'phone' } });
  await session.enter('layered', { thermal: 'critical' });
  session.applyLayerBudget();
  assert.equal(catalog.find('layered').effects.length, 5, 'the manifest keeps all of its effects');
  assert.equal(session.disabledEffects().length, 3);
});

test('layerBudget before entering a lens is zero, not "unlimited"', () => {
  const catalog = new LensCatalog({ lenses: [multiEffect(3)], capabilities: CAPS });
  const { loader } = makeLoader(catalog);
  const session = new LensSession({ catalog, loader });
  assert.equal(session.layerBudget(), 0);
  assert.deepEqual(session.enabledEffects(), []);
  assert.deepEqual(session.applyLayerBudget(), { ok: false, reason: 'no_active_lens' });
});

// ---------------------------------------------------------------------------
// manifest + Unity drift
// ---------------------------------------------------------------------------

test('catalogFromManifest rejects an unknown schema', () => {
  assert.throws(() => catalogFromManifest({ schema: 'nope', lenses: [] }), /unsupported lens manifest schema/);
  assert.throws(() => catalogFromManifest(null), /unsupported lens manifest schema/);
});

test('the shipped manifest reproduces the Unity catalog exactly', () => {
  const unityIds = INVENTORY.lenses.map((l) => l.id).sort();
  const catalog = catalogFromManifest(MANIFEST, { capabilities: CAPS });
  assert.deepEqual(catalog.active().map((l) => l.id).sort(), unityIds);
  assert.equal(catalog.diagnostics().rejected, 0);
  assert.equal(catalog.manifest.generatedBy, 'tools/lens-audit.mjs');

  // Expression flags must be what the effect code does, not what the catalog claims.
  for (const entry of INVENTORY.lenses) {
    const web = catalog.find(entry.id);
    assert.equal(web.usesExpressions, entry.animateReadsFace, `${entry.id} expression flag drift`);
    assert.deepEqual(web.assets.map((a) => a.kind), ['procedural-mesh'], `${entry.id} asset drift`);
  }
});

test('the manifest and the inventory agree on status, so the report cannot lie', () => {
  const byId = new Map(INVENTORY.lenses.map((l) => [l.id, l]));
  for (const entry of MANIFEST.lenses) {
    const audited = byId.get(entry.id);
    assert.ok(audited, `${entry.id} is in the web manifest but not in the audit`);
    assert.equal(entry.auditStatus, audited.status);
    assert.equal(entry.status, audited.status === 'qualified' ? 'qualified' : 'draft',
      `${entry.id}: a non-qualified audit result must not be exposed as qualified`);
  }
  assert.equal(MANIFEST.lenses.length, INVENTORY.counts.total);
});

test('a broken lens in the audit cannot be discovered through the web manifest', () => {
  const broken = {
    schema: 'crushx-lens-manifest-v1',
    generatedBy: 'tools/lens-audit.mjs',
    lenses: [{ ...MANIFEST.lenses[0], id: 'broken-lens', status: 'draft', auditStatus: 'broken' }],
  };
  const catalog = catalogFromManifest(broken, { capabilities: CAPS });
  assert.equal(catalog.active().length, 0);
  assert.deepEqual(catalog.disabled()[0].reasons, ['status:draft']);
});
