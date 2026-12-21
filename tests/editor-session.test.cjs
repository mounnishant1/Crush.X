const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createEditor, openProject, EditorSessionError } = require('../editor/index.cjs');
const { createClock } = require('../editor/clock.cjs');
const { validateProject } = require('../editor/schema.cjs');

test('session wires timeline, history and clock from one entry point', () => {
  const e = createEditor({ accountId: 'u1', entryPoint: 'story', fps: 30 });
  assert.equal(e.entryPoint, 'story');
  e.addTrack('video', 'V1');
  const t = e.project.tracks[0].id;
  e.addClip(t, { kind: 'media', startFrame: 0, durationFrames: 60, mediaId: 'm1', id: 'c1' });
  assert.equal(e.project.durationFrames, 60);
  assert.equal(e.clock.durationFrames, 60);
  validateProject(e.project);
});

test('every supported entry point constructs a session', () => {
  for (const entryPoint of ['camera', 'selfie', 'snap', 'story', 'reel', 'feed', 'carousel', 'gallery',
    'chat', 'profile', 'profileCover', 'highlightCover', 'avatar', 'lens', 'liveReplay',
    'callRecording', 'aura', 'draft', 'template', 'published']) {
    const e = createEditor({ entryPoint });
    assert.equal(e.entryPoint, entryPoint);
  }
  assert.throws(() => createEditor({ entryPoint: 'myspace' }), EditorSessionError);
});

test('split/undo/redo flow keeps clock duration in sync', () => {
  const e = createEditor({ entryPoint: 'reel' });
  e.addTrack('video');
  const t = e.project.tracks[0].id;
  e.addClip(t, { kind: 'media', startFrame: 0, durationFrames: 90, id: 'c1' });
  e.splitClip('c1', 45);
  assert.equal(e.project.tracks[0].clips.length, 2);
  e.undo();
  assert.equal(e.project.tracks[0].clips.length, 1);
  assert.equal(e.clock.durationFrames, 90);
  e.redo();
  assert.equal(e.project.tracks[0].clips.length, 2);
});

test('adjustments and presets flow through the command history', () => {
  const e = createEditor({ entryPoint: 'gallery' });
  e.setAdjustments({ exposure: 0.3, saturation: -0.2 });
  assert.equal(e.project.adjustments.exposure, 0.3);
  e.applyPreset('vintage');
  assert.equal(e.project.adjustments.fade, 0.25);
  e.undo();
  assert.equal(e.project.adjustments.exposure, 0.3);
  assert.equal(e.project.adjustments.fade, 0);
});

test('planExport uses project duration and destination presets', () => {
  const e = createEditor({ entryPoint: 'story' });
  e.addTrack('video');
  e.addClip(e.project.tracks[0].id, { kind: 'media', startFrame: 0, durationFrames: 150, id: 'c1' });
  const plan = e.planExport({ destination: 'story' });
  assert.equal(plan.durationFrames, 150);
  assert.equal(plan.width, 1080);
  assert.equal(plan.height, 1920);
});

test('serialize -> openProject round-trips the full session', () => {
  const e = createEditor({ accountId: 'acc', entryPoint: 'feed', name: 'Post' });
  e.addTrack('video', 'Main');
  e.addTrack('text', 'Titles');
  const v = e.project.tracks[0].id;
  const tx = e.project.tracks[1].id;
  e.addClip(v, { kind: 'media', startFrame: 0, durationFrames: 45, mediaId: 'm1', id: 'c1' });
  e.addClip(v, { kind: 'media', startFrame: 60, durationFrames: 30, mediaId: 'm1', id: 'c2' });
  e.addClip(tx, { kind: 'text', startFrame: 10, durationFrames: 20, id: 't1' });
  e.execute('marker.add', { frame: 12, label: 'beat', type: 'beat', id: 'm1' });
  e.setAdjustments({ exposure: 0.2 });

  const json = e.serialize();
  const reopened = openProject(json, { entryPoint: 'feed' });
  assert.equal(reopened.project.tracks.length, 2);
  assert.equal(reopened.project.tracks[0].clips.length, 2);
  assert.equal(reopened.project.tracks[0].clips[1].startFrame, 60);
  assert.equal(reopened.project.tracks[1].clips[0].startFrame, 10);
  assert.equal(reopened.project.markers.length, 1);
  assert.equal(reopened.project.adjustments.exposure, 0.2);
  assert.equal(reopened.project.durationFrames, 90);
  assert.equal(reopened.clock.durationFrames, 90);
});

test('account isolation: sessions carry their own accountId', () => {
  const a = createEditor({ accountId: 'alice', entryPoint: 'draft' });
  const b = createEditor({ accountId: 'bob', entryPoint: 'draft' });
  assert.equal(a.project.accountId, 'alice');
  assert.equal(b.project.accountId, 'bob');
  assert.notEqual(a.project.id, b.project.id);
});

test('snap and schedule helpers are reachable from the session', () => {
  const e = createEditor({ entryPoint: 'lens' });
  e.addTrack('video');
  e.addClip(e.project.tracks[0].id, { kind: 'media', startFrame: 0, durationFrames: 30, id: 'c1' });
  assert.equal(e.snapFrame(29, { thresholdFrames: 3 }), 30);
  const layers = e.scheduleAt(5);
  assert.equal(layers.length, 1);
  assert.equal(layers[0].clipId, 'c1');
});

test('export parity: clock export frames cover the project deterministically', () => {
  const clock = createClock({ fps: 30 });
  clock.setDuration(90);
  assert.deepEqual(clock.exportFrames(90, 30), Array.from({ length: 90 }, (_, i) => i));
  const at60 = clock.exportFrames(90, 60);
  assert.equal(at60.length, 180);
  assert.deepEqual(at60, clock.exportFrames(90, 60)); // stable
});

test('saveDraft returns serializable draft with entry point metadata', () => {
  const e = createEditor({ accountId: 'u9', entryPoint: 'snap' });
  const draft = e.saveDraft();
  assert.equal(draft.entryPoint, 'snap');
  const parsed = JSON.parse(draft.project);
  assert.equal(parsed.accountId, 'u9');
  assert.ok(draft.savedAt > 0);
});
