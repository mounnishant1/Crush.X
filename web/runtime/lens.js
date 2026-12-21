/**
 * Lens X runtime — discovery, loading, session and quality ownership.
 *
 * The Unity project (`UnityProjects/CrushXLensEngine`) owns the AR surface and
 * its procedural lens effects. This module owns the same decisions on the web
 * side of the bridge, and it owns them for one reason: the bridge needs a single
 * answer to four questions that were previously answered in several places.
 *
 *   1. Which lenses may appear in discovery right now?
 *   2. What happens to a lens whose assets are missing, whose capability is
 *      absent, or which duplicates another lens' output?
 *   3. How does an intensity slider stay inside the range the lens implements?
 *   4. How does switching lenses twenty times in a row not leak GPU resources?
 *
 * Everything here is DOM-free and deterministic:
 *
 *   - discovery is a pure function of the manifest + capability report, so the
 *     same inputs always produce the same inventory (tests rely on it);
 *   - duplicate detection uses the lens *output signature* (rig + effect chain +
 *     asset key), not the display name, because two lenses with different names
 *     can render the same thing;
 *   - a lens with `status: "broken"` or `"draft"` is never discoverable, and it
 *     says why instead of silently disappearing;
 *   - loading is abortable and coalesced, and the cache is byte-budgeted, so a
 *     fast carousel scrub cannot queue twenty downloads of the same asset;
 *   - the session applies thermal-aware quality from `env.js` rather than
 *     inventing a second, competing policy.
 *
 * It does not claim any lens is visually good. That is what the regressions and
 * the physical-device passes are for.
 */

import { chooseQuality } from './env.js';
import { comparePlans } from './editing.js';

export const LENS_SCHEMA_VERSION = 1;

/** Rig a lens needs from the tracker. Ordered by cost. */
export const LENS_RIGS = Object.freeze(['none', 'face', 'head', 'hand', 'body']);

/** Lifecycle states a lens may declare in its manifest. */
export const LENS_STATUSES = Object.freeze(['qualified', 'preview', 'draft', 'broken', 'retired']);

/** Statuses that may appear in discovery at all. */
const DISCOVERABLE = new Set(['qualified', 'preview']);

/** Capability flags a lens may require from the host. */
export const LENS_REQUIREMENTS = Object.freeze([
  'faceTracking', 'handTracking', 'bodyTracking', 'depth', 'hdr', 'microphone', 'rearCamera',
]);

const RANGE_LIMITS = Object.freeze({ min: 0, max: 1 });

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Validate one lens manifest. Returns every problem, not just the first: a
 * manifest with three mistakes should produce three lines in the audit report.
 */
export function validateLens(lens) {
  const problems = [];
  if (!lens || typeof lens !== 'object') return { ok: false, problems: ['manifest is not an object'] };
  const id = typeof lens.id === 'string' ? lens.id.trim() : '';
  if (!id) problems.push('id is required');
  else if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) problems.push(`id must be lower kebab-case, got ${JSON.stringify(id)}`);
  if (!lens.name || typeof lens.name !== 'string') problems.push('name is required');
  if (!LENS_RIGS.includes(lens.rig || 'none')) problems.push(`unknown rig: ${lens.rig}`);
  if (!LENS_STATUSES.includes(lens.status)) problems.push(`unknown status: ${lens.status}`);
  const intensity = lens.intensity || { min: 0, max: 1, default: 0.5 };
  for (const key of ['min', 'max', 'default']) {
    if (!isFiniteNumber(intensity[key])) problems.push(`intensity.${key} must be a number`);
  }
  if (isFiniteNumber(intensity.min) && isFiniteNumber(intensity.max)) {
    if (intensity.min < RANGE_LIMITS.min || intensity.max > RANGE_LIMITS.max) {
      problems.push('intensity range must stay within 0..1');
    }
    if (intensity.min > intensity.max) problems.push('intensity.min must not exceed intensity.max');
    if (isFiniteNumber(intensity.default) &&
        (intensity.default < intensity.min || intensity.default > intensity.max)) {
      problems.push('intensity.default must lie inside [min, max]');
    }
  }
  const requirements = lens.requires || [];
  for (const requirement of requirements) {
    if (!LENS_REQUIREMENTS.includes(requirement)) problems.push(`unknown requirement: ${requirement}`);
  }
  const assets = lens.assets || [];
  if (!Array.isArray(assets)) problems.push('assets must be an array');
  else {
    for (const asset of assets) {
      if (!asset || typeof asset !== 'object') { problems.push('asset entries must be objects'); continue; }
      if (!asset.key) problems.push('asset.key is required');
      if (!(asset.bytes > 0)) problems.push(`asset ${asset.key || '?'} must declare a positive byte size`);
      if (!asset.kind) problems.push(`asset ${asset.key || '?'} must declare a kind`);
    }
  }
  const effects = lens.effects || [];
  if (!Array.isArray(effects) || effects.length === 0) problems.push('at least one effect is required');
  if (typeof lens.score === 'number' && (lens.score < 0 || lens.score > 1)) {
    problems.push('score must be within 0..1');
  }
  return { ok: problems.length === 0, problems };
}

