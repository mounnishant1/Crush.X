// node --test tests/avatar-core.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../avatar-core.js');

test('default avatar is valid, schema-versioned, and starts with visible hair', () => {
  const avatar = core.defaultAvatar();
  assert.equal(avatar.version, core.SCHEMA_VERSION);
  assert.equal(avatar.hair.style, 'short');
  assert.ok(core.createRenderableAvatar(avatar).parts.some(part => part.name === 'hair'),
    'default avatar must include a real hair mesh part');
  assert.deepEqual(core.validateAvatar(avatar), []);
});

test('legacy appearance without hair data receives the non-bald default', () => {
  const restored = core.sanitizeAvatar({ version: 1, name: 'Legacy Avatar' });
  assert.equal(restored.hair.style, 'short');
  assert.ok(core.createRenderableAvatar(restored).parts.some(part => part.name === 'hair'));
  const intentionallyBald = core.sanitizeAvatar({
    ...core.defaultAvatar(),
    hair: { style: 'none', color: '#2b1d12' }
  });
  assert.equal(intentionallyBald.hair.style, 'none', 'explicit user bald choice remains intact');
});

test('validation rejects malformed avatars with actionable errors', () => {
  assert.ok(core.validateAvatar(null).length > 0);
  assert.ok(core.validateAvatar([]).length > 0);
  const bad = core.defaultAvatar();
  bad.face.width = 5;
  bad.skin.tone = 'red';
  bad.hair.style = 'mohawk';
  bad.name = '';
  const errors = core.validateAvatar(bad);
  assert.ok(errors.some(e => e.includes('face.width')));
  assert.ok(errors.some(e => e.includes('skin.tone')));
  assert.ok(errors.some(e => e.includes('hair.style')));
  assert.ok(errors.some(e => e.includes('name')));
});

test('validation rejects prototype-pollution keys', () => {
  const avatar = core.defaultAvatar();
  avatar.__proto__ = { polluted: true };
  const errors = core.validateAvatar(JSON.parse(JSON.stringify({ ...avatar, ['__proto__']: { x: 1 } })));
  // JSON round-trip keeps __proto__ as an own key only via explicit revive; test the walker directly:
  const withForbidden = { ...core.defaultAvatar() };
  Object.defineProperty(withForbidden, '__proto__', { value: { x: 1 }, enumerable: true });
  const errs = core.validateAvatar(withForbidden);
  assert.ok(errs.some(e => e.includes('__proto__')), 'must flag forbidden key');
  assert.ok(errors.length >= 0);
});

test('sanitize clamps out-of-range values and drops unknown keys', () => {
  const dirty = {
    version: 1,
    name: '  Clipped  ',
    face: { shape: 'round', width: 9, jaw: -3, chin: 0.4, cheekbone: 0.5, forehead: 0.5, extra: 1 },
    skin: { tone: '#AABBCC' },
    unknownSection: { a: 1 },
    accessories: { glasses: true, hat: 'yes', bogus: true },
    body: { height: 0.5, shoulders: 0.5, weight: 0.5 }
  };
  const clean = core.sanitizeAvatar(dirty);
  assert.equal(clean.face.width, 1);
  assert.equal(clean.face.jaw, 0);
  assert.equal(clean.skin.tone, '#aabbcc');
  assert.equal(clean.name, 'Clipped');
  assert.equal(clean.accessories.glasses, true);
  assert.equal(clean.accessories.hat, false);      // non-boolean dropped to default
  assert.equal(clean.unknownSection, undefined);   // unknown key dropped
  assert.ok(!('extra' in clean.face));
  assert.deepEqual(core.validateAvatar(clean), []);
});

test('customization changes actual mesh geometry', () => {
  const base = core.createRenderableAvatar(core.defaultAvatar());
  const wide = core.createRenderableAvatar({ ...core.defaultAvatar(), face: { ...core.defaultAvatar().face, width: 1 } });
  const tall = core.createRenderableAvatar({ ...core.defaultAvatar(), body: { height: 1, shoulders: 0.5, weight: 0.5 } });
  const floatDiff = (a, b) => {
    let n = 0;
    for (let i = 0; i < a.positions.length; i++) if (Math.abs(a.positions[i] - b.positions[i]) > 1e-9) n++;
    return n;
  };
  assert.ok(floatDiff(base, wide) > 100, 'face width must move vertices');
  assert.ok(floatDiff(base, tall) > 100, 'body height must move vertices');
  assert.equal(base.triangleCount, wide.triangleCount, 'same topology for same style set');
});

