const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../editor/captions.cjs');

const SAMPLE_SRT = `1
00:00:00,000 --> 00:00:01,500
Hello from CrushX

2
00:00:01,500 --> 00:00:03,250
नमस्ते दुनिया
`;

test('SRT round-trip preserves timing and text exactly', () => {
  const cues = C.parseSRT(SAMPLE_SRT);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues[0].endMs, 1500);
  assert.equal(cues[1].text, 'नमस्ते दुनिया');
  const out = C.formatSRT(cues);
  const back = C.parseSRT(out);
  assert.deepEqual(back.map(c => [c.startMs, c.endMs, c.text]), cues.map(c => [c.startMs, c.endMs, c.text]));
});

test('SRT rejects garbage honestly', () => {
  assert.throws(() => C.parseSRT(''), /empty/);
  assert.throws(() => C.parseSRT('no timings here'), /no cues/);
  assert.throws(() => C.parseSRT('1\n00:00:05,000 --> 00:00:01,000\nbad'), /follow/);
  assert.throws(() => C.srtTimeToMs('bogus'), /timecode/);
});

test('VTT round-trip with language header', () => {
  const cues = C.parseSRT(SAMPLE_SRT);
  const vtt = C.formatVTT(cues, { language: 'hi' });
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /Language: hi/);
  const back = C.parseVTT(vtt);
  assert.equal(back.length, 2);
  assert.equal(back[1].text, 'नमस्ते दुनिया');
  assert.throws(() => C.parseVTT('not vtt'), /not a VTT/);
});

test('provider interface enforces qualification gate', async () => {
  const p = C.registerProvider({
    id: 'test-asr', languages: ['en', 'hi'], wordTiming: true,
    qualification: 'qualified', transcribe: async () => ({ segments: [] })
  });
  assert.equal(p.qualification, 'qualified');
  assert.throws(() => C.registerProvider({ id: 'x' }), /transcribe|languages/);
  assert.throws(() => C.registerProvider({
    id: 'y', languages: ['en'], qualification: 'weird', transcribe: () => {}
  }), /qualification/);
  const unqualified = C.registerProvider({ id: 'z', languages: ['en'], qualification: 'evaluating', transcribe: () => {} });
  await assert.rejects(
    () => C.transcribe(unqualified, {}),
    /not qualified/
  );
});

test('transcribe normalizes and filters provider output', async () => {
  const provider = C.registerProvider({
    id: 'ok', languages: ['en'], qualification: 'qualified',
    transcribe: async () => ({
      language: 'en',
      segments: [
        { text: '  hello  ', startMs: 0, endMs: 900, words: [{ word: 'hello', startMs: 0, endMs: 900 }] },
        { text: '', startMs: 0, endMs: 100 },
        { text: 'bad timing', startMs: 500, endMs: 100 }
      ]
    })
  });
  const result = await C.transcribe(provider, { uri: 'memory://a' });
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].text, 'hello');
  assert.equal(result.segments[0].words.length, 1);

  const aborter = { aborted: true };
  await assert.rejects(() => C.transcribe(provider, {}, { signal: aborter }), /cancelled/);
});

test('segments become cues with word packing', () => {
  const segments = [{
    text: 'one two three four five six',
    startMs: 0, endMs: 4000,
    words: [
      { word: 'one', startMs: 0, endMs: 400 },
      { word: 'two', startMs: 400, endMs: 800 },
      { word: 'three', startMs: 800, endMs: 1300 },
      { word: 'four', startMs: 2000, endMs: 2400 },
      { word: 'five', startMs: 2400, endMs: 2800 },
      { word: 'six', startMs: 2800, endMs: 3300 }
    ]
  }];
  const cues = C.cuesFromSegments(segments, { maxChars: 12 });
  assert.ok(cues.length >= 2, `cues=${cues.length}`);
  // the1.2s silence gap forces a split
  assert.ok(cues.some(c => c.startMs >= 2000));
  const frames = C.cueFrames(cues[0], 30);
  assert.equal(frames.startFrame, 0);
  assert.ok(frames.endFrame > 0);
});

test('cue edit/split/merge are frame-safe', () => {
  const cue = { id: 'c1', startMs: 0, endMs: 2000, text: 'alpha beta gamma', words: [
    { word: 'alpha', startMs: 0, endMs: 700 },
    { word: 'beta', startMs: 700, endMs: 1400 },
    { word: 'gamma', startMs: 1400, endMs: 2000 }
  ] };
  const [left, right] = C.splitCue(cue, 1400);
  assert.equal(left.endMs, 1400);
  assert.equal(right.startMs, 1400);
  assert.ok(left.text.includes('alpha'));
  assert.ok(right.text.includes('gamma'));
  assert.throws(() => C.splitCue(cue, 5000), /inside/);
  const merged = C.mergeCues(left, right);
  assert.equal(merged.startMs, 0);
  assert.equal(merged.endMs, 2000);
  assert.ok(merged.text.includes('beta'));
  const edited = C.editCueText(cue, '   fixed text   ');
  assert.equal(edited.text, 'fixed text');
  assert.throws(() => C.editCueText(cue, '  '), /empty/);
});

test('translation flow requires provider responses — never invents text', () => {
  const cues = C.parseSRT(SAMPLE_SRT);
  const req = C.buildTranslationRequest(cues, 'es');
  assert.equal(req.targetLanguage, 'es');
  const applied = C.applyTranslationResponse(req, {
    translations: [
      { id: cues[0].id, text: 'Hola desde CrushX' },
      { id: cues[1].id, text: 'नमस्ते दुनिया' }
    ]
  });
  assert.equal(applied[0].text, 'Hola desde CrushX');
  assert.throws(() => C.applyTranslationResponse(req, { translations: [{ id: 'missing', text: 'x' }] }), /missing translation/);
  assert.throws(() => C.buildTranslationRequest(cues, ''), /language/);
});

test('caption styles validate and presets differ', () => {
  const base = C.captionStyle('caption');
  C.validateCaptionStyle(base);
  const karaoke = C.captionStyle('karaoke');
  assert.equal(karaoke.karaoke, true);
  const social = C.captionStyle('social');
  assert.equal(social.animated, true);
  assert.throws(() => C.captionStyle('nope'));
  assert.throws(() => C.validateCaptionStyle({ ...base, fontSize: 5 }), /12\.\.160/);
  assert.throws(() => C.validateCaptionStyle({ ...base, align: 'diagonal' }), /align/);
});

test('karaoke state tracks the active word', () => {
  const cue = {
    id: 'k', startMs: 0, endMs: 2000, text: 'a b',
    words: [
      { word: 'a', startMs: 0, endMs: 1000 },
      { word: 'b', startMs: 1000, endMs: 2000 }
    ]
  };
  assert.equal(C.karaokeState(cue, 500).activeIndex, 0);
  assert.equal(C.karaokeState(cue, 1500).activeIndex, 1);
  const done = C.karaokeState(cue, 2500);
  assert.equal(done.activeIndex, -1);
  assert.equal(done.progress, 1);
  const noWords = C.karaokeState({ ...cue, words: [] }, 500);
  assert.equal(noWords.activeIndex, -1);
  assert.ok(noWords.progress > 0 && noWords.progress < 1);
});
