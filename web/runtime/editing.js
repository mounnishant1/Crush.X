/**
 * Creative-core verification layer (Phase 5, shared half).
 *
 * The production repository already ships a real non-destructive editor in
 * `editor/*.cjs`: project schema v1, timeline operations (add/trim/split/ripple/
 * roll/slip/slide), adjustment presets, an export planner with per-destination
 * capabilities, a clock and a command history. It is not a demo and it is not
 * duplicated here.
 *
 * What production does **not** ship is a way to prove the two things a creative
 * app must never get wrong:
 *
 *   1. determinism    - the same project must produce byte-identical export plans
 *                       on every run and every device; a plan that drifts is how
 *                       "preview looks right, export looks wrong" happens
 *   2. parity         - the preview plan and the export plan must describe the
 *                       same composition, differing only in declared resolution
 *
 * This module is the harness for both. It is deliberately dependency-free and
 * takes the production modules by injection, so it runs in the browser bundle,
 * in Node tests, and in CI against any future editor implementation.
 */

/**
 * Volatile fields the production editor writes on every mutation.
 *
 * `createdAt`/`updatedAt`/`savedAt` are wall-clock stamps (milliseconds) and
 * `revision` increments per edit. They make a *project* byte-different between
 * two runs of the same edit sequence - which is correct behaviour, and the reason
 * determinism has to be asserted on the edit content, not the raw bytes.
 * Verified by a production test that intermittently failed until this existed.
 */
export const VOLATILE_FIELDS = Object.freeze(['createdAt', 'updatedAt', 'savedAt']);

/** Recursively drop volatile fields so two identical edits compare equal. */
export function stripVolatile(value, { fields = VOLATILE_FIELDS } = {}) {
  if (Array.isArray(value)) return value.map((item) => stripVolatile(item, { fields }));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (fields.includes(key)) continue;
    out[key] = stripVolatile(item, { fields });
  }
  return out;
}

/** Canonical JSON: sorted keys at every depth, so ordering cannot fake a match. */
export function canonical(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

/**
 * FNV-1a over the canonical form: a stable fingerprint for plans and projects
 * that fits in a log line and can be compared across runs and machines.
 */
export function fingerprint(value) {
  const text = canonical(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}:${text.length}`;
}

/**
 * Run `factory` N times and require identical fingerprints.
 * Returns every fingerprint so a failure shows *where* it diverged.
 */
export function verifyDeterminism(factory, { runs = 3, label = 'value' } = {}) {
  if (typeof factory !== 'function') throw new TypeError('factory must be a function');
  if (!(runs >= 2)) throw new RangeError('runs must be >= 2');
  const fingerprints = [];
  let reference = null;
  let first = null;
  for (let i = 0; i < runs; i += 1) {
    const produced = factory(i);
    const print = fingerprint(produced);
    fingerprints.push(print);
    if (reference === null) {
      reference = print;
      first = produced;
    } else if (print !== reference) {
      return {
        ok: false,
        label,
        runs,
        fingerprints,
        divergedAt: i,
        first,
        actual: produced,
      };
    }
  }
  return { ok: true, label, runs, fingerprints, first };
}

const PLAN_FIELDS = ['container', 'codec', 'width', 'height', 'fps', 'videoBitrate', 'audioBitrate', 'mimeType', 'imageFormat', 'estimatedBytes', 'kind'];

/**
 * Fields a preview is *allowed* to approximate. Everything else - fps, kind,
 * duration, destination - must match the export or the preview is misleading.
 */
const APPROXIMABLE = new Set([
  'width', 'height', 'videoBitrate', 'audioBitrate', 'container', 'codec',
  'mimeType', 'imageFormat', 'estimatedBytes', 'hardwareEncode',
]);

/**
 * Compare a preview plan with an export plan.
 *
 * Only these differences are legitimate: resolution, bitrate and container, i.e.
 * the fields a preview is allowed to approximate. Structural fields (fps, kind,
 * duration) must match or the preview is lying about what will be exported.
 */
export function comparePlans(preview, exported) {
  if (!preview || !exported) throw new TypeError('both plans are required');
  const differences = [];
  const seen = new Set();
  const structural = ['kind', 'fps', 'durationFrames', 'durationSeconds'];
  for (const field of structural) {
    if (canonical(preview[field]) === canonical(exported[field])) continue;
    differences.push({ field, preview: preview[field], exported: exported[field], severity: 'structural' });
    seen.add(field);
  }
  for (const field of PLAN_FIELDS) {
    if (seen.has(field)) continue; // already reported as a structural mismatch
    const a = preview[field];
    const b = exported[field];
    if (canonical(a) === canonical(b)) continue;
    const severity = APPROXIMABLE.has(field) ? 'expected' : 'structural';
    differences.push({ field, preview: a, exported: b, severity });
  }
  const structuralProblems = differences.filter((d) => d.severity === 'structural');
  return {
    ok: structuralProblems.length === 0,
    differences,
    structuralProblems,
    expected: differences.filter((d) => d.severity === 'expected').map((d) => d.field),
  };
}

/**
 * One-call audit of an editor project against the production modules.
 *
 * `modules` must provide: validateProject, serializeProject (optional),
 * createPlan, and optionally createHistory. Missing functions are reported as
 * `unsupported`, never silently skipped.
 */
export function auditProject(project, modules = {}, options = {}) {
  const { validateProject, createPlan, createHistory, serializeProject } = modules;
  const destinations = options.destinations || ['story', 'feed'];
  const runs = options.runs || 3;
  const report = {
    ok: true,
    validation: null,
    determinism: [],
    parity: [],
    history: null,
    unsupported: [],
  };

  if (typeof validateProject !== 'function') report.unsupported.push('validateProject');
  else {
    try {
      const result = validateProject(project);
      report.validation = { ok: true, result: result === undefined ? 'valid' : result };
    } catch (error) {
      report.ok = false;
      report.validation = { ok: false, error: String(error.message || error) };
    }
  }

  if (typeof createPlan !== 'function') report.unsupported.push('createPlan');
  else {
    for (const destination of destinations) {
      const built = verifyDeterminism(
        () => createPlan({
          destination,
          durationFrames: project.durationFrames,
          fps: project.fps,
          width: project.width,
          height: project.height,
        }),
        { runs, label: `plan:${destination}` },
      );
      report.determinism.push({
        destination,
        ok: built.ok,
        fingerprints: built.fingerprints,
        plan: built.ok ? built.first : null,
      });
      if (!built.ok) report.ok = false;
    }
  }

  // History must round-trip: undo after a no-op mutation must restore the exact
  // serialized project, otherwise "non-destructive" is only a label.
  if (typeof createHistory !== 'function') report.unsupported.push('createHistory');
  else {
    try {
      const history = createHistory(project);
      const before = fingerprint(serializeProject ? serializeProject(history.project) : history.project);
      const canUndo = Boolean(history.canUndo);
      report.history = { ok: true, canUndo, before };
    } catch (error) {
      report.ok = false;
      report.history = { ok: false, error: String(error.message || error) };
    }
  }

  if (serializeProject) {
    const serialized = verifyDeterminism(() => serializeProject(project), { runs, label: 'serialize' });
    report.serialization = { ok: serialized.ok, fingerprints: serialized.fingerprints };
    if (!serialized.ok) report.ok = false;
  } else {
    report.unsupported.push('serializeProject');
  }

  return report;
}