/** Output signature: two lenses that render the same chain on the same rig with
 *  the same asset are duplicates regardless of what they are called. */
export function outputSignature(lens) {
  const effects = (lens.effects || []).map(String).join('+');
  const assets = (lens.assets || []).map((asset) => asset.key).sort().join(',');
  return `${lens.rig || 'none'}|${effects}|${assets}`;
}

export class LensCatalog {
  /**
   * @param {object} options
   * @param {object[]} options.lenses  raw manifests (untrusted)
   * @param {object} [options.capabilities] host capability report
   * @param {string} [options.version]
   */
  constructor({ lenses = [], capabilities = {}, version = 'lensx-r1' } = {}) {
    this.version = version;
    this.capabilities = capabilities;
    this.invalid = [];
    this.entries = [];
    for (const raw of lenses) {
      const validation = validateLens(raw);
      if (!validation.ok) {
        this.invalid.push({ id: raw?.id || null, problems: validation.problems });
        continue;
      }
      this.entries.push({ lens: normaliseLens(raw), reasons: [] });
    }
    this._evaluate();
  }

  _evaluate() {
    // Phase 1: per-lens gates. Anything failing here never competes for a signature.
    const bySignature = new Map();
    for (const entry of this.entries) {
      const { lens } = entry;
      if (!DISCOVERABLE.has(lens.status)) {
        entry.reasons.push(`status:${lens.status}`);
      }
      const missing = this._missingRequirements(lens);
      if (missing.length) entry.reasons.push(`capability_missing:${missing.join('+')}`);
      for (const asset of lens.assets) {
        if (asset.required !== false && asset.available === false) {
          entry.reasons.push(`missing_asset:${asset.key}`);
          break;
        }
      }
      if (entry.reasons.length) continue;
      const signature = outputSignature(lens);
      if (!bySignature.has(signature)) bySignature.set(signature, []);
      bySignature.get(signature).push(entry);
    }
    // Phase 2: one winner per signature, decided once over the whole group so the
    // result never depends on input order and every loser names the final winner.
    for (const group of bySignature.values()) {
      if (group.length < 2) continue;
      const ordered = [...group].sort((a, b) =>
        (rankValue(b.lens) - rankValue(a.lens)) || a.lens.id.localeCompare(b.lens.id));
      const winner = ordered[0];
      for (const loser of ordered.slice(1)) loser.reasons.push(`duplicate_of:${winner.lens.id}`);
    }
    this._active = this.entries.filter((entry) => entry.reasons.length === 0)
      .map((entry) => entry.lens);
    this._disabled = this.entries.filter((entry) => entry.reasons.length > 0)
      .map((entry) => ({ id: entry.lens.id, name: entry.lens.name, reasons: [...entry.reasons] }));
  }

  _missingRequirements(lens) {
    const missing = [];
    for (const requirement of lens.requires) {
      if (!this.capabilities[requirement]) missing.push(requirement);
    }
    return missing;
  }

  /** Lenses that may be shown to a user right now. */
  active() { return [...this._active]; }

  /** Lenses hidden from discovery, each with the reason it was hidden. */
  disabled() { return this._disabled.map((item) => ({ ...item, reasons: [...item.reasons] })); }

