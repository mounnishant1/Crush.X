#!/usr/bin/env node
/**
 * Lens audit — read the Unity lens catalog *as source* and reconcile it with the
 * web manifest that discovery consumes.
 *
 * The audit exists because the two halves of Lens X disagree in ways no compiler
 * catches:
 *
 *   - a lens declared `UsesExpressions = true` whose `Animate()` never reads the
 *     face is not expression-driven, whatever the manifest says;
 *   - a catalog entry whose `ResolveType` case points at a class that does not
 *     exist compiles in Unity only because the type is resolved at runtime;
 *   - a lens whose `LensId` disagrees with its catalog id renders under the wrong
 *     name;
 *   - an `EditorBuildSettings` scene that does not exist fails the Android build
 *     late and expensively.
 *
 * Output:
 *   web/lenses/manifest.json      what web discovery is allowed to show
 *   artifacts/lens/inventory.json machine-readable inventory with evidence
 *   reports/LENS_INVENTORY.md     the human inventory (qualified / weak / broken)
 *
 * Exit code is non-zero when a lens is broken, so CI cannot ignore it.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const unity = join(root, 'UnityProjects/CrushXLensEngine');
const catalogPath = join(unity, 'Assets/Scripts/Runtime/LensCatalog.cs');
const effectsPath = join(unity, 'Assets/Scripts/Lenses/LensEffects.cs');
const testsPath = join(unity, 'Assets/Tests/EditMode/LensCatalogTests.cs');
const buildSettingsPath = join(unity, 'ProjectSettings/EditorBuildSettings.asset');

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

export function parseCatalog(source) {
  const manifests = [];
  const manifestRe = /new LensManifest\("([^"]+)",\s*"([^"]+)",\s*LensCategory\.(\w+),\s*(true|false)\)/g;
  let match;
  while ((match = manifestRe.exec(source))) {
    manifests.push({
      id: match[1],
      name: match[2],
      category: match[3].toLowerCase(),
      usesExpressions: match[4] === 'true',
      line: lineOf(source, match.index),
    });
  }
  const cases = {};
  const caseRe = /case "([^"]+)":\s*return typeof\((\w+)\);/g;
  while ((match = caseRe.exec(source))) {
    cases[match[1]] = { className: match[2], line: lineOf(source, match.index) };
  }
  return { manifests, cases };
}

// Braces, not indentation: lens authors write one-line method bodies.
export function braceBody(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i);
    }
  }
  return text.slice(start);
}

export function parseEffects(source) {
  const classes = {};
  const classRe = /public sealed class (\w+) : LensEffect\s*\{/g;
  let match;
  while ((match = classRe.exec(source))) {
    const className = match[1];
    const body = braceBody(source, match.index + match[0].length);
    const idMatch = /public override string LensId \{ get \{ return "([^"]+)"/.exec(body);
    const animateMatch = /public override void Animate\(FaceSample face, float t\)\s*\{/.exec(body);
    const animateBody = animateMatch ? braceBody(body, animateMatch.index + animateMatch[0].length) : '';
    classes[className] = {
      className,
      lensId: idMatch ? idMatch[1] : null,
      hasBuild: /public override void Build\(\)/.test(body),
      hasAnimate: Boolean(animateMatch),
      animateReadsFace: /\bface\./.test(animateBody),
      primitiveCount: (body.match(/\b(Piece|Ring|Spire|Add)\(|LensGeometry\.(Add|Ring|Spire)\(/g) || []).length,
      // LensEffect.Optional() registration *sites*. Loops register several parts per
      // site, so this is a static count, not the runtime layer count; the EditMode
      // suite pins the runtime numbers (LensLayerBudgetTests).
      detailRegistrations: (body.match(/\bOptional\(/g) || []).length,
      mouthOpen: /face\.MouthOpen/.test(animateBody),
      eyeBlink: /face\.(Eye|Blink)/.test(animateBody),
      line: lineOf(source, match.index),
    };
  }
  return classes;
}

export function parseBuildScenes(source) {
  if (!source) return [];
  const scenes = [];
  const re = /path:\s*([^\n]+)\n\s+guid:/g;
  let match;
  while ((match = re.exec(source))) scenes.push(match[1].trim());
  return scenes;
}

/**
 * Audit a set of Unity sources. Pure: the caller supplies the text and a scene
 * predicate, so the rules above can be tested against synthetic catalogs that
 * contain the mistakes this tool is supposed to catch.
 */
