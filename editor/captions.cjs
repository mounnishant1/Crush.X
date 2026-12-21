/* CrushX Captions Engine — SRT/VTT, word timing, styles and karaoke.
 * Pure text/timing transforms. Speech recognition itself goes through a
 * provider interface (Phase: qualified providers only) — this module never
 * fabricates transcripts; it parses, formats, styles and syncs them.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXCaptionsEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class CaptionsError extends Error {
    constructor(message, code) { super(message); this.name = 'CaptionsError'; this.code = code || 'CAPTIONS_FAILED'; }
  }
  const fail = (m, c) => { throw new CaptionsError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

  /* ---------- provider interface (qualification gate) ---------- */

  /* A provider must declare: id, languages, wordTiming, speakerDiarization,
   * requiresNetwork, qualification: 'qualified'|'evaluating'|'unavailable'.
   * Only 'qualified' providers may be invoked for real transcription. */
  function registerProvider(provider) {
    if (!isObj(provider) || typeof provider.id !== 'string' || typeof provider.transcribe !== 'function')
      fail('provider needs id + transcribe()', 'BAD_PROVIDER');
    if (!Array.isArray(provider.languages) || !provider.languages.length)
      fail('provider needs languages[]', 'NO_LANGS');
    const qual = provider.qualification || 'unavailable';
    if (!['qualified', 'evaluating', 'unavailable'].includes(qual))
      fail('bad qualification status', 'BAD_QUAL');
    return {
      id: provider.id,
      languages: [...provider.languages],
      wordTiming: !!provider.wordTiming,
      speakerDiarization: !!provider.speakerDiarization,
      requiresNetwork: !!provider.requiresNetwork,
      qualification: qual,
      transcribe: provider.transcribe
    };
  }

  async function transcribe(provider, audioDescriptor, { signal = null, language = 'auto' } = {}) {
    if (!provider || provider.qualification !== 'qualified')
      fail(`provider ${provider && provider.id} is not qualified`, 'NOT_QUALIFIED');
    if (signal && signal.aborted) fail('cancelled', 'CANCELLED');
    const result = await provider.transcribe(audioDescriptor, { signal, language });
    if (!isObj(result) || !Array.isArray(result.segments))
      fail('provider returned no segments', 'BAD_RESULT');
    return normalizeTranscript(result);
  }

  function normalizeTranscript(result) {
    const segments = result.segments.filter(s => isObj(s) && typeof s.text === 'string'
      && Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs)
      .map(s => ({
        text: s.text.trim(),
        startMs: s.startMs,
        endMs: s.endMs,
        speaker: typeof s.speaker === 'string' ? s.speaker : null,
        words: Array.isArray(s.words) ? s.words.filter(w => isObj(w) && typeof w.word === 'string'
          && Number.isFinite(w.startMs) && Number.isFinite(w.endMs)).map(w => ({
            word: w.word, startMs: w.startMs, endMs: w.endMs
          })) : []
      })).filter(s => s.text.length);
    return { segments, language: result.language || 'und', provider: result.provider || 'unknown' };
  }

  /* ---------- SRT ---------- */

  function msToSrtTime(ms) {
    if (!Number.isFinite(ms) || ms < 0) fail('bad ms', 'BAD_TIME');
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const milli = Math.floor(ms % 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(milli).padStart(3, '0')}`;
  }

  function srtTimeToMs(str) {
    const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(String(str).trim());
    if (!m) fail(`bad timecode ${str}`, 'BAD_TIMECODE');
    return (+m[1]) * 3600000 + (+m[2]) * 60000 + (+m[3]) * 1000 + (+m[4]);
  }

  function parseSRT(text) {
    if (typeof text !== 'string' || !text.trim()) fail('empty SRT', 'EMPTY');
    const blocks = text.replace(/\r/g, '').trim().split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').filter(l => l.length);
      if (!lines.length) continue;
      let idx = 0;
      if (/^\d+$/.test(lines[0])) idx = 1;
      const timeLine = lines[idx];
      if (!timeLine || !timeLine.includes('-->')) continue;
      const [a, b] = timeLine.split('-->');
      const startMs = srtTimeToMs(a);
      const endMs = srtTimeToMs(b);
      if (!(endMs > startMs)) fail('cue end must follow start', 'BAD_CUE');
      const content = lines.slice(idx + 1).join('\n').trim();
      if (!content) continue;
      cues.push({ id: `cue_${cues.length + 1}`, startMs, endMs, text: content, words: [] });
    }
    if (!cues.length) fail('no cues parsed', 'NO_CUES');
    return cues;
  }

  function formatSRT(cues) {
    if (!Array.isArray(cues) || !cues.length) fail('no cues', 'NO_CUES');
    return cues.map((cue, i) =>
      `${i + 1}\n${msToSrtTime(cue.startMs)} --> ${msToSrtTime(cue.endMs)}\n${cue.text}`
    ).join('\n\n') + '\n';
  }

  /* ---------- VTT ---------- */

  function parseVTT(text) {
    if (typeof text !== 'string' || !/WEBVTT/.test(text)) fail('not a VTT file', 'NOT_VTT');
    const body = text.replace(/\r/g, '').replace(/^WEBVTT.*?\n{2,}/, '');
    const blocks = body.split(/\n{2,}/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').filter(l => l.length);
      if (!lines.length) continue;
      let idx = 0;
      if (/^\d+$/.test(lines[0])) idx = 1;
      const timeLine = lines[idx];
      if (!timeLine || !timeLine.includes('-->')) continue;
      const [a, b] = timeLine.split('-->');
      const startMs = srtTimeToMs(a.trim());
      const endMs = srtTimeToMs(b.trim().split(' ')[0]);
      const content = lines.slice(idx + 1).join('\n').trim();
      if (content && endMs > startMs) cues.push({ id: `cue_${cues.length + 1}`, startMs, endMs, text: content, words: [] });
    }
    if (!cues.length) fail('no cues parsed', 'NO_CUES');
    return cues;
  }

  function formatVTT(cues, { language = 'en' } = {}) {
    if (!Array.isArray(cues) || !cues.length) fail('no cues', 'NO_CUES');
    const header = `WEBVTT\n\nLanguage: ${language}\n\n`;
    return header + cues.map((cue, i) =>
      `${i + 1}\n${msToSrtTime(cue.startMs).replace(',', '.')} --> ${msToSrtTime(cue.endMs).replace(',', '.')}\n${cue.text}`
    ).join('\n\n') + '\n';
  }

  /* ---------- caption document ops ---------- */

  function cuesFromSegments(segments, { fps = 30, maxChars = 42 } = {}) {
    const cues = [];
    for (const seg of segments || []) {
      if (seg.words && seg.words.length) {
        // word-level: pack words into readable cues
        let current = null;
        for (const w of seg.words) {
          if (!current || current.text.length + w.word.length + 1 > maxChars || w.startMs - current.endMs > 600) {
            if (current) cues.push(current);
            current = { id: `cue_${cues.length + 1}`, startMs: w.startMs, endMs: w.endMs, text: w.word, words: [w] };
          } else {
            current.text += ` ${w.word}`;
            current.endMs = w.endMs;
            current.words.push(w);
          }
        }
        if (current) cues.push(current);
      } else {
        cues.push({
          id: `cue_${cues.length + 1}`,
          startMs: seg.startMs,
          endMs: seg.endMs,
          text: seg.text,
          words: []
        });
      }
    }
    void fps;
    if (!cues.length) fail('no cues from segments', 'NO_CUES');
    return cues;
  }

  function cueFrames(cue, fps) {
    return {
      startFrame: Math.max(0, Math.round(cue.startMs / 1000 * fps)),
      endFrame: Math.max(1, Math.round(cue.endMs / 1000 * fps))
    };
  }

  function splitCue(cue, atMs) {
    if (!(atMs > cue.startMs && atMs < cue.endMs)) fail('split must be inside cue', 'BAD_SPLIT');
    const words = cue.words || [];
    const leftWords = words.filter(w => w.startMs < atMs);
    const rightWords = words.filter(w => w.startMs >= atMs);
    const left = { ...cue, id: `${cue.id}a`, endMs: atMs, text: (leftWords.length ? leftWords.map(w => w.word).join(' ') : cue.text).trim() || cue.text, words: leftWords };
    const right = { ...cue, id: `${cue.id}b`, startMs: atMs, text: (rightWords.length ? rightWords.map(w => w.word).join(' ') : cue.text).trim() || cue.text, words: rightWords };
    if (!left.text) left.text = cue.text;
    if (!right.text) right.text = cue.text;
    return [left, right];
  }

  function mergeCues(a, b) {
    if (b.startMs < a.startMs) return mergeCues(b, a);
    return {
      id: a.id,
      startMs: a.startMs,
      endMs: Math.max(a.endMs, b.endMs),
      text: `${a.text} ${b.text}`.trim(),
      words: [...(a.words || []), ...(b.words || [])]
    };
  }

  function editCueText(cue, text) {
    if (typeof text !== 'string' || !text.trim()) fail('empty text', 'EMPTY');
    if (text.length > 500) fail('cue text too long', 'TOO_LONG');
    return { ...cue, text: text.trim() };
  }

  /* Translation goes through a QUALIFIED provider — this builds the request
   * and validates the response; it never invents translations. */
  function buildTranslationRequest(cues, targetLanguage) {
    if (!targetLanguage || typeof targetLanguage !== 'string') fail('target language required', 'NO_LANG');
    if (!Array.isArray(cues) || !cues.length) fail('no cues', 'NO_CUES');
    return { kind: 'translate', targetLanguage: targetLanguage.slice(0, 16), cues: cues.map(c => ({ id: c.id, text: c.text })) };
  }

  function applyTranslationResponse(request, response) {
    if (!isObj(response) || !Array.isArray(response.translations))
      fail('bad translation response', 'BAD_RESPONSE');
    const byId = new Map(response.translations.map(t => [t.id, t]));
    return request.cues.map(c => {
      const t = byId.get(c.id);
      if (!t || typeof t.text !== 'string' || !t.text.trim())
        fail(`missing translation for ${c.id}`, 'INCOMPLETE');
      return { ...c, text: t.text.trim(), translated: true };
    });
  }

  /* ---------- styles ---------- */

  function defaultCaptionStyle() {
    return {
      preset: 'caption',
      fontSize: 42,
      fontWeight: 700,
      color: '#ffffff',
      background: 'rgba(0,0,0,0.62)',
      outline: { color: '#000000', width: 2 },
      align: 'bottom',        // top | center | bottom
      marginPct: 8,
      lineHeight: 1.2,
      karaoke: false,
      karaokeColor: '#ffe45c',
      animated: false,
      animation: 'fade'       // fade | rise | pop
    };
  }

  const CAPTION_PRESETS = Object.freeze({
    caption: {},
    subtitle: { background: null, outline: { color: '#000000', width: 3 }, fontSize: 38, align: 'bottom' },
    karaoke: { karaoke: true, karaokeColor: '#ffe45c', fontSize: 46, fontWeight: 800, outline: { color: '#000000', width: 4 } },
    broadcast: { background: 'rgba(8,8,12,0.85)', fontSize: 36, align: 'bottom', marginPct: 6 },
    social: { fontSize: 48, fontWeight: 800, color: '#ffffff', outline: { color: '#7c5cff', width: 4 }, align: 'center', animated: true, animation: 'pop' }
  });

  function captionStyle(presetName = 'caption') {
    const preset = CAPTION_PRESETS[presetName];
    if (!preset) fail(`unknown caption preset ${presetName}`, 'BAD_PRESET');
    return { ...defaultCaptionStyle(), ...preset, preset: presetName };
  }

  function validateCaptionStyle(style) {
    if (!isObj(style)) fail('style must be object', 'BAD_STYLE');
    const s = { ...defaultCaptionStyle(), ...style };
    if (!(s.fontSize >= 12 && s.fontSize <= 160)) fail('fontSize 12..160', 'BAD_SIZE');
    if (!['top', 'center', 'bottom'].includes(s.align)) fail('bad align', 'BAD_ALIGN');
    if (!(s.marginPct >= 0 && s.marginPct <= 40)) fail('marginPct 0..40', 'BAD_MARGIN');
    if (!['fade', 'rise', 'pop'].includes(s.animation)) fail('bad animation', 'BAD_ANIM');
    return s;
  }

  /* Karaoke highlight: for a playhead ms, which word is active. */
  function karaokeState(cue, ms) {
    const words = cue.words || [];
    if (!words.length) return { activeIndex: -1, progress: clamp01((ms - cue.startMs) / Math.max(1, cue.endMs - cue.startMs)) };
    for (let i = 0; i < words.length; i += 1) {
      if (ms >= words[i].startMs && ms < words[i].endMs) {
        const t = (ms - words[i].startMs) / Math.max(1, words[i].endMs - words[i].startMs);
        return { activeIndex: i, progress: clamp01(t), wordProgress: words.map((w, j) => (j < i ? 1 : j === i ? clamp01(t) : 0)) };
      }
    }
    const last = words[words.length - 1];
    if (ms >= last.endMs) return { activeIndex: -1, progress: 1, wordProgress: words.map(() => 1) };
    return { activeIndex: -1, progress: 0, wordProgress: words.map(() => 0) };
  }

  return Object.freeze({
    CaptionsError,
    registerProvider, transcribe, normalizeTranscript,
    msToSrtTime, srtTimeToMs, parseSRT, formatSRT, parseVTT, formatVTT,
    cuesFromSegments, cueFrames, splitCue, mergeCues, editCueText,
    buildTranslationRequest, applyTranslationResponse,
    defaultCaptionStyle, captionStyle, validateCaptionStyle, CAPTION_PRESETS,
    karaokeState
  });
});
