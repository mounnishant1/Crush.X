/**
 * Tests for the lens audit tool.
 *
 * The audit decides what ships, so it needs its own proof. Each test feeds a
 * synthetic catalog containing a specific mistake and asserts the rule fires —
 * and, just as importantly, that a correct catalog produces no findings, so the
 * tool cannot pass by flagging everything.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { auditUnitySources, parseBuildScenes, parseCatalog, parseEffects } from '../tools/lens-audit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const catalogFor = (rows) => `
namespace CrushX.LensEngine
{
    public static class LensCatalog
    {
        public static System.Collections.Generic.IList<LensManifest> All = new System.Collections.Generic.List<LensManifest>
        {
${rows.map(([id, name, category, expressions, cls]) =>
    `            new LensManifest("${id}", "${name}", LensCategory.${category}, ${expressions}),`).join('\n')}
        };
        public static System.Type ResolveType(string id)
        {
            switch (id)
            {
${rows.map(([id, , , , cls]) => `                case "${id}": return typeof(${cls});`).join('\n')}
                default: return null;
            }
        }
    }
}
`;

const effectFor = ({ id, cls, build = true, animate = 'idle', primitives = 2 }) => {
  const buildLine = build
    ? `private Transform part;
        public override void Build()
        {${'\n'}${Array.from({ length: primitives }, (_, i) => `            part = Piece("P${i}", PrimitiveType.Cube, Vector3.zero, Vector3.one, Color.red);`).join('\n')}
        }`
    : 'public override void Build() { }';
  const animateCode = animate === 'none'
    ? ''
    : animate === 'face'
      ? `public override void Animate(FaceSample face, float t)
        {
            part.localScale = new Vector3(1, 0.1f + face.MouthOpen, 1);
        }`
      : animate === 'idle'
        ? `public override void Animate(FaceSample face, float t)
        { part.localRotation = Quaternion.Euler(0, t * 10, 0); }`
        : `public override void Animate(FaceSample face, float t)
        { part.localRotation = Quaternion.Euler(0, Mathf.Sin(t) * 4, 0); }`;
  return `namespace CrushX.LensEngine
{
    public sealed class ${cls} : LensEffect
    {
        public override string LensId { get { return "${id}"; } }
        ${buildLine}
        ${animateCode}
    }
}`;
};

const audit = (rows, effects, extra = {}) => auditUnitySources({
  catalogSource: catalogFor(rows),
  effectsSource: effects,
  ...extra,
});

test('a clean catalog produces no findings at all', () => {
  const rows = [
    ['cat', 'Cat', 'Animals', 'true', 'CatLens'],
    ['halo', 'Halo', 'Aesthetic', 'false', 'HaloLens'],
  ];
  const result = audit(rows, effectFor({ id: 'cat', cls: 'CatLens', animate: 'face' })
    + effectFor({ id: 'halo', cls: 'HaloLens', animate: 'idle' }));
  assert.deepEqual(result.inventory.map((l) => l.status), ['qualified', 'qualified']);
  assert.equal(result.counts.total, 2);
});

test('declaring expressions while ignoring the face is caught', () => {
  const result = audit([['cat', 'Cat', 'Animals', 'true', 'CatLens']],
    effectFor({ id: 'cat', cls: 'CatLens', animate: 'idle' }));
  assert.equal(result.inventory[0].status, 'weak');
  assert.deepEqual(result.inventory[0].findings.map((f) => f.code), ['expression_declared_not_used']);
  assert.equal(result.inventory[0].animateReadsFace, false);
});

test('reading the face without declaring expressions is caught', () => {
  const result = audit([['cat', 'Cat', 'Animals', 'false', 'CatLens']],
    effectFor({ id: 'cat', cls: 'CatLens', animate: 'face' }));
  assert.equal(result.inventory[0].status, 'weak');
  assert.deepEqual(result.inventory[0].findings.map((f) => f.code), ['expression_used_not_declared']);
});

test('a catalog entry with no ResolveType case is broken', () => {
  const catalog = catalogFor([['ghost', 'Ghost', 'Fantasy', 'false', 'GhostLens']])
    .replace('                case "ghost": return typeof(GhostLens);\n', '');
  const result = auditUnitySources({
    catalogSource: catalog,
    effectsSource: effectFor({ id: 'ghost', cls: 'GhostLens' }),
  });
  assert.equal(result.inventory[0].status, 'broken');
  assert.deepEqual(result.inventory[0].findings.map((f) => f.code), ['no_resolve_type']);
  assert.equal(result.counts.broken, 1);
});

test('a ResolveType case pointing at a missing class is broken', () => {
  const result = audit([['ghost', 'Ghost', 'Fantasy', 'false', 'GhostLens']],
    effectFor({ id: 'ghost', cls: 'OtherLens' }));
  const codes = result.inventory[0].findings.map((f) => f.code);
  assert.equal(result.inventory[0].status, 'broken');
  assert.ok(codes.includes('missing_class'), codes.join(','));
});

test('an effect with no geometry is broken, and a missing Animate is weak', () => {
  const noGeometry = audit([['empty', 'Empty', 'Funny', 'false', 'EmptyLens']],
    effectFor({ id: 'empty', cls: 'EmptyLens', build: false }));
  assert.equal(noGeometry.inventory[0].status, 'broken');
  assert.ok(noGeometry.inventory[0].findings.some((f) => f.code === 'no_geometry'));

  const staticLens = audit([['still', 'Still', 'Funny', 'false', 'StillLens']],
    effectFor({ id: 'still', cls: 'StillLens', animate: 'none' }));
  assert.equal(staticLens.inventory[0].status, 'weak');
  assert.ok(staticLens.inventory[0].findings.some((f) => f.code === 'no_animate'));
});

test('a scene referenced by the build but absent from the tree is reported', () => {
  const result = audit([['cat', 'Cat', 'Animals', 'false', 'CatLens']],
    effectFor({ id: 'cat', cls: 'CatLens' }),
    { buildScenes: ['Assets/Present.unity', 'Assets/Gone.unity'], sceneExists: (s) => s === 'Assets/Present.unity' });
  assert.deepEqual(result.missingScenes, ['Assets/Gone.unity']);
});

test('one-line method bodies are still parsed (the real lens files are written that way)', () => {
  const source = `namespace X {
    public sealed class OneLiner : LensEffect
    {
        public override string LensId { get { return "one"; } }
        private Transform scan;
        public override void Build()
        { scan = Piece("S", PrimitiveType.Cube, Vector3.zero, Vector3.one, Color.red); }
        public override void Animate(FaceSample face, float t)
        { scan.localPosition = new Vector3(face.Blink, t, 0); }
    }
}`;
  const classes = parseEffects(source);
  assert.equal(classes.OneLiner.hasBuild, true);
  assert.equal(classes.OneLiner.hasAnimate, true);
  assert.equal(classes.OneLiner.animateReadsFace, true);
  assert.equal(classes.OneLiner.primitiveCount, 1);
});

test('parsers read the real Unity sources in this repository', () => {
  const catalog = readFileSync(join(root, 'UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs'), 'utf8');
  const effects = readFileSync(join(root, 'UnityProjects/CrushXLensEngine/Assets/Scripts/Lenses/LensEffects.cs'), 'utf8');
  const parsed = parseCatalog(catalog);
  const classes = parseEffects(effects);

  assert.equal(parsed.manifests.length, 10, 'the shipped catalog has ten lenses');
  assert.equal(Object.keys(parsed.cases).length, 10);
  for (const manifest of parsed.manifests) {
    const resolution = parsed.cases[manifest.id];
    assert.ok(resolution, `${manifest.id} has no ResolveType case`);
    const cls = Object.values(classes).find((c) => c.lensId === manifest.id);
    assert.ok(cls, `${manifest.id} has no effect class`);
    assert.equal(cls.className, resolution.className, `${manifest.id} resolves to the wrong class`);
    assert.equal(cls.hasBuild, true);
  }
});

test('the checked-in inventory matches a fresh audit of the same sources', () => {
  const inventory = JSON.parse(readFileSync(join(root, 'artifacts/lens/inventory.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(root, 'web/lenses/manifest.json'), 'utf8'));

  const catalog = readFileSync(join(root, 'UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs'), 'utf8');
  const effects = readFileSync(join(root, 'UnityProjects/CrushXLensEngine/Assets/Scripts/Lenses/LensEffects.cs'), 'utf8');
  const buildSettings = readFileSync(join(root, 'UnityProjects/CrushXLensEngine/ProjectSettings/EditorBuildSettings.asset'), 'utf8');
  const fresh = auditUnitySources({
    catalogSource: catalog,
    effectsSource: effects,
    buildScenes: parseBuildScenes(buildSettings),
    sceneExists: (scene) => readFileSync !== undefined && scene === 'Assets/CrushXStartup.unity',
  });

  // Generated-at changes every run; everything else must be identical, which is
  // what makes the committed artifacts trustworthy evidence rather than notes.
  assert.deepEqual(fresh.inventory, inventory.lenses);
  assert.deepEqual(fresh.counts, { total: inventory.counts.total, ...inventory.counts });
  assert.equal(manifest.lenses.length, fresh.inventory.length);
  assert.equal(inventory.compilersAvailable, false, 'the audit must not claim compiled verification');
});