export function auditUnitySources({
  catalogSource,
  effectsSource,
  tests = '',
  buildScenes = [],
  sceneExists = () => true,
} = {}) {
  if (!catalogSource || !effectsSource) throw new Error('lens audit needs catalog and effect sources');
  const { manifests, cases } = parseCatalog(catalogSource);
  const classes = parseEffects(effectsSource);

const byLensId = new Map();
for (const cls of Object.values(classes)) {
  if (cls.lensId) byLensId.set(cls.lensId, cls);
}

const inventory = [];
for (const manifest of manifests) {
  const resolution = cases[manifest.id] || null;
  const cls = byLensId.get(manifest.id) || null;
  const findings = [];
  const notes = []; // observations that do not change the status
  let status = 'qualified';

  if (!resolution) {
    findings.push({ code: 'no_resolve_type', detail: 'LensCatalog.ResolveType has no case for this id' });
    status = 'broken';
  } else if (!classes[resolution.className]) {
    findings.push({ code: 'missing_class', detail: `ResolveType points at ${resolution.className}, which does not exist` });
    status = 'broken';
  }
  if (cls && resolution && cls.className !== resolution.className) {
    findings.push({
      code: 'id_class_mismatch',
      detail: `catalog resolves to ${resolution.className} but the class declaring this id is ${cls.className}`,
    });
    status = 'broken';
  }
  if (cls && !cls.hasBuild) {
    findings.push({ code: 'no_build', detail: 'effect never creates geometry' });
    status = 'broken';
  }
  if (cls && !cls.primitiveCount) {
    // A lens that builds nothing renders nothing: that is broken, not "weak".
    findings.push({ code: 'no_geometry', detail: 'Build() creates no geometry' });
    status = 'broken';
  }
  if (manifest.usesExpressions && cls && !cls.animateReadsFace) {
    // Declared expression-driven but the animation loop ignores the face.
    findings.push({
      code: 'expression_declared_not_used',
      detail: 'manifest says UsesExpressions=true but Animate() never reads FaceSample',
    });
    status = status === 'broken' ? status : 'weak';
  }
  if (!manifest.usesExpressions && cls && cls.animateReadsFace) {
    findings.push({
      code: 'expression_used_not_declared',
      detail: 'Animate() reads the face but the manifest says UsesExpressions=false',
    });
    status = status === 'broken' ? status : 'weak';
  }
  if (cls && cls.detailRegistrations === 0) {
    // Not a defect - a lens may be a single piece - so this is a note, not a finding:
    // it must not move the status or fail the audit.
    notes.push({
      code: 'no_optional_layers',
      detail: 'no Optional() registration: the layer budget cannot reduce this lens',
    });
  }
  if (cls && !cls.hasAnimate) {
    findings.push({ code: 'no_animate', detail: 'lens is static; no per-frame behaviour' });
    status = status === 'broken' ? status : 'weak';
  }

  inventory.push({
    ...manifest,
    className: resolution?.className || cls?.className || null,
    declaredExpressions: manifest.usesExpressions,
    animateReadsFace: cls?.animateReadsFace ?? false,
    mouthDriven: cls?.mouthOpen ?? false,
    primitiveCount: cls?.primitiveCount ?? 0,
    // Static detail registration sites; the tier cap applies to runtime parts.
    detailRegistrations: cls?.detailRegistrations ?? 0,
    status,
    findings,
    notes,
    evidence: {
      catalog: `LensCatalog.cs:${manifest.line}`,
      effect: cls ? `LensEffects.cs:${cls.line}` : null,
    },
  });
}

// Duplicate detection: same class of output is a product decision, but a lens
// whose id/class pair appears twice is a genuine duplicate.
const seen = new Map();
for (const lens of inventory) {
  const signature = `${lens.className}|${lens.primitiveCount >= 0 ? lens.category : ''}`;
  if (seen.has(signature) && lens.className) {
    lens.findings.push({
      code: 'duplicate_output',
      detail: `same effect class and category as ${seen.get(signature)}`,
    });
    if (lens.status === 'qualified') lens.status = 'weak';
  } else {
    seen.set(signature, lens.id);
  }
}

const missingScenes = buildScenes.filter((scene) => !sceneExists(scene));

const counts = inventory.reduce((acc, lens) => {
  acc[lens.status] = (acc[lens.status] || 0) + 1;
  return acc;
}, {});

  return {
    inventory,
    counts: { total: inventory.length, ...counts },
    missingScenes,
    editModeTests: {
      testCases: (tests.match(/\[Test\]/g) || []).length,
      assertsExpressionUsage: /UsesExpressions/.test(tests),
    },
  };
}

