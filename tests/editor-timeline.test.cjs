const { test } = require('node:test');
const assert = require('node:assert/strict');
const { freshProject, freshTrack, freshClip, validateProject } = require('../editor/schema.cjs');
const T = require('../editor/timeline.cjs');

function twoClipProject() {
  let p = freshProject({ accountId: 'a' });
  p.tracks.push(freshTrack({ kind: 'video', name: 'V1', id: 't1' }));
  const a = freshClip({ kind: 'media', startFrame: 0, durationFrames: 30, mediaId: 'm1' });
  a.id = 'c1';
  const b = freshClip({ kind: 'media', startFrame: 30, durationFrames: 30, mediaId: 'm1' });
  b.id = 'c2';
  p.tracks[0].clips = [a, b];
  p.durationFrames = 60;
  return p;
}

test('addClip places at end and rejects overlaps', () => {
  const p = twoClipProject();
  const placed = T.addClip(p, { trackId: 't1', clip: freshClip({ durationFrames: 10, mediaId: 'm1' }), position: 'end' });
  assert.equal(placed.clip.startFrame, 60);
  assert.equal(placed.project.durationFrames, 70);

  assert.throws(() => T.addClip(p, {
    trackId: 't1', clip: { ...freshClip({ durationFrames: 10 }), id: 'x', startFrame: 15 }
  }), /overlap/);
});

test('addClip respects locked tracks', () => {
  const p = twoClipProject();
  p.tracks[0].locked = true;
  assert.throws(() => T.addClip(p, { trackId: 't1', clip: freshClip({ durationFrames: 5 }) }), /locked/);
});

test('trim out extends within free space and rejects overlaps', () => {
  let p = freshProject();
  p.tracks.push(freshTrack({ kind: 'video', id: 't1' }));
  const a = freshClip({ startFrame: 0, durationFrames: 30, mediaId: 'm1' }); a.id = 'c1';
  const b = freshClip({ startFrame: 45, durationFrames: 15, mediaId: 'm1' }); b.id = 'c2';
  p.tracks[0].clips = [a, b];
  p.durationFrames = 60;
  const { project } = T.trimClip(p, { clipId: 'c1', edge: 'out', toFrame: 40 });
  const c1 = project.tracks[0].clips.find(c => c.id === 'c1');
  assert.equal(c1.durationFrames, 40);
  assert.equal(c1.sourceIn, 0);
  assert.throws(() => T.trimClip(p, { clipId: 'c1', edge: 'out', toFrame: 46 }), /overlap/);
});

test('trim in is frame-accurate and moves source head (non-destructive)', () => {
  const p = twoClipProject();
  const { project } = T.trimClip(p, { clipId: 'c1', edge: 'in', toFrame: 10 });
  const c1 = project.tracks[0].clips.find(c => c.id === 'c1');
  assert.equal(c1.startFrame, 10);
  assert.equal(c1.durationFrames, 20);
  assert.equal(c1.sourceIn, 10);
  assert.throws(() => T.trimClip(p, { clipId: 'c1', edge: 'in', toFrame: 30 }), /before end/);
});

test('split produces frame-exact halves with shifted keyframes', () => {
  const p = twoClipProject();
  p.tracks[0].clips[0].keyframes = [
    { frame: 5, property: 'opacity', value: 0.5 },
    { frame: 25, property: 'opacity', value: 1 }
  ];
  const { project, left, right } = T.splitClip(p, { clipId: 'c1', atFrame: 12 });
  assert.equal(left.durationFrames, 12);
  assert.equal(right.startFrame, 12);
  assert.equal(right.durationFrames, 18);
  assert.equal(right.sourceIn, 12);
  assert.equal(left.keyframes.length, 1);
  assert.equal(right.keyframes.length, 1);
  assert.equal(right.keyframes[0].frame, 13); // 25 - 12
  assert.throws(() => T.splitClip(p, { clipId: 'c1', atFrame: 0 }), /inside/);
  validateProject(project);
});

test('moveClip reject/overwrite modes enforce overlap rules', () => {
  const p = twoClipProject();
  assert.throws(() => T.moveClip(p, { clipId: 'c2', toStartFrame: 10 }), /overlap/);

  const over = T.moveClip(p, { clipId: 'c2', toStartFrame: 10, mode: 'overwrite' });
  const ids = over.project.tracks[0].clips.map(c => c.id);
  assert.deepEqual(ids.sort(), ['c2']);
  assert.equal(over.project.tracks[0].clips[0].startFrame, 10);

  assert.throws(() => T.moveClip(p, { clipId: 'c2', toTrackId: 'missing', toStartFrame: 0 }), /not found/);
});

test('moveClip can relocate across compatible tracks', () => {
  const p = twoClipProject();
  p.tracks.push(freshTrack({ kind: 'video', name: 'V2', id: 't9' }));
  const { project } = T.moveClip(p, { clipId: 'c2', toTrackId: 't9', toStartFrame: 0 });
  assert.equal(project.tracks.find(t => t.id === 't9').clips.length, 1);
  assert.equal(project.tracks.find(t => t.id === 't1').clips.length, 1);
});

