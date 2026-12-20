const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../editor/text.cjs');

test('font library declares licensing and scripts', () => {
  assert.ok(T.FONTS.length >= 5);
  for (const f of T.FONTS) {
    assert.ok(f.id && f.family && f.name);
    assert.ok(f.license, `${f.id} needs license`);
    assert.ok(Array.isArray(f.scripts) && f.scripts.length);
  }
  assert.ok(T.fontsForScript('devanagari').length >= 1, 'Hindi script support present');
  assert.throws(() => T.fontById('nope'), T.TextEngineError);
});

test('style validation rejects out-of-range typography', () => {
  const s = T.validateStyle(T.defaultStyle());
  assert.equal(s.align, 'center');
  assert.throws(() => T.validateStyle({ ...T.defaultStyle(), fontSize: 4 }), /8\.\.720/);
  assert.throws(() => T.validateStyle({ ...T.defaultStyle(), align: 'justified' }), /align/);
  assert.throws(() => T.validateStyle({ ...T.defaultStyle(), letterSpacing: -99 }), /letterSpacing/);
  assert.throws(() => T.validateStyle({ ...T.defaultStyle(), lineHeight: 99 }), /lineHeight/);
  assert.throws(() => T.validateStyle({ ...T.defaultStyle(), outline: { color: '#fff', width: 99 } }), /outline/);
});

test('style presets produce valid styles', () => {
  for (const name of Object.keys(T.STYLE_PRESETS)) {
    const style = T.presetStyle(name);
    assert.equal(style.stylePreset, name);
    T.validateStyle(style);
  }
  assert.throws(() => T.presetStyle('nope'));
});

test('wrapping is deterministic and respects max chars', () => {
  const lines = T.wrapText('hello world from the crushx text engine', { maxChars: 12 });
  assert.ok(lines.length >= 3);
  assert.deepEqual(lines, T.wrapText('hello world from the crushx text engine', { maxChars: 12 }));
  assert.deepEqual(T.wrapText('a\n\nb'), ['a', '', 'b']);
  assert.deepEqual(T.wrapText(''), []);
});

test('layout produces stable boxes for preview/export parity', () => {
  const style = T.defaultStyle();
  const a = T.layoutText('Namaste दुनिया', style, { stageWidth: 1080, stageHeight: 1920 });
  const b = T.layoutText('Namaste दुनिया', style, { stageWidth: 1080, stageHeight: 1920 });
  assert.deepEqual(a, b);
  assert.ok(a.lines.length >= 1);
  assert.ok(a.blockHeight > 0 && a.blockWidth > 0);
  assert.match(a.font, /600|700/);
  const left = T.layoutText('x', { ...style, align: 'left' });
  const right = T.layoutText('x', { ...style, align: 'right' });
  assert.ok(left.lines[0].x < right.lines[0].x, 'alignment shifts x');
});

test('curved text path sampling is continuous', () => {
  const style = { ...T.defaultStyle(), curve: { kind: 'arc', radius: 800 } };
  const path = T.samplePath(style, 400);
  assert.ok(path.length >= 8);
  for (let i = 1; i < path.length; i += 1) {
    const d = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    assert.ok(d < 80, `path jump at ${i}: ${d}`);
  }
  const wave = T.samplePath({ ...T.defaultStyle(), curve: { kind: 'wave', amplitude: 20 } }, 400);
  assert.ok(wave.some(p => p.y > 0) && wave.some(p => p.y < 0), 'wave crosses axis');
  assert.equal(T.samplePath(T.defaultStyle(), 400), null);
});

test('word schedule derives from one clock — identical across runs', () => {
  const s1 = T.buildWordSchedule('sync cuts to the beat now', { animation: 'wordByWord', startFrame: 10, durationFrames: 60 });
  const s2 = T.buildWordSchedule('sync cuts to the beat now', { animation: 'wordByWord', startFrame: 10, durationFrames: 60 });
  assert.deepEqual(s1, s2);
  assert.equal(s1.words.length, 6);
  assert.ok(s1.words[0].inFrame <= s1.words[1].inFrame);
  assert.throws(() => T.buildWordSchedule('x', { animation: 'nope' }));
});

test('typewriter char schedule reveals characters over frames', () => {
  const sched = T.buildCharSchedule('abcd', { animation: 'typewriter', startFrame: 0, durationFrames: 40 });
  assert.equal(sched.chars.length, 4);
  assert.equal(T.charStateAt(sched, 0).visibleChars, 1);
  assert.equal(T.charStateAt(sched, 40).visibleChars, 4);
  assert.equal(T.charStateAt(sched, 999).visibleChars, 4);
});

test('karaoke schedule requires real word timings', () => {
  assert.throws(() => T.buildWordSchedule('hi there', { animation: 'karaoke' }), /word-level timings/);
  const sched = T.buildWordSchedule('hi there', {
    animation: 'karaoke',
    wordTimings: [
      { startFrame: 0, endFrame: 10 },
      { startFrame: 10, endFrame: 25 }
    ]
  });
  assert.equal(sched.words.length, 2);
  assert.equal(sched.words[1].inFrame, 10);
});

test('wordStateAt produces bounded animation state', () => {
  const sched = T.buildWordSchedule('one two three', { animation: 'slideUp', startFrame: 0, durationFrames: 40 });
  for (let f = -5; f <= 80; f += 1) {
    const st = T.wordStateAt(sched, f);
    assert.ok(st.opacity >= 0 && st.opacity <= 1, `opacity at ${f}`);
    assert.ok(Number.isFinite(st.offsetY));
  }
  const bounce = T.buildWordSchedule('x', { animation: 'bounce', startFrame: 0, durationFrames: 30 });
  assert.ok(Number.isFinite(T.wordStateAt(bounce, 5).offsetY));
});

test('text payload validation gates command inputs', () => {
  const ok = T.validateTextPayload({ content: 'Hello', style: T.presetStyle('neon'), animation: 'fade' });
  assert.equal(ok.content, 'Hello');
  assert.throws(() => T.validateTextPayload({ content: '' }), /content/);
  assert.throws(() => T.validateTextPayload({ content: 'x'.repeat(5000) }), /4000/);
  assert.throws(() => T.validateTextPayload({ content: 'x', animation: 'nope' }), /animation/);
});