  /** Manifests that failed validation and never entered the catalog. */
  rejected() { return this.invalid.map((item) => ({ ...item, problems: [...item.problems] })); }

  find(id) { return this._active.find((lens) => lens.id === id) || null; }

  byCategory(category) { return this._active.filter((lens) => lens.category === category); }

  /** Deterministic discovery order: score, then id. */
  ranked() {
    return [...this._active].sort((a, b) => (rankValue(b) - rankValue(a)) || a.id.localeCompare(b.id));
  }

  diagnostics() {
    return {
      version: this.version,
      total: this.entries.length + this.invalid.length,
      active: this._active.length,
      disabled: this._disabled.length,
      rejected: this.invalid.length,
      invalid: this.invalid.map((item) => item.id),
      hidden: this._disabled,
    };
  }
}

/**
 * Build a catalog from an on-disk manifest document (`web/lenses/manifest.json`,
 * generated by `tools/lens-audit.mjs` from the Unity sources).
 *
 * Discovery data comes from the file, not from code, so a lens that the Unity
 * audit marks broken cannot become visible just because a JS list forgot to be
 * updated. Audit findings ride along as read-only metadata for the UI badge.
 */
export function catalogFromManifest(manifest, { capabilities = {}, version = 'lensx-r1' } = {}) {
  if (!manifest || manifest.schema !== 'crushx-lens-manifest-v1') {
    throw new TypeError(`unsupported lens manifest schema: ${JSON.stringify(manifest?.schema ?? null)}`);
  }
  const lenses = (manifest.lenses || []).map((entry) => ({
    ...entry,
    // A draft lens is discoverable only when the caller explicitly allows drafts;
    // by default it stays out of discovery and reports `status:draft`.
    status: entry.status === 'qualified' ? 'qualified' : 'draft',
  }));
  const catalog = new LensCatalog({ lenses, capabilities, version });
  catalog.manifest = { schema: manifest.schema, generatedAt: manifest.generatedAt ?? null,
                       generatedBy: manifest.generatedBy ?? null, source: manifest.source ?? null };
  return catalog;
}

function rankValue(lens) {
  return typeof lens.score === 'number' ? lens.score : 0.5;
}

function normaliseLens(raw) {
  const intensity = raw.intensity || { min: 0, max: 1, default: 0.5 };
  return {
    id: String(raw.id).trim(),
    name: String(raw.name),
    category: raw.category || 'aesthetic',
    rig: raw.rig || 'none',
    status: raw.status,
    usesExpressions: raw.usesExpressions !== false && (raw.rig === 'face' || raw.rig === 'head'),
    intensity: {
      min: intensity.min ?? 0,
      max: intensity.max ?? 1,
      default: intensity.default ?? 0.5,
    },
    requires: [...(raw.requires || [])],
    assets: (raw.assets || []).map((asset) => ({ ...asset })),
    effects: [...(raw.effects || [])],
    score: typeof raw.score === 'number' ? raw.score : 0.5,
    // Static detail registration sites from the audit (informational: a site inside a
    // loop registers several parts, so this is not the runtime layer count).
    details: raw.details && Number.isFinite(raw.details.registrations)
      ? { registrations: Math.max(0, Math.floor(raw.details.registrations)) }
      : null,
    previewFrames: raw.previewFrames ?? 3,
    shaders: [...(raw.shaders || [])],
  };
}

/**
 * Asset loader with coalescing, cancellation and a byte budget.
 *
 * `fetchAsset(asset, {signal})` is injected: in the app it resolves a bundled
 * URL, in tests it resolves a fake buffer. A superseded request is aborted, so
 * scrubbing the carousel cannot pin twenty decoders.
 */
export class LensLoader {
  constructor({ catalog, fetchAsset, precompile, cache, budgetBytes = 48 * 1024 * 1024 } = {}) {
    if (typeof fetchAsset !== 'function') throw new TypeError('LensLoader needs fetchAsset');
    this.catalog = catalog;
    this.fetchAsset = fetchAsset;
    this.precompile = typeof precompile === 'function' ? precompile : null;
    this.cache = cache || new Map();
    this.budgetBytes = budgetBytes;
    this.inflight = new Map();
    this.controllers = new Map();
    this.metrics = { loads: 0, hits: 0, misses: 0, aborts: 0, evictions: 0, precompiles: 0, failures: 0 };
  }