test('rippleDelete closes the gap on the track', () => {
  const p = twoClipProject();
  const { project } = T.rippleDelete(p, { clipId: 'c1' });
  const c2 = project.tracks[0].clips.find(c => c.id === 'c2');
  assert.equal(c2.startFrame, 0);
  assert.equal(project.durationFrames, 30);
});

test('rollEdit moves the shared boundary keeping total constant', () => {
  const p = twoClipProject();
  const { project } = T.rollEdit(p, { leftClipId: 'c1', toFrame: 40 });
  const c1 = project.tracks[0].clips.find(c => c.id === 'c1');
  const c2 = project.tracks[0].clips.find(c => c.id === 'c2');
  assert.equal(c1.durationFrames, 40);
  assert.equal(c2.startFrame, 40);
  assert.equal(c2.durationFrames, 20);
  assert.equal(project.durationFrames, 60);
  assert.throws(() => T.rollEdit(p, { leftClipId: 'c1', toFrame: 60 }), /empty/);
});

test('slipClip shifts source window without moving the clip', () => {
  const p = twoClipProject();
  const { project } = T.slipClip(p, { clipId: 'c1', deltaFrames: 5 });
  const c1 = project.tracks[0].clips.find(c => c.id === 'c1');
  assert.equal(c1.startFrame, 0);
  assert.equal(c1.sourceIn, 5);
  assert.throws(() => T.slipClip(p, { clipId: 'c1', deltaFrames: -1 }), /before source/);
});

test('slideClip grows previous and shrinks next neighbor', () => {
  let p = freshProject();
  p.tracks.push(freshTrack({ kind: 'video', id: 't1' }));
  const mk = (id, start, dur) => { const c = freshClip({ startFrame: start, durationFrames: dur }); c.id = id; return c; };
  p.tracks[0].clips = [mk('a', 0, 20), mk('b', 20, 20), mk('c', 40, 20)];
  p.durationFrames = 60;
  const { project } = T.slideClip(p, { clipId: 'b', toStartFrame: 30 });
  const [a, b, c] = project.tracks[0].clips;
  assert.equal(a.durationFrames, 30);
  assert.equal(b.startFrame, 30);
  assert.equal(c.startFrame, 50);
  assert.equal(c.durationFrames, 10);
  assert.equal(c.sourceIn, 10);
});

test('snapFrame snaps to clip edges, markers and playhead within threshold', () => {
  const p = twoClipProject();
  p.markers.push({ id: 'm1', frame: 45, label: 'beat', type: 'beat' });
  assert.equal(T.snapFrame(p, 44, { thresholdFrames: 3 }), 45);
  assert.equal(T.snapFrame(p, 29, { thresholdFrames: 2 }), 30);
  assert.equal(T.snapFrame(p, 100, { thresholdFrames: 3 }), 100);
  assert.equal(T.snapFrame(p, 27, { thresholdFrames: 6, includePlayhead: 25 }), 25);
});

test('visibleWindow virtualizes clips and filters track kinds', () => {
  const p = twoClipProject();
  p.tracks.push(freshTrack({ kind: 'text', id: 'tt' }));
  const tclip = freshClip({ kind: 'text', startFrame: 100, durationFrames: 30 });
  tclip.id = 'tx';
  p.tracks[1].clips = [tclip];
  const win = T.visibleWindow(p, { startFrame: 0, endFrame: 50 });
  assert.equal(win.length, 1);
  assert.equal(win[0].trackId, 't1');
  assert.equal(win[0].clips.length, 2);
  const kinds = T.visibleWindow(p, { startFrame: 0, endFrame: 200, trackKinds: ['text'] });
  assert.equal(kinds.length, 1);
  assert.equal(kinds[0].kind, 'text');
});

test('scheduleAt resolves layers with solo/mute/hidden semantics', () => {
  const p = twoClipProject();
  p.tracks.push(freshTrack({ kind: 'audio', id: 'ta' }));
  const aclip = freshClip({ kind: 'audio', startFrame: 0, durationFrames: 60, mediaId: 'aud' });
  aclip.id = 'au1';
  p.tracks[1].clips = [aclip];

  let layers = T.scheduleAt(p, 10);
  assert.equal(layers.length, 2);
  assert.equal(layers[0].clipId, 'c1');
  assert.ok(layers.some(l => l.audible));

  p.tracks[1].muted = true;
  layers = T.scheduleAt(p, 10);
  assert.ok(layers.every(l => !l.audible));

  p.tracks[1].muted = false;
  p.tracks[1].solo = true;
  layers = T.scheduleAt(p, 10);
  assert.deepEqual(layers.map(l => l.trackId), ['ta']);
});

test('pixelsPerFrame and overlap helpers behave', () => {
  assert.equal(T.pixelsPerFrame(1000, 100, 2), 20);
  assert.ok(T.overlaps(0, 10, 5, 10));
  assert.ok(!T.overlaps(0, 10, 10, 10));
  assert.throws(() => T.pixelsPerFrame(0, 10, 1), /zoom/);
});