/**
 * Write a generated file only when its *content* changed.
 *
 * These artifacts carry a generation timestamp, so a plain write makes every run
 * dirty the worktree and stale the checksum manifest even when nothing about the
 * lenses moved. The timestamp is therefore ignored when deciding whether to write:
 * the file keeps the time it was actually generated, and reviewing a diff shows
 * only real changes.
 */
function writeStable(path, content, { ignore = /"generatedAt": "[^"]*"/g } = {}) {
  if (existsSync(path)) {
    const previous = readFileSync(path, 'utf8');
    if (previous.replace(ignore, '') === content.replace(ignore, '')) return false;
  }
  writeFileSync(path, content);
  return true;
}

function main() {
  const catalogSource = read(catalogPath);
  const effectsSource = read(effectsPath);
  if (!catalogSource || !effectsSource) {
    console.error('lens audit: Unity lens sources not found in this tree');
    process.exit(2);
  }
  const tests = read(testsPath) || '';
  const buildScenes = parseBuildScenes(read(buildSettingsPath));
  const { inventory, counts, missingScenes, editModeTests } = auditUnitySources({
    catalogSource,
    effectsSource,
    tests,
    buildScenes,
    sceneExists: (scene) => existsSync(join(unity, scene)),
  });

const report = {
  generatedAt: new Date().toISOString(),
  source: {
    catalog: 'UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs',
    effects: 'UnityProjects/CrushXLensEngine/Assets/Scripts/Lenses/LensEffects.cs',
    tests: 'UnityProjects/CrushXLensEngine/Assets/Tests/EditMode/LensCatalogTests.cs',
  },
  counts: { total: inventory.length, ...counts },
  lenses: inventory,
  buildScenes: { referenced: buildScenes, missing: missingScenes },
  editModeTests: {
    file: tests ? 'Assets/Tests/EditMode/LensCatalogTests.cs' : null,
    ...editModeTests,
  },
  compilersAvailable: false,
  note: 'Parsed from source; no Unity compiler is present in this environment, so no '
      + 'compiled verification is claimed. The Android build gate remains a Windows task.',
};

mkdirSync(join(root, 'artifacts/lens'), { recursive: true });
const inventoryWritten = writeStable(join(root, 'artifacts/lens/inventory.json'),
  JSON.stringify(report, null, 1) + '\n');

// The web manifest only carries what discovery needs, and only what the audit
// proved. A weak lens is still listed, but marked, so the web layer can gate it.
const webManifest = {
  schema: 'crushx-lens-manifest-v1',
  generatedBy: 'tools/lens-audit.mjs',
  generatedAt: report.generatedAt,
  sourceSha: null,
  lenses: inventory.map((lens) => ({
    id: lens.id,
    name: lens.name,
    category: lens.category,
    rig: 'face',
    status: lens.status === 'qualified' ? 'qualified' : 'draft',
    auditStatus: lens.status,
    usesExpressions: lens.animateReadsFace,
    details: { registrations: lens.detailRegistrations },
    declaredExpressions: lens.declaredExpressions,
    effects: [lens.className],
    requires: ['faceTracking'],
    intensity: { min: 0, max: 1, default: 0.5 },
    score: lens.status === 'qualified' ? 0.8 : 0.3,
    assets: [{ key: `procedural:${lens.id}`, kind: 'procedural-mesh', bytes: 1, available: true }],
    findings: lens.findings,
    notes: lens.notes,
    evidence: lens.evidence,
  })),
};
mkdirSync(join(root, 'web/lenses'), { recursive: true });
const manifestWritten = writeStable(join(root, 'web/lenses/manifest.json'),
  JSON.stringify(webManifest, null, 1) + '\n');

const rows = inventory.map((lens) => [
  `\`${lens.id}\``, lens.name, lens.category, lens.status,
  lens.declaredExpressions ? 'yes' : 'no', lens.animateReadsFace ? 'yes' : 'no',
  lens.primitiveCount,
  String(lens.detailRegistrations),
  lens.findings.map((f) => f.code).join(', ') || '—',
].join(' | '));

const md = `# Lens X inventory (audited from source)

Generated ${report.generatedAt} by \`tools/lens-audit.mjs\` from
\`LensCatalog.cs\`, \`LensEffects.cs\` and the EditMode tests. **No Unity compiler is
present in this environment**, so this is a source audit, not a build.

## Counts

| Status | Lenses |
|---|---|
| qualified | ${counts.qualified || 0} |
| weak | ${counts.weak || 0} |
| broken | ${counts.broken || 0} |
| **total** | **${inventory.length}** |

## Per lens

| Id | Name | Category | Status | Declared expressions | Reads face | Primitives | Optional() sites | Findings |
|---|---|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r} |`).join('\n')}

