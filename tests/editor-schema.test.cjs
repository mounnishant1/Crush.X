const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SCHEMA_VERSION, LIMITS, freshProject, freshTrack, freshClip,
  validateProject, serializeProject, parseProject, EditorValidationError, addMediaRef
} = require('../editor/schema.cjs');

test('fresh project validates at current schema version', () => {
  const p = freshProject({ accountId: 'acct_1', name: 'Demo' });
  assert.equal(p.schemaVersion, SCHEMA_VERSION);
  assert.equal(p.fps, 30);
  assert.ok(validateProject(p));
});

test('serialize/parse round-trips byte-identical state', () => {
  const p = freshProject({ accountId: 'a' });
  p.tracks.push(freshTrack({ kind: 'video', name: 'V1' }));
  p.tracks[0].clips.push(freshClip({ kind: 'media', startFrame: 0, durationFrames: 45, mediaId: 'm1' }));
  p.durationFrames = 45;
  const json = serializeProject(p);
  const back = parseProject(json);
  assert.deepEqual(back, p);
});

test('corrupt JSON raises typed corruption error', () => {
  assert.throws(() => parseProject('{not json'), EditorValidationError);
  assert.throws(() => parseProject('{"schemaVersion":999}'), EditorValidationError);
});

test('validation rejects duplicate ids, bad fps, negative frames', () => {
  const p = freshProject();
  p.fps = 0;
  assert.throws(() => validateProject(p), EditorValidationError);

  const q = freshProject();
  q.tracks.push(freshTrack({ kind: 'video' }), freshTrack({ kind: 'audio' }));
  q.tracks[1].id = q.tracks[0].id;
  assert.throws(() => validateProject(q), /duplicate id/);

  const r = freshProject();
  r.tracks.push(freshTrack({ kind: 'video' }));
  r.tracks[0].clips.push(freshClip({ durationFrames: 10 }));
  r.tracks[0].clips[0].startFrame = -5;
  assert.throws(() => validateProject(r), /startFrame/);
});

test('validation enforces bounded track and clip limits', () => {
  const p = freshProject();
  for (let i = 0; i < LIMITS.maxTracks; i += 1) p.tracks.push(freshTrack({ kind: 'video' }));
  assert.throws(() => {
    const q = { ...p, tracks: [...p.tracks, freshTrack({ kind: 'video' })] };
    validateProject(q);
  }, /at most/);
});

test('media refs are typed, idempotent and bounded', () => {
  let p = freshProject();
  p = addMediaRef(p, { id: 'm1', type: 'video', uri: 'file:///a.mp4', durationFrames: 90 });
  p = addMediaRef(p, { id: 'm1', type: 'video', uri: 'file:///a.mp4' });
  assert.equal(p.media.length, 1);
  assert.throws(() => addMediaRef(p, { id: 'm2', type: 'gif', uri: 'x' }), EditorValidationError);
});

test('legacy unversioned draft migrates into schema v1', () => {
  const legacy = JSON.stringify({
    id: 'old1', name: 'Legacy', accountId: 'a',
    tracks: [{ id: 't1', kind: 'video', clips: [{ id: 'c1', startFrame: 0, durationFrames: 12 }] }]
  });
  const migrated = parseProject(legacy);
  assert.equal(migrated.schemaVersion, SCHEMA_VERSION);
  assert.equal(migrated.tracks.length, 1);
  assert.equal(migrated.tracks[0].clips[0].durationFrames, 12);
  assert.equal(migrated.durationFrames, 12);
  validateProject(migrated);
});

test('adjustments curve points must lie in unit square', () => {
  const p = freshProject();
  p.adjustments.curves.rgb = [[0, 0], [1.5, 1]];
  assert.throws(() => validateProject(p), EditorValidationError);
});
