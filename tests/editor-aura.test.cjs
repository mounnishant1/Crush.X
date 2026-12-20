const { test } = require('node:test');
const assert = require('node:assert/strict');
const Aura = require('../editor/aura.cjs');
const { freshProject } = require('../editor/schema.cjs');
const { createEditor } = require('../editor/index.cjs');

function projectWithMedia() {
  let p = freshProject({ accountId: 'a' });
  const clip = {
    id: 'c1', kind: 'media', startFrame: 0, durationFrames: 150, sourceIn: 0,
    mediaId: 'img1', speed: 1, volume: 1, opacity: 1,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, keyframes: []
  };
  p.tracks.push({ id: 't1', kind: 'video', name: 'V', order: 0, locked: false, hidden: false, muted: false, solo: false, clips: [clip] });
  p.media.push({ id: 'img1', type: 'image', uri: 'memory://p1.jpg', durationFrames: 150 });
  p.durationFrames = 150;
  return p;
}

const fillClip = entry => entry.type === 'clip.setEffect' || entry.type === 'clip.speedRamp' || entry.type === 'clip.text'
  ? { clipId: 'c1' } : {};

test('parses the canonical example requests', () => {
  const p = projectWithMedia();
  const cases = [
    ['Trim the first three seconds', 'trimFirstSeconds'],
    ['Add cinematic color grading', 'applyColorPreset'],
    ['Remove the background', 'removeBackground'],
    ['Add animated captions', 'addAnimatedCaptions'],
    ['Synchronize cuts to music', 'syncCutsToMusic'],
    ['Create a smooth speed ramp', 'createSpeedRamp'],
    ['Convert this video into a Reel', 'reformatDestination'],
    ['Make a story from these photos', 'storyFromPhotos']
  ];
  for (const [request, intent] of cases) {
    const proposals = Aura.parse(request, p);
    assert.ok(proposals.length >= 1, `no proposal for: ${request}`);
    assert.equal(proposals[0].intent, intent, request);
    assert.ok(proposals[0].confidence > 0.5, `${request} confidence`);
  }
});

test('unknown input returns empty — never invents an action', () => {
  assert.deepEqual(Aura.parse('make me a sandwich', projectWithMedia()), []);
  assert.deepEqual(Aura.parse('', projectWithMedia()), []);
  assert.deepEqual(Aura.parse('   ', projectWithMedia()), []);
});

test('trim parses number words and digits', () => {
  const p = projectWithMedia();
  assert.equal(Aura.parse('trim the first 5 seconds', p)[0].params.seconds, 5);
  assert.equal(Aura.parse('cut the first two seconds', p)[0].params.seconds, 2);
});

test('capability gates block unqualified features instead of faking them', () => {
  const p = projectWithMedia();
  const noSeg = { ...Aura.DEFAULT_CAPABILITIES, segmentation: false };
  const bg = Aura.parse('Remove the background', p, noSeg)[0];
  assert.equal(bg.blocked, 'segmentation');
  const validated = Aura.validateProposal(bg, p, { capabilities: noSeg });
  assert.equal(validated.ok, false);
  assert.ok(validated.errors.some(e => e.includes('segmentation')));
  assert.ok(validated.warnings.some(w => w.includes('refused')), 'explicit refusal recorded');

  const withSeg = { ...Aura.DEFAULT_CAPABILITIES, segmentation: true };
  const bgOk = Aura.parse('Remove the background', p, withSeg)[0];
  const v2 = Aura.validateProposal(bgOk, p, { capabilities: withSeg, fillDynamic: fillClip });
  assert.equal(v2.ok, true, JSON.stringify(v2.errors));
  assert.equal(v2.requiresAuthorization, true, 'capability use needs authorization');
});

test('validation dry-runs commands against the real project', () => {
  const e = createEditor({ entryPoint: 'reel' });
  const p = e.project;
  const revisionBefore = e.project.revision;
  const grade = Aura.parse('Add cinematic color grading', p)[0];
  const v = Aura.validateProposal(grade, p);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.commands.length, 1);
  assert.equal(v.commands[0].type, 'adjustments.set');
  // dry-run must not mutate the project
  assert.equal(e.project.revision, revisionBefore, 'validate is side-effect free');

  // invalid payload for current state surfaces as an error, not a crash
  const bad = { intent: 'x', commands: [{ type: 'track.remove', payload: { trackId: 'ghost' } }], confidence: 0.9 };
  const vBad = Aura.validateProposal(bad, p);
  assert.equal(vBad.ok, false);
  assert.ok(vBad.errors.length >= 1);
});

