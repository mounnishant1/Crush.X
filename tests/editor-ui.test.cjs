const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const UI = require('../editor/ui.cjs');
const H = UI.helpers;

test('UI module exposes open/close/is state', () => {
  assert.equal(typeof UI.openEditor, 'function');
  assert.equal(typeof UI.closeEditor, 'function');
  assert.equal(typeof UI.isOpen, 'function');
  assert.equal(UI.isOpen(), false);
});

test('formatTimecode is frame-accurate', () => {
  assert.equal(H.formatTimecode(0, 30), '0:00.00');
  assert.equal(H.formatTimecode(30, 30), '0:01.00');
  assert.equal(H.formatTimecode(45, 30), '0:01.50');
  assert.equal(H.formatTimecode(1800, 30), '1:00.00');
  assert.equal(H.formatTimecode(-5, 30), '0:00.00');
  assert.equal(H.formatTimecode(10, 0), '0:00.00');
});

test('layoutClip maps frames to pixels deterministically', () => {
  assert.deepEqual(H.layoutClip({ startFrame: 30, durationFrames: 60 }, 4), { left: 120, width: 240 });
  assert.deepEqual(H.layoutClip({ startFrame: 0, durationFrames: 1 }, 4), { left: 0, width: 6 });
  assert.deepEqual(H.layoutClip(null, 4), { left: 0, width: 0 });
  assert.deepEqual(H.layoutClip({ startFrame: 0, durationFrames: 10 }, 0), { left: 0, width: 0 });
});

test('frameFromX inverts layoutClip within rounding', () => {
  assert.equal(H.frameFromX(120, 4), 30);
  assert.equal(H.frameFromX(0, 4), 0);
  assert.equal(H.frameFromX(-50, 4), 0);
  assert.equal(H.frameFromX(122, 4), 31);
});

test('clampZoom stays inside sane bounds', () => {
  assert.equal(H.clampZoom(4), 4);
  assert.equal(H.clampZoom(0.001), H.MIN_PX_PER_FRAME);
  assert.equal(H.clampZoom(9999), H.MAX_PX_PER_FRAME);
  assert.equal(H.clampZoom(NaN), 4);
});

test('every supported entry point has a label and initial tracks', () => {
  const entries = ['camera', 'selfie', 'snap', 'story', 'reel', 'feed', 'carousel', 'gallery',
    'chat', 'profile', 'profileCover', 'highlightCover', 'avatar', 'lens', 'liveReplay',
    'callRecording', 'aura', 'draft', 'template', 'published'];
  for (const entry of entries) {
    assert.match(H.entryLabel(entry), /Editor|Studio|Edit/, entry);
    const kinds = H.initialTrackKinds(entry);
    assert.ok(kinds.length >= 1, entry);
    assert.ok(kinds.every(k => ['video', 'audio', 'text', 'voiceover'].includes(k)), `${entry}: ${kinds}`);
  }
  assert.equal(H.entryLabel('unknown-entry'), 'Editor');
  assert.deepEqual(H.initialTrackKinds('callRecording'), ['audio', 'voiceover']);
});

test('planSummaryLines reports honest plan facts', () => {
  const E = require('../editor/export-plan.cjs');
  const plan = E.createPlan({ destination: 'story', durationFrames: 300, fps: 30 });
  const lines = H.planSummaryLines(plan);
  assert.ok(lines.some(l => l.includes('1080×1920')));
  assert.ok(lines.some(l => l.includes('H264')));
  assert.ok(lines.some(l => l.includes('Estimated size')));
  assert.ok(lines.some(l => l.includes('deterministic plan')));
  assert.deepEqual(H.planSummaryLines(null), []);
  // estimation must be labeled as estimate, never as a produced file
  assert.ok(!lines.some(l => /saved|written|exported\b/i.test(l)));
});

