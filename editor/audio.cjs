/* CrushX Audio Engine — mixing math, automation, waveforms and analysis.
 * Pure DSP helpers over PCM float arrays: fades, volume automation,
 * ducking, beat detection (spectral-flux style on provided samples),
 * loudness/peak metering, clipping prevention, attribution records.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXAudioEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class AudioEngineError extends Error {
    constructor(message, code) { super(message); this.name = 'AudioEngineError'; this.code = code || 'AUDIO_FAILED'; }
  }
  const fail = (m, c) => { throw new AudioEngineError(m, c); };
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  /* ---------- envelopes ---------- */

  function fadeGain(position, { fadeInFrames = 0, fadeOutFrames = 0, durationFrames = 1 } = {}) {
    // position: frame within the clip; returns linear gain 0..1
    let g = 1;
    if (fadeInFrames > 0 && position < fadeInFrames) g = Math.min(g, position / fadeInFrames);
    const tail = durationFrames - position;
    if (fadeOutFrames > 0 && tail <= fadeOutFrames) g = Math.min(g, Math.max(0, tail / fadeOutFrames));
    return clamp01(g);
  }

  /* Equal-power crossfade gains at mix position t (0..1). */
  function crossfadeGains(t) {
    const x = clamp01(t);
    return { a: Math.cos((x * Math.PI) / 2), b: Math.sin((x * Math.PI) / 2) };
  }

  /* Volume automation: keyframes [{frame, gain}] with linear interpolation. */
  function automationGain(keyframes, frame) {
    if (!Array.isArray(keyframes) || keyframes.length === 0) return 1;
    const pts = [...keyframes].sort((a, b) => a.frame - b.frame);
    if (frame <= pts[0].frame) return clamp01(pts[0].gain);
    for (let i = 1; i < pts.length; i += 1) {
      if (frame <= pts[i].frame) {
        const a = pts[i - 1];
        const b = pts[i];
        const t = (frame - a.frame) / Math.max(1, b.frame - a.frame);
        return clamp01(a.gain + (b.gain - a.gain) * t);
      }
    }
    return clamp01(pts[pts.length - 1].gain);
  }

  /* Ducking: reduce bed track by duckAmount when sidechain (e.g. voice)
   * is active — returns bed gain for the frame. */
  function duckGain({ active = false, duckAmount = 0.45, attackFrames = 6, releaseFrames = 20, level = 1 } = {}) {
    const target = active ? clamp01(1 - duckAmount) : 1;
    if (Math.abs(level - target) < 1e-9) return target;
    const frames = Math.max(1, active ? attackFrames : releaseFrames);
    const step = clamp01(duckAmount) / frames;
    if (level < target) return Math.min(target, level + step);
    if (level > target) return Math.max(target, level - step);
    return target;
  }

  /* ---------- mixing ---------- */

  function mixInto(target, source, { gain = 1, offsetFrames = 0, sampleRate = 48000, fps = 30 } = {}) {
    if (!Array.isArray(target) || !Array.isArray(source)) fail('PCM must be arrays', 'BAD_PCM');
    const start = Math.round(offsetFrames / fps * sampleRate);
    for (let i = 0; i < source.length; i += 1) {
      const idx = start + i;
      if (idx < 0 || idx >= target.length) continue;
      target[idx] += source[i] * gain;
    }
    return target;
  }

  function applyClipGain(source, { fadeInFrames = 0, fadeOutFrames = 0, durationFrames = null, sampleRate = 48000, fps = 30, gain = 1, automation = null } = {}) {
    if (!Array.isArray(source)) fail('PCM must be an array', 'BAD_PCM');
    const totalFrames = durationFrames == null ? Math.ceil(source.length / sampleRate * fps) : durationFrames;
    const out = new Array(source.length);
    for (let i = 0; i < source.length; i += 1) {
      const frame = Math.floor(i / sampleRate * fps);
      let g = fadeGain(frame, { fadeInFrames, fadeOutFrames, durationFrames: totalFrames }) * gain;
      if (automation) g *= automationGain(automation, frame);
      out[i] = source[i] * g;
    }
    return out;
  }

  /* ---------- meters / loudness ---------- */

  function peak(pcm) {
    let max = 0;
    for (const s of pcm) { const a = Math.abs(s); if (a > max) max = a; }
    return max;
  }

  function rms(pcm) {
    if (!pcm.length) return 0;
    let sum = 0;
    for (const s of pcm) sum += s * s;
    return Math.sqrt(sum / pcm.length);
  }

  /* Integrated loudness estimate (BS.1770-style K-weighting approximated
   * with a high-shelf + RMS over gated blocks). Honest approximation for
   * preview metering — not a certified LUFS meter. */
  function loudnessLKFS(pcm, sampleRate = 48000) {
    if (!pcm.length) return -Infinity;
    // simple one-pole high shelf (K-weighting stand-in)
    let prevIn = 0, prevOut = 0;
    const alpha = Math.exp(-2 * Math.PI * 1681 / sampleRate);
    const weighted = new Array(pcm.length);
    for (let i = 0; i < pcm.length; i += 1) {
      const x = pcm[i];
      const y = alpha * (prevOut + x - prevIn);
      prevIn = x; prevOut = y;
      weighted[i] = y;
    }
    const block = Math.floor(sampleRate * 0.4);
    const step = Math.floor(block / 4);
    const blocks = [];
    for (let start = 0; start + block <= weighted.length; start += step) {
      let sum = 0;
      for (let i = start; i < start + block; i += 1) sum += weighted[i] * weighted[i];
      blocks.push(sum / block);
    }
    if (!blocks.length) return -Infinity;
    const absolute = blocks.map(b => -0.691 + 10 * Math.log10(Math.max(1e-12, b)));
    const active = absolute.filter(l => l > -70);
    if (!active.length) return -Infinity;
    const gate = (active.reduce((a, b) => a + b, 0) / active.length) - 10;
    const gated = active.filter(l => l > gate);
    const final = gated.length ? gated : active;
    return final.reduce((a, b) => a + b, 0) / final.length;
  }

  /* True-peak-ish ceiling limiter: soft-knee clamp preventing clipping. */
  function preventClipping(pcm, ceiling = 0.97) {
    const p = peak(pcm);
    if (p <= ceiling) return { pcm, appliedGain: 1, limited: false };
    const g = ceiling / p;
    return { pcm: pcm.map(s => s * g), appliedGain: g, limited: true };
  }

  function normalize(pcm, { targetPeak = 0.95 } = {}) {
    const p = peak(pcm);
    if (p <= 1e-9) return { pcm, gain: 1 };
    const g = targetPeak / p;
    return { pcm: pcm.map(s => clampSample(s * g)), gain: g };
  }

  const clampSample = s => s < -1 ? -1 : s > 1 ? 1 : s;

  /* ---------- waveforms ---------- */

  /* Peak waveform buckets for rendering: deterministic given PCM. */
  function waveformPeaks(pcm, buckets = 512) {
    if (!Array.isArray(pcm) || !pcm.length) return [];
    const n = Math.max(1, Math.min(buckets, pcm.length));
    const out = new Array(n);
    const per = pcm.length / n;
    for (let i = 0; i < n; i += 1) {
      const start = Math.floor(i * per);
      const end = Math.max(start + 1, Math.floor((i + 1) * per));
      let mn = 1, mx = -1;
      for (let j = start; j < end && j < pcm.length; j += 1) {
        const s = pcm[j];
        if (s < mn) mn = s;
        if (s > mx) mx = s;
      }
      out[i] = mn > mx ? [0, 0] : [mn, mx];
    }
    return out;
  }

  /* ---------- beat detection (honest: operates on real PCM) ---------- */

  /* Spectral-flux onset strength over framed energy; returns strengths per
   * frame plus picked beat frames via adaptive threshold. */
  function detectBeats(pcm, { sampleRate = 48000, fps = 30, frameSize = 1024, threshold = 1.35, minGapFrames = 6 } = {}) {
    if (!Array.isArray(pcm) || pcm.length < frameSize * 2) fail('PCM too short for beat detection', 'TOO_SHORT');
    const hop = Math.floor(frameSize / 2);
    const energies = [];
    for (let start = 0; start + frameSize <= pcm.length; start += hop) {
      let e = 0;
      for (let i = start; i < start + frameSize; i += 1) e += pcm[i] * pcm[i];
      energies.push(Math.sqrt(e / frameSize));
    }
    const flux = [0];
    for (let i = 1; i < energies.length; i += 1) flux.push(Math.max(0, energies[i] - energies[i - 1]));
    const mean = flux.reduce((a, b) => a + b, 0) / Math.max(1, flux.length);
    const sd = Math.sqrt(flux.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, flux.length));
    const cut = mean + threshold * sd;
    const beats = [];
    let last = -Infinity;
    for (let i = 0; i < flux.length; i += 1) {
      if (flux[i] > cut && (i * hop) / sampleRate * fps - last >= minGapFrames) {
        const frame = Math.round((i * hop) / sampleRate * fps);
        beats.push(frame);
        last = frame;
      }
    }
    return { beats, strengths: flux, cut };
  }

  /* ---------- pitch / time ---------- */

  /* Playback params for time-stretch (rate) and pitch shift (semitones).
   * Real resampling happens in the audio pipeline; these are the validated
   * parameters shared by preview and export. */
  function playbackParams({ speed = 1, pitchSemitones = 0, preservePitch = true } = {}) {
    if (!(speed >= 0.25 && speed <= 4)) fail('speed must be 0.25..4', 'BAD_SPEED');
    if (!(pitchSemitones >= -12 && pitchSemitones <= 12)) fail('pitch ±12 semitones', 'BAD_PITCH');
    return {
      rate: speed,
      pitchRatio: Math.pow(2, pitchSemitones / 12),
      preservePitch,
      // when preservePitch is false, pitch follows rate (tape style)
      effectivePitchRatio: preservePitch ? Math.pow(2, pitchSemitones / 12) : speed
    };
  }

  /* ---------- attribution ---------- */

  function attributionRecord({ trackId, title, artist, license, source = 'library', url = null } = {}) {
    if (!title || typeof title !== 'string') fail('attribution needs a title', 'NO_TITLE');
    if (source === 'library' && !license) fail('library tracks require a license field', 'NO_LICENSE');
    return {
      trackId: trackId || null,
      title: title.slice(0, 200),
      artist: (artist || 'Unknown').slice(0, 200),
      license: license || null,
      source,
      url,
      recordedAt: null // filled by caller clock
    };
  }

  /* ---------- EQ (3-band biquad-ish shelving via simple filters) ---------- */

  function eqGains({ low = 0, mid = 0, high = 0 } = {}) {
    for (const [k, v] of Object.entries({ low, mid, high })) {
      if (!(v >= -1 && v <= 1)) fail(`eq ${k} must be -1..1`, 'BAD_EQ');
    }
    const db = v => v * 12;              // -1..1 maps to ±12 dB
    return {
      low: Math.pow(10, db(low) / 20),
      mid: Math.pow(10, db(mid) / 20),
      high: Math.pow(10, db(high) / 20)
    };
  }

  /* Simple one-pole low/high split for the 3-band EQ. */
  function applyEQ(pcm, { low = 0, mid = 0, high = 0, sampleRate = 48000 } = {}) {
    const gains = eqGains({ low, mid, high });
    const out = new Array(pcm.length);
    const splitLow = Math.exp(-2 * Math.PI * 220 / sampleRate);
    const splitHigh = Math.exp(-2 * Math.PI * 4200 / sampleRate);
    let lp = 0, hp = 0;
    for (let i = 0; i < pcm.length; i += 1) {
      const x = pcm[i];
      lp = lp + (1 - splitLow) * (x - lp);
      hp = hp + (1 - splitHigh) * (x - hp);
      const midBand = x - lp - hp;
      out[i] = clampSample(lp * gains.low + midBand * gains.mid + hp * gains.high);
    }
    return out;
  }

  return Object.freeze({
    AudioEngineError,
    fadeGain, crossfadeGains, automationGain, duckGain,
    mixInto, applyClipGain,
    peak, rms, loudnessLKFS, preventClipping, normalize,
    waveformPeaks, detectBeats,
    playbackParams, attributionRecord,
    eqGains, applyEQ
  });
});