test('applyProposal executes one undoable transaction and enforces authorization', () => {
  const e = createEditor({ entryPoint: 'reel' });
  const p = e.project;
  const grade = Aura.parse('Add cinematic color grading', p)[0];
  const v = Aura.validateProposal(grade, p);
  assert.equal(v.ok, true);
  const result = Aura.applyProposal(e, v);
  assert.equal(result.applied, 1);
  assert.ok(e.project.adjustments.contrast > 0, 'grading applied');
  e.undo();
  assert.equal(e.project.adjustments.contrast, 0, 'single undo reverts the AI edit');

  // sensitive proposals refuse without explicit authorization
  const withSeg = { ...Aura.DEFAULT_CAPABILITIES, segmentation: true };
  e.addTrack('video', 'V');
  e.addClip(e.project.tracks[0].id, { kind: 'media', startFrame: 0, durationFrames: 60, id: 'cc1' });
  const bg = Aura.parse('Remove the background', e.project, withSeg)[0];
  const vBg = Aura.validateProposal(bg, e.project, {
    capabilities: withSeg,
    fillDynamic: entry => entry.type === 'clip.setEffect' ? { clipId: 'cc1' } : {}
  });
  assert.equal(vBg.ok, true, JSON.stringify(vBg.errors));
  assert.equal(vBg.requiresAuthorization, true);
  assert.throws(() => Aura.applyProposal(e, vBg), /authorization/);
  vBg.authorized = true;
  Aura.applyProposal(e, vBg);
  const withEffect = e.project.tracks.find(t => t.kind === 'video').clips.find(c => c.id === 'cc1');
  assert.equal(withEffect.effect.type, 'segmentation.background', 'AI effect attached after auth');
});

test('dynamic fill injects playhead/target context', () => {
  const e = createEditor({ entryPoint: 'story' });
  e.addTrack('video', 'V');
  e.addClip(e.project.tracks[0].id, { kind: 'media', startFrame: 0, durationFrames: 90, id: 'c1' });
  e.session;
  const p = e.project;
  const marker = Aura.parse('Add a marker', p)[0];
  const v = Aura.validateProposal(marker, p, {
    fillDynamic: (entry) => entry.type === 'marker.add' ? { frame: 42 } : {}
  });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.commands[0].payload.frame, 42);
});

test('cancellation token stops long proposals', () => {
  const token = Aura.createCancellationToken();
  assert.equal(token.cancelled, false);
  token.cancel();
  assert.equal(token.cancelled, true);
  assert.throws(() => token.throwIfCancelled(), /cancelled/);
});

test('story-from-photos reflects actual media availability', () => {
  const empty = freshProject();
  const none = Aura.parse('Make a story from these photos', empty)[0];
  assert.equal(none.params.imageCount, 0);
  assert.ok(none.confidence < 0.7, 'low confidence without media');
  assert.ok(none.note, 'honest note about missing media');
  const withPics = projectWithMedia();
  const some = Aura.parse('Make a story from these photos', withPics)[0];
  assert.equal(some.params.imageCount, 1);
  assert.ok(some.confidence >= 0.9);
});

test('speed ramp proposal produces validated keyframe command', () => {
  const e = createEditor({ entryPoint: 'reel' });
  e.addTrack('video', 'V');
  e.addClip(e.project.tracks[0].id, { kind: 'media', startFrame: 0, durationFrames: 90, id: 'c1' });
  const p = e.project;
  const ramp = Aura.parse('Create a smooth speed ramp', p)[0];
  const v = Aura.validateProposal(ramp, p, {
    fillDynamic: (entry) => entry.type === 'clip.speedRamp' ? { clipId: 'c1' } : {}
  });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  Aura.applyProposal(e, v);
  const clip = e.project.tracks.find(t => t.kind === 'video').clips[0];
  assert.equal(clip.speedKeyframes.length, 3);
});