test('hair, outfit and accessories toggle real mesh parts', () => {
  const bare = core.createRenderableAvatar({ ...core.defaultAvatar(), hair: { style: 'none', color: '#000000' } });
  const haired = core.createRenderableAvatar({ ...core.defaultAvatar(), hair: { style: 'long', color: '#000000' } });
  assert.ok(!bare.parts.some(p => p.name === 'hair'));
  assert.ok(haired.parts.some(p => p.name === 'hair'));
  assert.ok(haired.vertexCount > bare.vertexCount);

  const acc = core.createRenderableAvatar({
    ...core.defaultAvatar(),
    accessories: { glasses: true, hat: true, earrings: true, necklace: true, bag: true }
  });
  for (const name of ['glasses', 'hat', 'earrings', 'necklace', 'bag']) {
    assert.ok(acc.parts.some(p => p.name === name), 'missing part ' + name);
  }
});

test('expressions deform vertices idempotently from base geometry', () => {
  const mesh = core.createRenderableAvatar(core.defaultAvatar());
  const original = mesh.positions.slice();
  core.applyExpression(mesh, { jawOpen: 1, smile: 1 });
  const opened = mesh.positions.slice();
  let moved = 0;
  for (let i = 0; i < original.length; i++) if (Math.abs(original[i] - opened[i]) > 1e-9) moved++;
  assert.ok(moved > 100, 'expression must move vertices');

  // Re-applying neutral restores base geometry exactly.
  core.applyExpression(mesh, {});
  for (let i = 0; i < original.length; i++) {
    assert.ok(Math.abs(mesh.positions[i] - original[i]) < 1e-9, 'neutral must restore base at ' + i);
  }
  // Same weights twice → identical result (idempotent).
  core.applyExpression(mesh, { smile: 1 });
  const a = mesh.positions.slice();
  core.applyExpression(mesh, { smile: 1 });
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(mesh.positions[i] - a[i]) < 1e-9);
});

test('expression presets and AURA-X mood mapping are bounded', () => {
  assert.deepEqual(core.weightsForPreset('smile'), { smile: 1 });
  assert.deepEqual(core.weightsForPreset('nope'), {});
  assert.equal(core.expressionForMood('happy'), 'smile');
  assert.equal(core.expressionForMood('SURPRISED'), 'surprise');
  assert.equal(core.expressionForMood(undefined), 'neutral');
  assert.equal(core.expressionForMood('unknown-mood'), 'neutral');
  for (const [name, weights] of Object.entries(core.EXPRESSION_PRESETS)) {
    for (const [k, v] of Object.entries(weights)) {
      assert.ok(v >= -1 && v <= 1.5, name + '.' + k + ' out of bounds');
    }
  }
});

test('face-sample mapping is confidence-gated and transient', () => {
  assert.deepEqual(core.weightsFromFaceSample(null), {});
  assert.deepEqual(core.weightsFromFaceSample({ Valid: false, Confidence: 1 }), {});
  assert.deepEqual(core.weightsFromFaceSample({ Valid: true, Confidence: 0.2, MouthOpen: 1 }), {});
  const w = core.weightsFromFaceSample({ Valid: true, Confidence: 0.9, MouthOpen: 0.7, Blink: 0.4 });
  assert.ok(Math.abs(w.jawOpen - 0.7) < 1e-9);
  assert.ok(Math.abs(w.blink - 0.4) < 1e-9);
});

test('expression smoother: approach, loss decay and recovery', () => {
  const s = core.createExpressionSmoother({ halfLife: 0.1, lossHalfLife: 0.2, minConfidence: 0.4 });
  const sample = { Valid: true, Confidence: 0.95, MouthOpen: 1, Blink: 0, Timestamp: 0 };
  let now = 0;
  let value = 0;
  for (let i = 0; i < 40; i++) { now += 0.05; value = s.step(sample, 0.05, now).jawOpen || 0; }
  assert.ok(value > 0.9, 'should approach target, got ' + value);

  // Tracking loss: confidence drops below gate → decay toward neutral.
  const lost = { Valid: false, Confidence: 0, MouthOpen: 0 };
  for (let i = 0; i < 60; i++) { now += 0.05; value = s.step(lost, 0.05, now).jawOpen || 0; }
  assert.ok(value < 0.05, 'must decay after loss, got ' + value);

  // Recovery: good samples return without snapping.
  const before = value;
  now += 0.05;
  value = s.step(sample, 0.05, now).jawOpen || 0;
  assert.ok(value >= before, 'recovery starts from current, not a snap');
  for (let i = 0; i < 40; i++) { now += 0.05; value = s.step(sample, 0.05, now).jawOpen || 0; }
  assert.ok(value > 0.9, 'recovery must re-approach target');
});