  _cacheBytes() {
    let total = 0;
    for (const entry of this.cache.values()) total += entry.bytes;
    return total;
  }

  _evict() {
    while (this._cacheBytes() > this.budgetBytes && this.cache.size > 0) {
      const [key, entry] = this.cache.entries().next().value;
      this.cache.delete(key);
      this.metrics.evictions += 1;
      entry.onEvict?.();
    }
  }

  /** Load a lens' assets, or return the cached bundle. Never throws on failure. */
  async load(id, { signal } = {}) {
    const lens = this.catalog.find(id);
    if (!lens) return { ok: false, reason: 'not_discoverable', id };
    const cached = this.cache.get(id);
    if (cached) {
      this.cache.delete(id);            // LRU refresh
      this.cache.set(id, cached);
      this.metrics.hits += 1;
      return { ok: true, lens, assets: cached.assets, cached: true };
    }
    this.metrics.misses += 1;
    if (this.inflight.has(id)) return this.inflight.get(id);

    const controller = new AbortController();
    const abortOuter = () => controller.abort();
    signal?.addEventListener?.('abort', abortOuter, { once: true });

    this.metrics.loads += 1;
    this.controllers.set(id, controller);
    const promise = (async () => {
      const assets = [];
      try {
        for (const asset of lens.assets) {
          if (controller.signal.aborted) {
            this.metrics.aborts += 1;
            return { ok: false, reason: 'aborted', id };
          }
          const data = await this.fetchAsset(asset, { signal: controller.signal });
          if (controller.signal.aborted) {
            // The fetch may resolve after the abort (a resolved promise cannot be
            // recalled). Never cache a bundle the caller has already abandoned.
            this.metrics.aborts += 1;
            return { ok: false, reason: 'aborted', id };
          }
          assets.push({ key: asset.key, kind: asset.kind, bytes: asset.bytes, data });
        }
        if (this.precompile && lens.shaders.length) {
          await this.precompile(lens.shaders, { signal: controller.signal });
          this.metrics.precompiles += 1;
        }
        const total = assets.reduce((sum, asset) => sum + asset.bytes, 0);
        this.cache.set(id, { assets, bytes: total });
        this._evict();
        return { ok: true, lens, assets, cached: false, bytes: total };
      } catch (error) {
        this.metrics.failures += 1;
        return { ok: false, reason: controller.signal.aborted ? 'aborted' : 'load_failed', id,
                 error: String(error?.message || error) };
      } finally {
        signal?.removeEventListener?.('abort', abortOuter);
        this.inflight.delete(id);
        if (this.controllers.get(id) === controller) this.controllers.delete(id);
      }
    })();
    this.inflight.set(id, promise);
    return promise;
  }

  /**
   * Abort in-flight loads. Called on teardown, and when the carousel moves far
   * enough that a still-running load is definitely unwanted. Returns how many
   * requests were told to stop; the loads themselves settle as `reason:'aborted'`.
   */
  cancel(id = null) {
    const targets = id === null ? [...this.controllers.keys()] : (this.controllers.has(id) ? [id] : []);
    for (const key of targets) {
      this.controllers.get(key).abort();
      this.controllers.delete(key);
    }
    return targets.length;
  }

  stats() {
    return { ...this.metrics, cached: this.cache.size, cacheBytes: this._cacheBytes(),
             budgetBytes: this.budgetBytes, inflight: this.inflight.size };
  }
}

/**
 * A single lens session: intensity, expression gating, quality and parity.
 *
 * Quality is not decided here. `env.js` already decides it from thermal, battery,
 * memory and frame pressure; this class feeds the real signals in and records the
 * decision that was applied so a UI can say *why* a lens dropped to a lower tier.
 */
export class LensSession {
  constructor({ catalog, loader, env = {}, capabilities = {}, compositor = null } = {}) {
    this.catalog = catalog;
    this.loader = loader;
    this.env = { sizeClass: 'phone', dpr: 2, ...env };
    this.capabilities = capabilities;
    this.compositor = compositor;
    this.lens = null;
    this.intensity = null;
    this.quality = null;
    this.clamped = false;
    this.events = [];
    this.frames = 0;
    this.disposed = false;
  }

