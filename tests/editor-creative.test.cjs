const { test } = require('node:test');
const assert = require('node:assert/strict');
const { freshProject, freshTrack } = require('../editor/schema.cjs');
const { executeRaw, createHistory } = require('../editor/commands.cjs');
const { moveClip } = require('../editor/timeline.cjs');
const { createEditor } = require('../editor/index.cjs');

function base() {
  let p = freshProject({ accountId: 'a' });
  p = executeRaw(p, 'track.add', { kind: 'video', name: 'V', id: 'tv' });
  p = executeRaw(p, 'track.add', { kind: 'text', name: 'T', id: 'tt' });
  p = executeRaw(p, 'track.add', { kind: 'sticker', name: 'S', id: 'ts' });
  p = executeRaw(p, 'track.add', { kind: 'audio', name: 'A', id: 'ta' });
  return p;
}

test('clip.text creates and updates text clips with validated payloads', () => {
  const h = createHistory(base());
  h.execute('clip.text', { content: 'Namaste CrushX', startFrame: 0, durationFrames: 60, id: 'tx1' });
  const clip = h.project.tracks.find(t => t.id === 'tt').clips[0];
  assert.equal(clip.kind, 'text');
  assert.equal(clip.text.content, 'Namaste CrushX');
  assert.equal(clip.durationFrames, 60);
  h.execute('clip.text', { clipId: 'tx1', content: 'Updated', style: { fontSize: 80 } });
  const updated = h.project.tracks.find(t => t.id === 'tt').clips[0];
  assert.equal(updated.text.content, 'Updated');
  assert.equal(updated.text.style.fontSize, 80);
  assert.throws(() => h.execute('clip.text', { content: '' }), /content/);
  assert.throws(() => h.execute('clip.text', { clipId: 'missing', content: 'x' }), /not found/);
});

test('sticker add/update/remove flow through validation', () => {
  const h = createHistory(base());
  h.execute('sticker.add', { sticker: { kind: 'static', emoji: '🔥', timing: { startFrame: 5, durationFrames: 40 } }, id: 'sk1' });
  let clip = h.project.tracks.find(t => t.id === 'ts').clips[0];
  assert.equal(clip.sticker.emoji, '🔥');
  h.execute('sticker.update', { clipId: 'sk1', patch: { animation: 'bounce', favorite: true } });
  clip = h.project.tracks.find(t => t.id === 'ts').clips[0];
  assert.equal(clip.sticker.animation, 'bounce');
  assert.throws(() => h.execute('sticker.update', { clipId: 'sk1', patch: { animation: 'nope' } }), /animation/);
  h.execute('sticker.remove', { clipId: 'sk1' });
  assert.equal(h.project.tracks.find(t => t.id === 'ts').clips.length, 0);
  assert.ok(h.project.durationFrames >= 0);
});

test('speed ramp writes bounded keyframes', () => {
  const h = createHistory(base());
  h.execute('clip.add', { trackId: 'tv', clip: { id: 'c1', kind: 'media', startFrame: 0, durationFrames: 90, sourceIn: 0, mediaId: 'm1', speed: 1, volume: 1, opacity: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: [] }, position: 'explicit' });
  h.execute('clip.speedRamp', { clipId: 'c1', from: 0.5, to: 2 });
  const clip = h.project.tracks.find(t => t.id === 'tv').clips[0];
  assert.equal(clip.speedKeyframes.length, 3);
  assert.equal(clip.speedKeyframes[0].speed, 0.5);
  assert.equal(clip.speedKeyframes[2].speed, 2);
  assert.throws(() => h.execute('clip.speedRamp', { clipId: 'c1', from: 99 }), /speed/);
  h.execute('clip.reverse', { clipId: 'c1' });
  assert.equal(h.project.tracks[0].clips[0].reversed, true);
  h.execute('clip.loop', { clipId: 'c1' });
  assert.equal(h.project.tracks[0].clips[0].loop, true);
});

test('freeze frame splits around a still and ripples later clips', () => {
  const h = createHistory(base());
  const mk = (id, start, dur) => ({
    id, kind: 'media', startFrame: start, durationFrames: dur, sourceIn: 0,
    mediaId: 'm1', speed: 1, volume: 1, opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: []
  });
  h.execute('clip.add', { trackId: 'tv', clip: mk('c1', 0, 60), position: 'explicit' });
  h.execute('clip.add', { trackId: 'tv', clip: mk('c2', 60, 40), position: 'explicit' });
  h.execute('clip.freeze', { clipId: 'c1', atFrame: 20, durationFrames: 15 });
  const clips = h.project.tracks.find(t => t.id === 'tv').clips;
  const freeze = clips.find(c => c.frozen);
  assert.ok(freeze, 'freeze clip exists');
  assert.equal(freeze.durationFrames, 15);
  assert.equal(freeze.startFrame, 20);
  const left = clips.find(c => c.id === 'c1');
  assert.equal(left.durationFrames, 20, 'left split ends at freeze point');
  const tail = clips.find(c => c.id === 'c1_tail20');
  assert.ok(tail, 'tail exists');
  assert.equal(tail.startFrame, 35, 'tail starts after freeze');
  assert.equal(tail.durationFrames, 40);
  assert.equal(tail.sourceIn, 20, 'tail keeps source alignment');
  const later = clips.find(c => c.id === 'c2');
  assert.equal(later.startFrame, 75, 'later clip ripples by +15');
  assert.throws(() => h.execute('clip.freeze', { clipId: 'c1', atFrame: -1 }), /atFrame/);
});