test('undo/redo history commits bounded snapshots', () => {
  const a0 = core.defaultAvatar();
  const h = core.createHistory(a0, 5);
  assert.equal(h.canUndo(), false);
  const a1 = core.sanitizeAvatar({ ...a0, name: 'Two' });
  const a2 = core.sanitizeAvatar({ ...a0, name: 'Three' });
  assert.equal(h.commit(a1), true);
  assert.equal(h.commit(a2), true);
  assert.equal(h.commit(a2), false, 'identical commit is a no-op');
  assert.equal(h.current().name, 'Three');
  assert.equal(h.undo().name, 'Two');
  assert.equal(h.redo().name, 'Three');
  assert.equal(h.canUndo(), true);
  // Bound respected.
  for (let i = 0; i < 10; i++) h.commit(core.sanitizeAvatar({ ...a0, name: 'N' + i }));
  assert.ok(h.size() <= 5);
  // Undo past limit stops at oldest.
  let guard = 0;
  while (h.undo() && guard++ < 100);
  assert.ok(h.canUndo() === false);
});

test('account-scoped store isolates users and validates saves', () => {
  const storage = core.memoryStorage();
  const alice = core.createAvatarStore(storage, 'alice');
  const bob = core.createAvatarStore(storage, 'bob');
  const avatarA = core.sanitizeAvatar({ ...core.defaultAvatar(), name: 'Alice Avatar' });
  alice.save(avatarA);
  assert.equal(bob.load().name, 'My Avatar', 'bob must not see alice avatar');
  assert.equal(alice.load().name, 'Alice Avatar');

  assert.throws(() => core.createAvatarStore(storage, 'bad user!'), /INVALID_USER_ID/);
  assert.throws(() => alice.save({ ...avatarA, face: { ...avatarA.face, width: 99 } }), /INVALID_AVATAR/);

  // Draft lifecycle.
  assert.equal(alice.loadDraft(), null);
  alice.saveDraft(core.sanitizeAvatar({ ...avatarA, name: 'WIP' }));
  assert.equal(alice.loadDraft().name, 'WIP');
  assert.equal(bob.loadDraft(), null, 'drafts are account-scoped');
  alice.clearDraft();
  assert.equal(alice.loadDraft(), null);

  // Presets bounded and named.
  alice.savePreset('Hero', avatarA);
  assert.equal(alice.listPresets().length, 1);
  assert.throws(() => alice.savePreset('', avatarA), /INVALID_PRESET_NAME/);
  for (let i = 0; i < 30; i++) alice.savePreset('P' + i, avatarA);
  assert.ok(alice.listPresets().length <= 20, 'preset list must be bounded');
  alice.deletePreset('P0');
  assert.ok(!alice.listPresets().some(p => p.name === 'P0'));
});

test('export/import round-trips and fails closed on junk', () => {
  const avatar = core.buildCharacterPreset('nova');
  const json = core.exportAvatar(avatar);
  const back = core.importAvatar(json);
  assert.equal(back.ok, true, JSON.stringify(back.errors));
  assert.deepEqual(back.avatar, core.sanitizeAvatar(avatar));

  assert.equal(core.importAvatar('not json').ok, false);
  assert.equal(core.importAvatar(JSON.stringify({ kind: 'other' })).ok, false);
  assert.equal(core.importAvatar(JSON.stringify({ kind: 'crushx-avatar', version: 99, avatar: {} })).ok, false);
  assert.equal(core.importAvatar(JSON.stringify({ kind: 'crushx-avatar', version: 1, avatar: { face: { width: 9 } } })).ok, false);
  assert.equal(core.importAvatar('x'.repeat(70 * 1024)).ok, false, 'oversized import rejected');
  // Prototype-pollution payloads are rejected outright (fail closed).
  const evil = JSON.stringify({ kind: 'crushx-avatar', version: 1, avatar: JSON.parse('{"name":"x","__proto__":{"polluted":1}}') });
  const result = core.importAvatar(evil);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => e.includes('__proto__')));
  assert.equal({}.polluted, undefined);
});

test('character presets are valid, distinct and render', () => {
  const names = core.listCharacterPresets();
  assert.ok(names.length >= 4);
  const signatures = new Set();
  for (const id of names) {
    const avatar = core.buildCharacterPreset(id);
    assert.deepEqual(core.validateAvatar(avatar), [], id + ' must validate');
    const mesh = core.createRenderableAvatar(avatar);
    assert.ok(mesh.triangleCount > 500, id + ' mesh too small');
    signatures.add(JSON.stringify(avatar.face) + avatar.skin.tone + avatar.hair.style);
  }
  assert.equal(signatures.size, names.length, 'presets must be distinct');
  assert.throws(() => core.buildCharacterPreset('nope'), /UNKNOWN_PRESET/);
});