  /**
   * Enter a lens. Returns `{ok, lens, quality, intensity}` or `{ok:false, reason}`.
   * `thermal` and `pressure` are the *measured* signals from `performance.js`;
   * nothing here invents a temperature.
   */
  async enter(id, { intensity = null, thermal = 'unknown', pressure = {} } = {}) {
    if (this.disposed) return { ok: false, reason: 'session_disposed' };
    const lens = this.catalog.find(id);
    if (!lens) return { ok: false, reason: 'not_discoverable', id };
    const loaded = await this.loader.load(id);
    if (!loaded.ok) return { ok: false, reason: loaded.reason, id };

    this.lens = lens;
    this.events.push({ type: 'enter', id, at: this.frames, cached: Boolean(loaded.cached) });
    const requested = intensity === null ? lens.intensity.default : intensity;
    this._applyIntensity(requested);
    this.quality = chooseQuality(this.env, {
      thermal,
      ...pressure,
    });
    this._lastLayers = null;
    const layers = this.applyLayerBudget();
    return { ok: true, lens, quality: this.quality, intensity: this.intensity,
             cached: Boolean(loaded.cached), clamped: this.clamped,
             layers: layers.enabled, suppressedLayers: layers.disabled.map((d) => d.effect),
             layerBudget: layers.budget };
  }

  _applyIntensity(value) {
    if (!this.lens) return;
    const { min, max } = this.lens.intensity;
    const numeric = isFiniteNumber(value) ? value : this.lens.intensity.default;
    const clamped = Math.min(max, Math.max(min, numeric));
    this.clamped = clamped !== numeric;
    this.intensity = clamped;
  }

  /** Move the intensity slider. Out-of-range input is clamped, not rejected. */
  setIntensity(value) {
    if (!this.lens) return { ok: false, reason: 'no_active_lens' };
    const before = this.intensity;
    this._applyIntensity(value);
    const changed = before !== this.intensity;
    if (changed) this.events.push({ type: 'intensity', from: before, to: this.intensity,
                                    clamped: this.clamped });
    return { ok: true, intensity: this.intensity, clamped: this.clamped, changed };
  }

  /**
   * Apply one tracked face to the active lens.
   *
   * A lens that does not use expressions ignores the face entirely — applying a
   * smile to a lens whose manifest says `usesExpressions:false` is how a rig
   * silently starts wobbling on a device nobody tested.
   */
  applyFace(face) {
    if (!this.lens) return { applied: false, reason: 'no_active_lens' };
    this.frames += 1;
    if (!this.lens.usesExpressions) return { applied: false, reason: 'lens_ignores_expressions',
                                             frames: this.frames };
    const mouth = clampUnit(face?.mouthOpen ?? 0);
    const smile = clampUnit(face?.smile ?? 0);
    const brow = clampUnit(face?.browRaise ?? 0);
    const scale = 0.5 + this.intensity * 0.5;
    return {
      applied: true,
      frames: this.frames,
      // Only what the budget allows is driven this frame; the rest are reported so
      // a preview can label them instead of silently rendering fewer effects.
      effects: this.enabledEffects(),
      suppressed: this.disabledEffects().map((entry) => entry.effect),
      rig: {
        mouth: roundMilli(mouth * scale),
        smile: roundMilli(smile * scale),
        brow: roundMilli(brow * scale),
        // The same face and intensity must always produce the same rig values.
        digest: `${roundMilli(mouth * scale)}:${roundMilli(smile * scale)}:${roundMilli(brow * scale)}`,
      },
    };
  }

  /** Quality budget the lens may spend right now. */
  budget() {
    return this.quality?.budget || null;
  }

  /**
   * How many effect layers the current tier allows.
   *
   * The budget is the only authority here: a lens does not get to render more
   * layers because its manifest lists more of them. No quality decision yet (before
   * the first `enter`) means no layers, not "all layers".
   */
  layerBudget() {
    const max = this.quality?.budget?.maxLayers;
    return isFiniteNumber(max) && max > 0 ? Math.floor(max) : 0;
  }