test('clip grouping moves members together and ungroup clears', () => {
  let p = base();
  const mk = (id, start, dur) => ({
    id, kind: 'media', startFrame: start, durationFrames: dur, sourceIn: 0,
    mediaId: 'm1', speed: 1, volume: 1, opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: []
  });
  p = executeRaw(p, 'clip.add', { trackId: 'tv', clip: mk('a', 0, 20), position: 'explicit' });
  p = executeRaw(p, 'clip.add', { trackId: 'tv', clip: mk('b', 40, 20), position: 'explicit' });
  p = executeRaw(p, 'clip.add', { trackId: 'tv', clip: mk('c', 80, 20), position: 'explicit' });
  p = executeRaw(p, 'clip.group', { clipIds: ['a', 'b'], groupId: 'g1' });
  const grouped = p.tracks.find(t => t.id === 'tv').clips;
  assert.equal(grouped.find(c => c.id === 'a').groupId, 'g1');
  assert.equal(grouped.find(c => c.id === 'b').groupId, 'g1');
  assert.equal(grouped.find(c => c.id === 'c').groupId, undefined);

  // moving a carries b by the same delta; c untouched
  const moved = moveClip(p, { clipId: 'a', toStartFrame: 10 });
  const after = moved.project.tracks.find(t => t.id === 'tv').clips;
  assert.equal(after.find(c => c.id === 'a').startFrame, 10);
  assert.equal(after.find(c => c.id === 'b').startFrame, 50, 'group member shifted by +10');
  assert.equal(after.find(c => c.id === 'c').startFrame, 80);

  const ungrouped = executeRaw(moved.project, 'clip.ungroup', { clipId: 'a' });
  assert.equal(ungrouped.tracks.find(t => t.id === 'tv').clips.find(c => c.id === 'b').groupId, undefined);
  assert.throws(() => executeRaw(p, 'clip.group', { clipIds: ['a'] }), /2 clip/);
});

test('beat sync places beat markers from provided beats or PCM', () => {
  const h = createHistory(base());
  h.execute('timeline.beatSync', { beats: [10, 20, 30, 40] });
  const beats = h.project.markers.filter(m => m.type === 'beat');
  assert.equal(beats.length, 4);
  assert.deepEqual(beats.map(m => m.frame), [10, 20, 30, 40]);
  // idempotent: re-running does not duplicate frames
  h.execute('timeline.beatSync', { beats: [10, 20, 30, 40] });
  assert.equal(h.project.markers.filter(m => m.type === 'beat').length, 4);
  assert.throws(() => h.execute('timeline.beatSync', { beats: [5] }), /beats need/);
  assert.throws(() => h.execute('timeline.beatSync', { beats: [-3, 4] }), /beat frame/);
});

test('caption.auto ingests real cue arrays with animated style', () => {
  const h = createHistory(base());
  h.execute('caption.auto', {
    cues: [
      { id: 'c1', text: 'Hello there', startMs: 0, endMs: 900 },
      { id: 'c2', text: 'Welcome to CrushX', startMs: 900, endMs: 2000 }
    ],
    animated: true
  });
  assert.equal(h.project.captions.length, 2);
  assert.equal(h.project.captions[0].startFrame, 0);
  assert.equal(h.project.captions[0].endFrame, 27);
  assert.equal(h.project.captions[0].style.animated, true);
  assert.throws(() => h.execute('caption.auto', { cues: [] }), /empty cues/);
  assert.throws(() => h.execute('caption.auto', { cues: [{ text: 'x', startMs: 0, endMs: 0 }] }), /timing/);
  assert.throws(() => h.execute('caption.auto', {}), /cues required/);
});

test('clip.setEffect validates effect types', () => {
  const h = createHistory(base());
  h.execute('clip.add', { trackId: 'tv', clip: { id: 'c1', kind: 'media', startFrame: 0, durationFrames: 30, sourceIn: 0, mediaId: 'm', speed: 1, volume: 1, opacity: 1, transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: [] }, position: 'explicit' });
  h.execute('clip.setEffect', { clipId: 'c1', effect: 'color.glitch', intensity: 0.7 });
  assert.equal(h.project.tracks.find(t => t.id === 'tv').clips[0].effect.type, 'color.glitch');
  assert.throws(() => h.execute('clip.setEffect', { clipId: 'c1', effect: 'not.real' }), /unknown effect/);
});

test('track grouping registers shared groupId', () => {
  const h = createHistory(base());
  h.execute('track.group', { trackIds: ['tv', 'tt'], groupId: 'tg1' });
  assert.equal(h.project.tracks.find(t => t.id === 'tv').groupId, 'tg1');
  assert.equal(h.project.tracks.find(t => t.id === 'ts').groupId, undefined);
  assert.throws(() => h.execute('track.group', { trackIds: ['tv'] }), /2 track/);
});

test('session exposes creative ops end-to-end', () => {
  const e = createEditor({ entryPoint: 'story' });
  e.addTrack('text', 'Titles');
  e.addTrack('sticker', 'Stickers');
  e.execute('clip.text', { content: 'Story time', startFrame: 0, durationFrames: 90, id: 't1' });
  e.execute('sticker.add', { sticker: { kind: 'static', emoji: '🎉', timing: { startFrame: 0, durationFrames: 90 } }, id: 's1' });
  assert.equal(e.project.tracks.find(t => t.kind === 'text').clips.length, 1);
  assert.equal(e.project.tracks.find(t => t.kind === 'sticker').clips.length, 1);
  e.undo();
  assert.equal(e.project.tracks.find(t => t.kind === 'sticker').clips.length, 0);
});
