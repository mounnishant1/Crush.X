const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../editor/audio.cjs');

const tone = (secs, freq = 220, sr = 8000) =>
  Array.from({ length: Math.floor(secs * sr) }, (_, i) => Math.sin(2 * Math.PI * freq * i / sr) * 0.5);

test('fade envelope: silence edges, unity middle', () => {
  assert.equal(A.fadeGain(0, { fadeInFrames: 10, fadeOutFrames: 10, durationFrames: 100 }), 0);
  assert.equal(A.fadeGain(5, { fadeInFrames: 10, fadeOutFrames: 10, durationFrames: 100 }), 0.5);
  assert.equal(A.fadeGain(50, { fadeInFrames: 10, fadeOutFrames: 10, durationFrames: 100 }), 1);
  assert.equal(A.fadeGain(95, { fadeInFrames: 10, fadeOutFrames: 10, durationFrames: 100 }), 0.5);
  assert.equal(A.fadeGain(100, { fadeInFrames: 10, fadeOutFrames: 10, durationFrames: 100 }), 0);
});

test('crossfade is equal-power', () => {
  const { a, b } = A.crossfadeGains(0.5);
  assert.ok(Math.abs(a - b) < 1e-9);
  assert.ok(Math.abs(a * a + b * b - 1) < 1e-9, 'power sums to 1');
  assert.equal(A.crossfadeGains(0).a, 1);
  assert.equal(A.crossfadeGains(1).b, 1);
});

test('volume automation interpolates keyframes', () => {
  const kf = [{ frame: 0, gain: 0 }, { frame: 20, gain: 1 }];
  assert.equal(A.automationGain(kf, 0), 0);
  assert.equal(A.automationGain(kf, 10), 0.5);
  assert.equal(A.automationGain(kf, 20), 1);
  assert.equal(A.automationGain(kf, 999), 1);
  assert.equal(A.automationGain([], 5), 1);
});

test('ducking attacks and releases over frames', () => {
  let level = 1;
  for (let i = 0; i < 10; i += 1) level = A.duckGain({ active: true, duckAmount: 0.5, attackFrames: 6, level });
  assert.ok(level <= 0.55, `ducked level ${level}`);
  for (let i = 0; i < 30; i += 1) level = A.duckGain({ active: false, duckAmount: 0.5, releaseFrames: 20, level });
  assert.ok(level >= 0.95, `released level ${level}`);
});

test('mix and clip gain preserve alignment', () => {
  const target = new Array(8000).fill(0);
  A.mixInto(target, tone(0.5, 440, 8000), { gain: 0.5, offsetFrames: 0, sampleRate: 8000, fps: 30 });
  assert.ok(Math.abs(target[50]) > 0.01, `sample=${target[50]}`);
  const gained = A.applyClipGain(tone(0.2, 440, 8000), { fadeInFrames: 3, durationFrames: 6, sampleRate: 8000, fps: 30, gain: 1 });
  assert.equal(gained[0], 0, 'fade-in starts silent');
  assert.ok(Math.abs(gained[533]) > 0.02, `faded sample=${gained[533]}`);
  assert.ok(A.peak(gained) <= 0.51);
});

test('meters: peak, rms, loudness, normalization, clipping', () => {
  const pcm = [0.5, -0.5, 0.25, -0.25];
  assert.equal(A.peak(pcm), 0.5);
  assert.ok(Math.abs(A.rms(pcm) - Math.sqrt((0.25 + 0.25 + 0.0625 + 0.0625) / 4)) < 1e-9);
  const loud = A.loudnessLKFS(tone(2, 440, 8000), 8000);
  assert.ok(Number.isFinite(loud) && loud > -70, `loud=${loud}`);
  const clipResult = A.preventClipping([1.5, -1.2], 0.97);
  assert.ok(clipResult.limited);
  assert.ok(A.peak(clipResult.pcm) <= 0.97);
  assert.ok(clipResult.appliedGain < 1);
  const { pcm: norm, gain } = A.normalize([0.1, -0.1], { targetPeak: 0.95 });
  assert.ok(Math.abs(A.peak(norm) - 0.95) < 1e-9);
  assert.ok(gain > 1);
});

test('waveform peaks bucket deterministically', () => {
  const pcm = tone(1, 100, 8000);
  const peaks = A.waveformPeaks(pcm, 64);
  assert.equal(peaks.length, 64);
  assert.deepEqual(peaks, A.waveformPeaks(pcm, 64));
  for (const [lo, hi] of peaks) {
    assert.ok(lo <= hi);
    assert.ok(lo >= -1 && hi <= 1);
  }
  assert.deepEqual(A.waveformPeaks([], 10), []);
});

test('beat detection finds periodic onsets in synthetic hits', () => {
  // click track: 4 Hz impulses over 3 seconds at 8 kHz
  const sr = 8000;
  const pcm = new Array(sr * 3).fill(0);
  for (let t = 0; t < 3; t += 0.25) {
    const start = Math.floor(t * sr);
    for (let i = 0; i < 200 && start + i < pcm.length; i += 1) {
      pcm[start + i] = Math.sin(2 * Math.PI * 800 * i / sr) * (1 - i / 200);
    }
  }
  const { beats } = A.detectBeats(pcm, { sampleRate: sr, threshold: 1.1, minGapFrames: 4 });
  assert.ok(beats.length >= 6, `got ${beats.length} beats`);
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).filter(g => g > 0);
  const median = gaps.sort((x, y) => x - y)[Math.floor(gaps.length / 2)];
  // ~7.5 frames between 4 Hz clicks at 30 fps
  assert.ok(median >= 5 && median <= 11, `median gap ${median}`);
  assert.throws(() => A.detectBeats([0.1, 0.2]), /too short/i);
});

test('playback params enforce honest speed/pitch bounds', () => {
  const p = A.playbackParams({ speed: 2, pitchSemitones: -3, preservePitch: true });
  assert.equal(p.rate, 2);
  assert.ok(Math.abs(p.pitchRatio - Math.pow(2, -3 / 12)) < 1e-12);
  assert.throws(() => A.playbackParams({ speed: 99 }), /speed/);
  assert.throws(() => A.playbackParams({ pitchSemitones: 48 }), /pitch/);
  const tape = A.playbackParams({ speed: 2, preservePitch: false });
  assert.equal(tape.effectivePitchRatio, 2, 'tape mode pitch follows rate');
});

test('attribution requires licensing for library music', () => {
  const rec = A.attributionRecord({ title: 'Sunrise', artist: 'CrushX Studio', license: 'CC0-1.0', source: 'library' });
  assert.equal(rec.license, 'CC0-1.0');
  assert.throws(() => A.attributionRecord({ title: 'x', source: 'library' }), /license/);
  assert.throws(() => A.attributionRecord({ source: 'library' }), /title/);
  const local = A.attributionRecord({ title: 'My take', source: 'local' });
  assert.equal(local.license, null);
});

test('EQ gains map -1..1 to ±12 dB and filter runs', () => {
  const g = A.eqGains({ low: 1, mid: 0, high: -1 });
  assert.ok(g.low > 1.5 && g.high < 0.7);
  assert.throws(() => A.eqGains({ low: 5 }), /eq low/);
  const out = A.applyEQ(tone(0.25, 100, 8000), { low: 1, mid: 0, high: -1, sampleRate: 8000 });
  assert.equal(out.length, 2000);
  for (const sample of out) {
    assert.ok(Number.isFinite(sample), 'finite output');
    assert.ok(sample >= -1.001 && sample <= 1.001, `bounded: ${sample}`);
  }
});