test('GLB export validates structurally with independent parser', () => {
  const avatar = core.buildCharacterPreset('atlas');
  const mesh = core.createRenderableAvatar(avatar);
  const glb = core.buildGLB(mesh, avatar);
  assert.ok(glb instanceof Uint8Array);
  const info = core.describeGLB(glb);
  assert.deepEqual(info.errors, []);
  assert.equal(info.ok, true);
  assert.equal(info.stats.vertexCount, mesh.vertexCount);
  assert.equal(info.stats.indexCount, mesh.indices.length);
  assert.ok(info.stats.bytes === glb.length);
  assert.match(info.stats.generator, /Crush\.X Avatar Core/);

  // Corrupt header → detected.
  const corrupt = glb.slice();
  corrupt[0] = 0;
  assert.equal(core.describeGLB(corrupt).ok, false);
  // Truncation → detected.
  assert.equal(core.describeGLB(glb.slice(0, 100)).ok, false);
});

test('render pipeline produces camera projection without DOM', () => {
  const mesh = core.createRenderableAvatar(core.defaultAvatar());
  // Minimal canvas-2D stand-in: records fills, exposes canvas dims.
  const fills = [];
  const ctx = {
    canvas: { width: 256, height: 256 },
    save() {}, restore() {}, clearRect() {}, fillRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
    set fillStyle(v) { fills.push(v); }, get fillStyle() { return ''; }
  };
  const result = core.renderAvatarMesh(ctx, mesh, { yaw: 0.4, pitch: 0.1, zoom: 1 });
  assert.ok(result.triangles > 500, 'expected visible triangles, got ' + result.triangles);
  assert.ok(fills.length > 500, 'expected draw calls');
  assert.ok(fills.some(f => /^rgb\(\d+,\d+,\d+\)$/.test(f)), 'flat shaded colors');
  // Transparent background mode issues no fillRect.
  const fills2 = [];
  const ctx2 = {
    canvas: { width: 64, height: 64 },
    save() {}, restore() {}, clearRect() {}, fillRect() { fills2.push(1); },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
    set fillStyle(v) {}, get fillStyle() { return ''; }
  };
  core.renderAvatarMesh(ctx2, mesh, { background: null });
  assert.equal(fills2.length, 0, 'transparent sticker mode must not paint a background');
});

test('quality profiles bound pixel ratio and scale mesh detail', () => {
  assert.deepEqual(core.QUALITY_ORDER, ['low', 'balanced', 'high', 'ultra']);
  assert.equal(core.qualityProfile('low').maxPixelRatio, 1);
  assert.equal(core.qualityProfile('ultra').maxPixelRatio, 3);
  assert.equal(core.qualityProfile('unknown-profile').maxPixelRatio, 1.5, 'falls back to balanced');
  // Device pixel ratios are clamped per profile (never below 1).
  assert.equal(core.clampPixelRatio(3, 'low'), 1);
  assert.equal(core.clampPixelRatio(3, 'balanced'), 1.5);
  assert.equal(core.clampPixelRatio(0.5, 'ultra'), 1);
  assert.equal(core.clampPixelRatio(Number.NaN, 'high'), 1, 'non-finite ratio falls back to the safe minimum');

  const avatar = core.defaultAvatar();
  const low = core.createRenderableAvatar(avatar, {}, { detail: core.qualityProfile('low').detail });
  const ultra = core.createRenderableAvatar(avatar, {}, { detail: core.qualityProfile('ultra').detail });
  assert.ok(ultra.triangleCount > low.triangleCount, 'ultra must tessellate more: ' + low.triangleCount + ' -> ' + ultra.triangleCount);
  // Detail changes must not break GLB export validation.
  const info = core.describeGLB(core.buildGLB(low, avatar));
  assert.equal(info.ok, true, JSON.stringify(info.errors));
  assert.equal(info.stats.vertexCount, low.vertexCount);
});

test('projection is deterministic and depth-aware', () => {
  const cam = core.defaultCamera(200, 200, { yaw: 0, pitch: 0, zoom: 1 });
  const a = core.projectPoint(0.1, 1.6, 0, cam);
  const b = core.projectPoint(0.1, 1.6, 0, cam);
  assert.deepEqual(a, b);
  const near = core.projectPoint(0, 1, 1.5, cam);
  const far = core.projectPoint(0, 1, -1.5, cam);
  assert.ok(near.x !== far.x || near.y !== far.y, 'depth must affect projection');
  assert.ok(near.depth < far.depth, 'front (+z, where the face is) must be nearer');
  assert.ok(near.k > far.k, 'nearer points project larger');
});