## Findings

${inventory.flatMap((lens) => lens.findings.map((f) => `- \`${lens.id}\` — **${f.code}**: ${f.detail}`)).join('\n') || '- none'}

## Notes (do not affect status)

${inventory.flatMap((lens) => lens.notes.map((n) => `- \`${lens.id}\` — ${n.code}: ${n.detail}`)).join('\n') || '- none'}

\`Optional()\` sites are where a lens registers detail parts the quality tier may
switch off; the base effect always renders. A site inside a loop registers several
parts, so this is a static count - the runtime numbers are pinned by
\`LensLayerBudgetTests\` in the EditMode suite. \`no_optional_layers\` is
informational: such a lens cannot degrade, which is fine for a single-piece lens.

## Build scenes

${buildScenes.length
    ? buildScenes.map((s) => `- \`${s}\` — ${missingScenes.includes(s) ? '**MISSING from this tree**' : 'present'}`).join('\n')
    : '- no scene list found'}

## What this means for discovery

The web manifest (\`web/lenses/manifest.json\`) is generated from this audit:
a lens that is \`broken\` is written as \`status: "draft"\` there, and
\`LensCatalog.active()\` refuses it. Weak lenses stay discoverable but carry their
findings, so the product can label them rather than pretending they are finished.

## How these numbers are kept honest

- Regenerate with \`npm run audit:lens\` after touching any Unity lens source.
- \`tests/lens-audit.test.mjs\` re-runs the audit and compares it with the
  committed \`artifacts/lens/inventory.json\`; a source edit without a
  regeneration fails the suite.
- \`tests/web/lens.test.mjs\` proves the web manifest exposes exactly the lenses
  this audit qualified, and that the expression flags match the effect code.
- \`npm run check:csharp\` refuses structurally malformed C# (this environment has
  no C# compiler). Passing it does **not** mean the code compiles; the Unity
  editor run on Windows is still the only authority.
`;
const reportWritten = writeStable(join(root, 'reports/LENS_INVENTORY.md'), md,
  { ignore: /^Generated .*$/gm });

console.log(JSON.stringify({
  total: inventory.length,
  qualified: counts.qualified || 0,
  weak: counts.weak || 0,
  broken: counts.broken || 0,
  missingScenes,
  written: ['artifacts/lens/inventory.json', 'web/lenses/manifest.json', 'reports/LENS_INVENTORY.md'],
  changed: [inventoryWritten && 'artifacts/lens/inventory.json',
            manifestWritten && 'web/lenses/manifest.json',
            reportWritten && 'reports/LENS_INVENTORY.md'].filter(Boolean),
}, null, 1));

process.exit(counts.broken ? 1 : 0);
}

// Only run when executed, so tests can import the rules without writing files.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