test('formatBytes uses real units', () => {
  assert.equal(H.formatBytes(512), '512 B');
  assert.equal(H.formatBytes(2048), '2.0 KB');
  assert.equal(H.formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(H.formatBytes(-1), '—');
});

test('clipColor is deterministic per media and distinct across kinds', () => {
  const a = H.clipColor({ kind: 'media', mediaId: 'm1' });
  const b = H.clipColor({ kind: 'media', mediaId: 'm1' });
  assert.equal(a, b);
  assert.notEqual(H.clipColor({ kind: 'media', mediaId: 'm1' }), H.clipColor({ kind: 'media', mediaId: 'm2' }));
  assert.equal(H.clipColor({ kind: 'text' }), '#7a55b8');
  assert.equal(H.clipColor({ kind: 'audio' }), '#227a5f');
});

test('sanitizeName strips markup and bounds length', () => {
  assert.equal(H.sanitizeName('<script>x</script>'), 'scriptxscript');
  assert.equal(H.sanitizeName(''), 'Untitled');
  assert.ok(H.sanitizeName('a'.repeat(200)).length <= 60);
  assert.equal(H.sanitizeName('My Clip 01'), 'My Clip 01');
});

/* ---------- source contracts ---------- */

const uiSource = fs.readFileSync(path.join(__dirname, '..', 'editor', 'ui.cjs'), 'utf8');
const cssSource = fs.readFileSync(path.join(__dirname, '..', 'editor', 'ui.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const socialSource = fs.readFileSync(path.join(__dirname, '..', 'social-interactions.js'), 'utf8');

test('index.html loads the editor UI shell after the core', () => {
  assert.match(indexHtml, /src="\.\/editor\/schema\.cjs"/);
  assert.match(indexHtml, /src="\.\/editor\/index\.cjs"/);
  assert.match(indexHtml, /src="\.\/editor\/ui\.cjs"/);
  assert.match(indexHtml, /href="\.\/editor\/ui\.css"/);
  assert.ok(indexHtml.indexOf('./editor/index.cjs') < indexHtml.indexOf('./editor/ui.cjs'));
  // existing contract pins stay intact
  assert.ok(indexHtml.indexOf('reels-quality.js') < indexHtml.indexOf('app-improvements.js'));
});

test('media detail offers Edit wired to the unified editor', () => {
  assert.match(socialSource, /data-social-item-edit/);
  assert.match(socialSource, /CrushXEditorUI\.openEditor\('gallery'/);
  assert.match(socialSource, /if\(!found\|\|!window\.CrushXEditorUI\)return;/);
});

test('shell uses accessible names on every control', () => {
  for (const label of ['Close editor', 'Undo', 'Redo', 'Play', 'Save draft locally',
    'Add marker at playhead', 'Import media from this device', 'Add text layer',
    'Split selected clip at playhead', 'Delete selected clip', 'Color and light adjustments',
    'Export plan', 'Toggle advanced tools', 'Playhead scrubber']) {
    assert.ok(uiSource.includes(`aria-label="${label}"`), label);
  }
});

test('no simulated export receipts or fake progress in the UI', () => {
  assert.ok(!/export (complete|successful|finished)/i.test(uiSource), 'no fake export completion');
  assert.ok(!/100%\s*(complete|done)/i.test(uiSource), 'no fake progress');
  assert.ok(!/alert\(|confirm\(/.test(uiSource), 'uses in-shell dialogs, not native alerts');
  // export sheet must state plan-only honestly
  assert.match(uiSource, /Plan only/);
  assert.match(uiSource, /no file is written yet/);
});

test('gestures use explicit pointer ownership and capture', () => {
  assert.match(uiSource, /setPointerCapture/);
  assert.match(uiSource, /pointerdown/);
  assert.match(uiSource, /pointercancel/);
  assert.match(cssSource, /touch-action: none/); // stage + timeline: no accidental scroll
  assert.match(cssSource, /touch-action: manipulation/);
});

test('css enforces 44px targets and safe-area insets', () => {
  assert.match(cssSource, /min-height: 44px/);
  assert.match(cssSource, /min-width: 44px/);
  assert.match(cssSource, /env\(safe-area-inset-top/);
  assert.match(cssSource, /env\(safe-area-inset-bottom/);
  assert.match(cssSource, /prefers-color-scheme: light/);
});

test('unsaved-change protection and draft persistence are real', () => {
  assert.match(uiSource, /Unsaved changes/);
  assert.match(uiSource, /cx-editor-draft:/);
  assert.match(uiSource, /localStorage\.setItem/);
  assert.match(uiSource, /Draft saved on this device/);
});

test('undo/redo keyboard shortcuts and predictive back (Escape) exist', () => {
  assert.match(uiSource, /key === 'Escape'/);
  assert.match(uiSource, /ctrlKey \|\| event\.metaKey\) && event\.key\.toLowerCase\(\) === 'z'/);
  assert.match(uiSource, /event\.shiftKey\) ui\.session\.redo\(\)/);
});

test('editor entry validates unknown entry points', () => {
  assert.throws(() => UI.openEditor('not-a-real-entry'), /unknown entry point/);
});
