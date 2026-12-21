/* CrushX Text Engine — typography, styles and animated typography.
 * Pure layout/style math shared by preview and export: font library
 * metadata, alignment/spacing, outlines/shadows/gradients, curved text
 * sampling, per-word/per-character animation timing (kinetic + karaoke).
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXTextEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class TextEngineError extends Error {
    constructor(message, code) { super(message); this.name = 'TextEngineError'; this.code = code || 'TEXT_FAILED'; }
  }
  const fail = (m, c) => { throw new TextEngineError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ---------- font library (metadata only — licensing recorded per face) ---------- */
  const FONTS = Object.freeze([
    { id: 'system-sans', family: 'system-ui, sans-serif', name: 'System Sans', weights: [300, 400, 600, 700, 800], variable: false, scripts: ['latin', 'devanagari', 'arabic', 'cyrillic'], license: 'system', rtl: true },
    { id: 'system-serif', family: 'Georgia, serif', name: 'System Serif', weights: [400, 700], variable: false, scripts: ['latin', 'cyrillic'], license: 'system', rtl: true },
    { id: 'system-mono', family: 'ui-monospace, monospace', name: 'System Mono', weights: [400, 700], variable: false, scripts: ['latin'], license: 'system', rtl: false },
    { id: 'display-impact', family: 'Impact, sans-serif', name: 'Display', weights: [400, 900], variable: false, scripts: ['latin'], license: 'system', rtl: false },
    { id: 'script-hand', family: 'cursive', name: 'Handwritten', weights: [400, 600], variable: false, scripts: ['latin'], license: 'system', rtl: false },
    { id: 'variable-sans', family: "'Variable Sans', system-ui", name: 'Variable Sans', weights: [100, 900], variable: true, axis: ['wght', 'wdth'], scripts: ['latin', 'devanagari'], license: 'OFL-1.1', rtl: true }
  ]);

  function fontById(id) {
    const font = FONTS.find(f => f.id === id);
    if (!font) fail(`unknown font ${id}`, 'BAD_FONT');
    return font;
  }

  function fontsForScript(script) {
    return FONTS.filter(f => f.scripts.includes(script || 'latin'));
  }

  /* ---------- text style ---------- */

  function defaultStyle() {
    return {
      fontFamily: 'system-sans',
      fontWeight: 700,
      fontSize: 64,
      italic: false,
      underline: false,
      strikethrough: false,
      align: 'center',            // left | center | right
      letterSpacing: 0,            // px at reference height
      lineHeight: 1.25,
      wrapWidth: 0,                // 0 = auto (stage width * 0.86)
      color: '#ffffff',
      background: null,            // {color, radius, paddingX, paddingY}
      outline: null,               // {color, width}
      shadow: null,                // {color, blur, offsetX, offsetY}
      gradient: null,              // {from, to, angleDeg} replaces color when set
      curve: null,                 // {radius, kind:'arc'|'wave', amplitude}
      perspective: 0,              // degrees of rotateX for text tilt
      mask: null,                  // {shape:'rect'|'circle'|'custom-path', invert}
      rtl: false,
      stylePreset: null
    };
  }

  const STYLE_PRESETS = Object.freeze({
    plain: {},
    headline: { fontWeight: 800, fontSize: 96, letterSpacing: -1, lineHeight: 1.05, outline: { color: '#000000', width: 3 } },
    caption: { fontWeight: 600, fontSize: 44, background: { color: 'rgba(0,0,0,0.65)', radius: 10, paddingX: 16, paddingY: 8 }, color: '#ffffff' },
    karaoke: { fontWeight: 800, fontSize: 56, color: '#ffe45c', outline: { color: '#000000', width: 4 }, shadow: { color: 'rgba(0,0,0,0.6)', blur: 8, offsetX: 0, offsetY: 3 } },
    neon: { fontWeight: 700, fontSize: 72, color: '#eafcff', outline: { color: '#22d3ee', width: 2 }, shadow: { color: '#22d3ee', blur: 24, offsetX: 0, offsetY: 0 } },
    gradientPop: { fontWeight: 800, fontSize: 80, gradient: { from: '#ff4d8d', to: '#7c5cff', angleDeg: 90 }, shadow: { color: 'rgba(0,0,0,0.45)', blur: 12, offsetX: 0, offsetY: 4 } },
    vintage: { fontFamily: 'system-serif', fontWeight: 400, fontSize: 60, italic: true, color: '#f5e6c8', shadow: { color: 'rgba(40,20,0,0.55)', blur: 10, offsetX: 2, offsetY: 3 } },
    outlineOnly: { fontWeight: 900, fontSize: 88, color: 'rgba(0,0,0,0)', outline: { color: '#ffffff', width: 4 } }
  });

  function presetStyle(name) {
    const preset = STYLE_PRESETS[name];
    if (!preset) fail(`unknown style preset ${name}`, 'BAD_PRESET');
    return { ...defaultStyle(), ...preset, stylePreset: name };
  }

  function validateStyle(style) {
    if (!isObj(style)) fail('style must be an object', 'BAD_STYLE');
    const s = { ...defaultStyle(), ...style };
    fontById(s.fontFamily);
    if (!['left', 'center', 'right'].includes(s.align)) fail('bad align', 'BAD_ALIGN');
    if (!(s.fontSize >= 8 && s.fontSize <= 720)) fail('fontSize must be 8..720', 'BAD_SIZE');
    if (!(s.fontWeight >= 100 && s.fontWeight <= 900)) fail('fontWeight 100..900', 'BAD_WEIGHT');
    if (!Number.isFinite(s.letterSpacing) || s.letterSpacing < -40 || s.letterSpacing > 80) fail('letterSpacing -40..80', 'BAD_TRACKING');
    if (!(s.lineHeight >= 0.6 && s.lineHeight <= 3)) fail('lineHeight 0.6..3', 'BAD_LEADING');
    if (s.outline && (!(s.outline.width >= 0 && s.outline.width <= 40) || typeof s.outline.color !== 'string'))
      fail('bad outline', 'BAD_OUTLINE');
    if (s.shadow && (typeof s.shadow.color !== 'string' || !(s.shadow.blur >= 0 && s.shadow.blur <= 120)))
      fail('bad shadow', 'BAD_SHADOW');
    if (s.gradient && (typeof s.gradient.from !== 'string' || typeof s.gradient.to !== 'string'))
      fail('bad gradient', 'BAD_GRADIENT');
    if (s.background && typeof s.background.color !== 'string') fail('bad background', 'BAD_BG');
    if (s.curve && !['arc', 'wave'].includes(s.curve.kind)) fail('bad curve kind', 'BAD_CURVE');
    if (s.perspective && (!(s.perspective >= -80 && s.perspective <= 80))) fail('perspective -80..80', 'BAD_PERSPECTIVE');
    return s;
  }

  /* ---------- layout ---------- */

  function wrapText(content, { maxChars = 18 } = {}) {
    const text = String(content ?? '');
    if (!text) return [];
    const lines = [];
    for (const paragraph of text.split('\n')) {
      if (!paragraph) { lines.push(''); continue; }
      const words = paragraph.split(/\s+/);
      let line = '';
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (candidate.length > maxChars && line) {
          lines.push(line);
          line = word;
        } else {
          line = candidate;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  /* Measure without a DOM: monospace-ish estimate scaled by weight/size.
   * Deterministic — the same inputs give the same box for preview and export. */
  function measureLine(line, style) {
    const weightFactor = style.fontWeight >= 700 ? 0.58 : 0.52;
    const italicFactor = style.italic ? 1.04 : 1;
    const width = String(line).length * style.fontSize * weightFactor * italicFactor
      + Math.max(0, String(line).length - 1) * style.letterSpacing;
    const height = style.fontSize * style.lineHeight;
    return { width: Math.max(0, Math.round(width * 100) / 100), height: Math.round(height * 100) / 100 };
  }

  function layoutText(content, style, { stageWidth = 1080, stageHeight = 1920 } = {}) {
    const s = validateStyle(style);
    const wrapWidth = s.wrapWidth > 0 ? s.wrapWidth : stageWidth * 0.86;
    const maxChars = Math.max(4, Math.floor(wrapWidth / Math.max(4, s.fontSize * 0.55)));
    const lines = wrapText(content, { maxChars });
    const widths = lines.map(line => measureLine(line, s));
    const blockWidth = widths.reduce((m, w) => Math.max(m, w.width), 0);
    const blockHeight = widths.reduce((h, w) => h + w.height, 0);
    // position: centered by default, y = 50% of stage (schema transform offsets apply on top)
    let y = stageHeight / 2 - blockHeight / 2;
    const placed = lines.map((line, i) => {
      const w = widths[i];
      let x;
      if (s.align === 'left') x = (stageWidth - wrapWidth) / 2;
      else if (s.align === 'right') x = (stageWidth + wrapWidth) / 2 - w.width;
      else x = stageWidth / 2 - w.width / 2;
      const item = { text: line, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, width: w.width, height: w.height };
      y += w.height;
      return item;
    });
    return {
      lines: placed,
      blockWidth: Math.round(blockWidth * 100) / 100,
      blockHeight: Math.round(blockHeight * 100) / 100,
      font: cssFont(s),
      wrapWidth
    };
  }

  function cssFont(style) {
    const font = fontById(style.fontFamily);
    return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${style.fontSize}px ${font.family}`;
  }

  /* ---------- curved text / text on path ---------- */

  function samplePath(style, width) {
    const curve = style.curve;
    if (!curve) return null;
    const radius = Math.max(1, curve.radius || width);
    const samples = [];
    const steps = Math.max(8, Math.min(180, Math.round(width / 6)));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      if (curve.kind === 'wave') {
        const amp = curve.amplitude != null ? curve.amplitude : style.fontSize * 0.35;
        samples.push({ t, x: t * width, y: Math.sin(t * Math.PI * 2) * amp, angle: Math.cos(t * Math.PI * 2) * amp * 0.02 });
      } else {
        // arc: chord along width with the given radius
        const half = width / 2;
        const theta = 2 * Math.asin(clamp(half / radius, -1, 1));
        const a = -theta / 2 + t * theta;
        const x = radius * Math.sin(a);
        const y = radius * (Math.cos(a) - Math.cos(theta / 2));
        const angle = a;
        samples.push({ t, x: x + half, y: -y, angle });
      }
    }
    return samples;
  }

  /* ---------- animated typography ---------- */

  const ANIMATIONS = Object.freeze({
    none: { durationFrames: 0, per: 'clip' },
    fade: { durationFrames: 15, per: 'clip' },
    typewriter: { durationFrames: 30, per: 'char' },
    wordByWord: { durationFrames: 30, per: 'word' },
    karaoke: { durationFrames: 0, per: 'word' },   // follows word timings
    slideUp: { durationFrames: 18, per: 'word' },
    bounce: { durationFrames: 24, per: 'word' },
    blurReveal: { durationFrames: 18, per: 'clip' },
    neonPulse: { durationFrames: 30, per: 'clip', loop: true },
    shake: { durationFrames: 12, per: 'clip', loop: true },
    kineticRotate: { durationFrames: 24, per: 'char' }
  });

  function tokenizeWords(content) {
    const out = [];
    let index = 0;
    for (const raw of String(content ?? '').split(/(\s+)/)) {
      if (!raw) continue;
      if (/^\s+$/.test(raw)) { index += raw.length; continue; }
      out.push({ word: raw, charStart: index, charEnd: index + raw.length });
      index += raw.length;
    }
    return out;
  }

  /* Word-level animation schedule: identical timing in preview and export
   * because it is derived purely from frames (one clock). */
  function buildWordSchedule(content, { animation = 'wordByWord', startFrame = 0, durationFrames = 90, wordTimings = null } = {}) {
    const def = ANIMATIONS[animation];
    if (!def) fail(`unknown animation ${animation}`, 'BAD_ANIM');
    const words = tokenizeWords(content);
    if (!words.length) return { animation, words: [], per: def.per };
    const schedule = words.map((w, i) => {
      if (animation === 'karaoke') {
        const timing = wordTimings && wordTimings[i];
        if (!timing) fail('karaoke requires word-level timings', 'NEED_TIMINGS');
        return { ...w, inFrame: Math.max(0, timing.startFrame), outFrame: Math.max(timing.startFrame + 1, timing.endFrame) };
      }
      const perWord = def.durationFrames > 0 ? Math.max(1, Math.floor(def.durationFrames / words.length)) : 0;
      const inFrame = startFrame + i * perWord;
      return {
        ...w,
        inFrame,
        outFrame: def.loop ? startFrame + durationFrames : startFrame + durationFrames,
        charIn: def.per === 'char' ? inFrame : null
      };
    });
    return { animation, per: def.per, loop: !!def.loop, words: schedule };
  }

  /* Character schedule for typewriter / kinetic effects. */
  function buildCharSchedule(content, { animation = 'typewriter', startFrame = 0, durationFrames = 30 } = {}) {
    const def = ANIMATIONS[animation];
    if (!def) fail(`unknown animation ${animation}`, 'BAD_ANIM');
    const chars = String(content ?? '').split('');
    const per = chars.length ? Math.max(1, Math.floor(durationFrames / chars.length)) : 0;
    return {
      animation,
      chars: chars.map((ch, i) => ({
        ch,
        index: i,
        inFrame: startFrame + i * per,
        outFrame: startFrame + durationFrames
      }))
    };
  }

  /* Resolve a word's animation opacity/offset for a given playhead frame —
   * the single source used by both the preview renderer and the exporter. */
  function wordStateAt(schedule, frame) {
    if (!schedule || !schedule.words) return { opacity: 1, offsetX: 0, offsetY: 0, blur: 0, scale: 1, angle: 0 };
    const out = { opacity: 1, offsetX: 0, offsetY: 0, blur: 0, scale: 1, angle: 0 };
    const anim = schedule.animation;
    let visible = 0;
    for (const w of schedule.words) {
      if (frame >= w.inFrame) visible += 1;
    }
    void visible;
    for (const w of schedule.words) {
      if (frame < w.inFrame) continue;
      const local = anim === 'karaoke' ? (frame < w.outFrame ? 0 : 1) : frame - w.inFrame;
      if (anim === 'fade') out.opacity = clamp(local / 15, 0, 1);
      else if (anim === 'blurReveal') { out.opacity = clamp(local / 18, 0, 1); out.blur = (1 - clamp(local / 18, 0, 1)) * 12; }
      else if (anim === 'slideUp') { out.opacity = clamp(local / 12, 0, 1); out.offsetY = (1 - clamp(local / 12, 0, 1)) * 24; }
      else if (anim === 'bounce') {
        const t = clamp(local / 24, 0, 1);
        out.opacity = clamp(t * 2, 0, 1);
        out.offsetY = t < 1 ? Math.abs(Math.sin(t * Math.PI * 2)) * (1 - t) * 40 : 0;
      } else if (anim === 'neonPulse') out.opacity = 0.72 + 0.28 * Math.abs(Math.sin((frame / (schedule.words.length + 1)) + local / 8));
      else if (anim === 'shake') { out.offsetX = Math.sin(local * 2.1) * 3; out.offsetY = Math.cos(local * 1.7) * 3; }
      else if (anim === 'kineticRotate') out.angle = clamp(local / 24, 0, 1) * 360;
      else if (anim === 'karaoke') out.opacity = 1;
    }
    // typewriter handled by char schedule; clip-level opacity untouched here
    if (anim === 'typewriter') out.opacity = 1;
    return out;
  }

  function charStateAt(charSchedule, frame) {
    if (!charSchedule) return { visibleChars: Infinity };
    let count = 0;
    for (const c of charSchedule.chars) if (frame >= c.inFrame) count += 1;
    return { visibleChars: count };
  }

  /* ---------- helpers for command validation ---------- */

  function validateTextPayload(text) {
    if (!isObj(text)) fail('text payload must be an object', 'BAD_TEXT');
    if (typeof text.content !== 'string' || !text.content.length) fail('content required', 'NO_CONTENT');
    if (text.content.length > 4000) fail('content exceeds 4000 chars', 'TOO_LONG');
    const style = validateStyle(text.style || defaultStyle());
    const animation = text.animation || 'none';
    if (!ANIMATIONS[animation]) fail(`unknown animation ${animation}`, 'BAD_ANIM');
    return { content: text.content, style, animation, startFrame: Number.isInteger(text.startFrame) ? Math.max(0, text.startFrame) : 0 };
  }

  return Object.freeze({
    TextEngineError,
    FONTS, STYLE_PRESETS, ANIMATIONS,
    fontById, fontsForScript,
    defaultStyle, presetStyle, validateStyle, validateTextPayload,
    wrapText, measureLine, layoutText, cssFont, samplePath,
    tokenizeWords, buildWordSchedule, buildCharSchedule, wordStateAt, charStateAt
  });
});
