const { test } = require('node:test');
const assert = require('node:assert/strict');
const { freshProject, freshTrack, freshClip, validateProject } = require('../editor/schema.cjs');
const { createHistory, executeRaw, CommandError, registryTypes } = require('../editor/commands.cjs');

function base() {
  let p = freshProject({ accountId: 'a1' });
  p = executeRaw(p, 'track.add', { kind: 'video', name: 'V1', id: 't1' });
  p = executeRaw(p, 'track.add', { kind: 'audio', name: 'A1', id: 't2' });
  return p;
}

test('every built-in command type is registered', () => {
  const types = registryTypes();
  for (const t of ['project.rename', 'track.add', 'track.remove', 'track.update', 'track.reorder',
    'marker.add', 'marker.remove', 'media.add', 'adjustments.set', 'adjustments.setCurve',
    'caption.add', 'caption.update', 'caption.remove', 'audio.set', 'export.setSettings'])
    assert.ok(types.includes(t), t);
});

test('execute validates, bumps revision and stays schema-clean', () => {
  const h = createHistory(freshProject());
  const next = h.execute('track.add', { kind: 'video', name: 'V', id: 'tX' });
  assert.equal(next.revision, 1);
  assert.equal(next.tracks.length, 1);
  validateProject(next);
});

test('undo/redo restore exact prior state', () => {
  // updatedAt is wall-clock bookkeeping; compare content with it normalized.
  const stable = p => JSON.stringify({ ...p, updatedAt: 0 });
  const h = createHistory(base());
  const before = stable(h.project);
  h.execute('project.rename', { name: 'Renamed' });
  const after = stable(h.project);
  assert.notEqual(before, after);
  h.undo();
  assert.equal(stable(h.project), before);
  h.redo();
  assert.equal(stable(h.project), after);
});

test('undo stack is bounded by limit', () => {
  const h = createHistory(base(), { limit: 5 });
  for (let i = 0; i < 12; i += 1) h.execute('marker.add', { frame: i + 1, label: `m${i}` });
  assert.equal(h.undoDepth, 5);
  for (let i = 0; i < 5; i += 1) h.undo();
  assert.equal(h.canUndo, false);
});

test('failed command leaves state untouched', () => {
  const h = createHistory(base());
  const snapshot = JSON.stringify(h.project);
  assert.throws(() => h.execute('track.add', { kind: 'invalid' }), CommandError);
  assert.equal(JSON.stringify(h.project), snapshot);
  assert.equal(h.undoDepth, 0);
});

test('transaction is atomic: any failure rolls back the whole batch', () => {
  const h = createHistory(base());
  const snapshot = JSON.stringify(h.project);
  assert.throws(() => h.transaction([
    { type: 'marker.add', payload: { frame: 10 } },
    { type: 'track.add', payload: { kind: 'bogus' } }
  ]), CommandError);
  assert.equal(JSON.stringify(h.project), snapshot);
  assert.equal(h.project.markers.length, 0);
  assert.equal(h.undoDepth, 0);
});

test('successful transaction undoes as one step', () => {
  const h = createHistory(base());
  h.transaction([
    { type: 'marker.add', payload: { frame: 10, id: 'm10' } },
    { type: 'marker.add', payload: { frame: 20, id: 'm20' } }
  ]);
  assert.equal(h.project.markers.length, 2);
  h.undo();
  assert.equal(h.project.markers.length, 0);
  assert.equal(h.canUndo, false);
});

test('new execution clears the redo stack', () => {
  const h = createHistory(base());
  h.execute('marker.add', { frame: 5 });
  h.undo();
  assert.equal(h.canRedo, true);
  h.execute('marker.add', { frame: 7 });
  assert.equal(h.canRedo, false);
});

test('adjustments command validates ranges', () => {
  const h = createHistory(freshProject());
  h.execute('adjustments.set', { values: { exposure: 0.5, saturation: -0.2 } });
  assert.equal(h.project.adjustments.exposure, 0.5);
  assert.throws(() => h.execute('adjustments.set', { values: { exposure: 99 } }), CommandError);
  assert.throws(() => h.execute('adjustments.set', { values: { unknownKey: 1 } }), CommandError);
});

test('caption commands enforce text bounds and ranges', () => {
  const h = createHistory(freshProject());
  h.execute('caption.add', { text: 'Hello नमस्ते', startFrame: 0, endFrame: 30, id: 'c1' });
  assert.equal(h.project.captions.length, 1);
  assert.throws(() => h.execute('caption.add', { text: 'x', startFrame: 30, endFrame: 10 }), CommandError);
  assert.throws(() => h.execute('caption.add', { text: '   ', startFrame: 0, endFrame: 10 }), CommandError);
  h.execute('caption.update', { captionId: 'c1', text: 'Updated' });
  assert.equal(h.project.captions[0].text, 'Updated');
  h.execute('caption.remove', { captionId: 'c1' });
  assert.equal(h.project.captions.length, 0);
});

test('duplicate command types are rejected at registration', () => {
  assert.throws(() => require('../editor/commands.cjs').register('track.add', { apply: p => p }), /already registered/);
});

test('listeners observe execute/undo/redo', () => {
  const h = createHistory(base());
  const seen = [];
  h.onChange(info => seen.push(info.kind));
  h.execute('marker.add', { frame: 1 });
  h.undo();
  h.redo();
  assert.deepEqual(seen, ['execute', 'undo', 'redo']);
});