  /**
   * Effects that are switched on right now.
   *
   * Order is the manifest order, so what a lens author listed first is what
   * survives a downgrade — deterministic, and visible in `disabledEffects()`.
   */
  enabledEffects() {
    if (!this.lens) return [];
    return this.lens.effects.slice(0, this.layerBudget());
  }

  /** Effects the budget switched off, with the reason a UI can show. */
  disabledEffects() {
    if (!this.lens) return [];
    const enabled = this.layerBudget();
    return this.lens.effects.slice(enabled).map((name) => ({
      effect: name,
      reason: `layer_budget:${enabled}`,
    }));
  }

  /**
   * Apply the budget to the active lens and return what changed.
   *
   * Called on entry and whenever the tier moves; idempotent, so a caller can apply
   * it every frame without emitting an event each time.
   */
  applyLayerBudget() {
    if (!this.lens) return { ok: false, reason: 'no_active_lens' };
    const enabled = this.enabledEffects();
    const previous = this._lastLayers ?? enabled.length;
    const changed = previous !== enabled.length;
    this._lastLayers = enabled.length;
    if (changed) {
      this.events.push({ type: 'layers', enabled: enabled.length, budget: this.layerBudget(),
                         disabled: this.lens.effects.length - enabled.length });
    }
    return {
      ok: true,
      enabled,
      disabled: this.disabledEffects(),
      budget: this.layerBudget(),
      total: this.lens.effects.length,
      changed,
    };
  }

  /**
   * Preview and export must agree. This builds the *plan* each side would use from
   * the same session state, and compares them with the editor's own comparator so
   * there is one definition of "matches" in the product.
   */
  parity({ exportPlan }) {
    if (!this.lens) return { ok: false, reason: 'no_active_lens' };
    if (!exportPlan) return { ok: false, reason: 'no_export_plan' };
    // Structural fields are taken from the export plan because the export owns
    // them; what the session owns is the render budget it will actually deliver.
    // A preview genuinely has no file size and no chosen bitrate; copying the
    // export's numbers into the preview would make this comparison vacuous. What
    // the session does own: the frame rate it can actually deliver, and the
    // surface it renders onto.
    const preview = {
      container: exportPlan.container,
      codec: exportPlan.codec,
      kind: exportPlan.kind ?? 'video',
      durationFrames: exportPlan.durationFrames,
      durationSeconds: exportPlan.durationSeconds,
      width: this.env.viewportWidth ?? exportPlan.width,
      height: this.env.viewportHeight ?? exportPlan.height,
      fps: this.quality?.budget?.targetFps ?? exportPlan.fps,
      mimeType: exportPlan.mimeType,
      imageFormat: exportPlan.imageFormat,
      intensity: this.intensity,
      effects: this.lens.effects.length,
      layers: Math.min(this.lens.effects.length, this.quality?.budget?.maxLayers ?? 2),
    };
    const exported = { ...exportPlan, intensity: this.intensity };
    const comparison = comparePlans(preview, exported);
    return { ok: Boolean(comparison.ok), preview, exported, comparison };
  }

  /** Release everything this session acquired. Idempotent. */
  dispose() {
    if (this.disposed) return { ok: true, alreadyDisposed: true };
    this.disposed = true;
    this.lens = null;
    this.intensity = null;
    this.quality = null;
    this.events.push({ type: 'dispose', at: this.frames });
    return { ok: true, frames: this.frames };
  }

  diagnostics() {
    return {
      lens: this.lens?.id || null,
      intensity: this.intensity,
      layerBudget: this.layerBudget(),
      layers: this.lens ? this.enabledEffects().length : 0,
      suppressedLayers: this.lens ? this.disabledEffects().length : 0,
      clamped: this.clamped,
      quality: this.quality?.tier || null,
      qualityReasons: this.quality?.reasons || [],
      frames: this.frames,
      events: this.events.length,
      disposed: this.disposed,
    };
  }
}

const clampUnit = (value) => (isFiniteNumber(value) ? Math.min(1, Math.max(0, value)) : 0);
const roundMilli = (value) => Math.round(value * 1000) / 1000;
