/* CrushX Sticker Engine — sticker registry, placement and motion.
 * Pure data + math: kinds (static/animated/GIF/emoji/avatar/interactive),
 * categories, favorites/recents via injected store, layer masks, sticker
 * keyframes and motion-track sampling — identical in preview and export.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXStickerEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class StickerError extends Error {
    constructor(message, code) { super(message); this.name = 'StickerError'; this.code = code || 'STICKER_FAILED'; }
  }
  const fail = (m, c) => { throw new StickerError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

  const KINDS = Object.freeze(['static', 'animated', 'gif', 'apng', 'emoji', 'avatar', 'image', 'interactive']);
  const INTERACTIVE_TYPES = Object.freeze([
    'location', 'mention', 'hashtag', 'music', 'time', 'poll', 'question',
    'countdown', 'link', 'slider', 'quiz'
  ]);
  const CATEGORIES = Object.freeze(['trending', 'reaction', 'love', 'party', 'travel', 'food', 'sport', 'mood', 'season', 'custom']);

  function defaultSticker() {
    return {
      kind: 'static',
      assetId: null,          // registry id or content-addressed ref
      uri: null,              // for custom/imported stickers
      emoji: null,
      category: 'mood',
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      opacity: 1,
      zIndex: 0,
      timing: { startFrame: 0, durationFrames: 90 },
      animation: 'none',      // none|fade|pop|bounce|pulse|spin|shake
      mask: null,             // {shape:'rect'|'circle'|'heart'|'star', feather}
      keyframes: [],          // [{frame, property:'x'|'y'|'scale'|'rotation'|'opacity', value}]
      motionTrack: null,      // {points:[{frame,x,y}], mode:'position'|'rotation'}
      interactive: null,      // {type, payload} — metadata kept OUT of burned-in pixels
      effects: [],            // ['glow','shadow','outline'] visual treatments
      favorite: false
    };
  }

  function validateSticker(sticker) {
    if (!isObj(sticker)) fail('sticker must be an object', 'BAD_STICKER');
    const s = { ...defaultSticker(), ...sticker };
    if (!KINDS.includes(s.kind)) fail(`unknown sticker kind ${s.kind}`, 'BAD_KIND');
    if (s.kind === 'interactive') {
      if (!s.interactive || !INTERACTIVE_TYPES.includes(s.interactive.type))
        fail('interactive sticker needs a known type', 'BAD_INTERACTIVE');
    } else if (!s.assetId && !s.uri && !s.emoji) {
      fail('sticker needs assetId, uri or emoji', 'NO_ASSET');
    }
    if (s.emoji && typeof s.emoji !== 'string') fail('emoji must be a string', 'BAD_EMOJI');
    if (!CATEGORIES.includes(s.category)) fail(`unknown category ${s.category}`, 'BAD_CATEGORY');
    if (!Number.isInteger(s.timing.startFrame) || s.timing.startFrame < 0) fail('bad timing.startFrame', 'BAD_FRAME');
    if (!Number.isInteger(s.timing.durationFrames) || s.timing.durationFrames < 1) fail('bad timing.durationFrames', 'BAD_DUR');
    if (!(s.opacity >= 0 && s.opacity <= 1)) fail('opacity 0..1', 'BAD_OPACITY');
    if (!Number.isInteger(s.zIndex) || s.zIndex < 0 || s.zIndex > 9999) fail('zIndex 0..9999', 'BAD_Z');
    const anims = ['none', 'fade', 'pop', 'bounce', 'pulse', 'spin', 'shake'];
    if (!anims.includes(s.animation)) fail(`unknown animation ${s.animation}`, 'BAD_ANIM');
    if (s.mask && !['rect', 'circle', 'heart', 'star'].includes(s.mask.shape)) fail('bad mask shape', 'BAD_MASK');
    if (!Array.isArray(s.keyframes)) fail('keyframes must be an array', 'BAD_KF');
    if (s.keyframes.length > 400) fail('too many sticker keyframes', 'LIMIT');
    for (const kf of s.keyframes) {
      if (!isObj(kf) || !Number.isInteger(kf.frame) || kf.frame < 0) fail('bad keyframe', 'BAD_KF');
      if (!['x', 'y', 'scale', 'rotation', 'opacity'].includes(kf.property)) fail('bad keyframe property', 'BAD_KF_PROP');
      if (typeof kf.value !== 'number' || !Number.isFinite(kf.value)) fail('bad keyframe value', 'BAD_KF_VAL');
    }
    if (s.motionTrack) {
      if (!Array.isArray(s.motionTrack.points) || s.motionTrack.points.length < 2) fail('motion track needs >=2 points', 'BAD_TRACK');
      for (const p of s.motionTrack.points) {
        if (!isObj(p) || !Number.isInteger(p.frame) || typeof p.x !== 'number' || typeof p.y !== 'number')
          fail('bad motion point', 'BAD_POINT');
      }
    }
    if (!Array.isArray(s.effects)) fail('effects must be an array', 'BAD_FX');
    return s;
  }

  /* ---------- built-in sticker registry (original assets / emoji) ---------- */

  const REGISTRY = Object.freeze([
    { id: 'st-heart', kind: 'static', emoji: '❤️', category: 'love', name: 'Heart' },
    { id: 'st-sparkle', kind: 'animated', emoji: '✨', category: 'trending', name: 'Sparkle' },
    { id: 'st-fire', kind: 'emoji', emoji: '🔥', category: 'trending', name: 'Fire' },
    { id: 'st-laugh', kind: 'emoji', emoji: '😂', category: 'reaction', name: 'Laugh' },
    { id: 'st-clap', kind: 'emoji', emoji: '👏', category: 'reaction', name: 'Clap' },
    { id: 'st-party', kind: 'animated', emoji: '🎉', category: 'party', name: 'Party' },
    { id: 'st-rocket', kind: 'emoji', emoji: '🚀', category: 'trending', name: 'Rocket' },
    { id: 'st-coffee', kind: 'emoji', emoji: '☕', category: 'food', name: 'Coffee' },
    { id: 'st-pizza', kind: 'emoji', emoji: '🍕', category: 'food', name: 'Pizza' },
    { id: 'st-soccer', kind: 'emoji', emoji: '⚽', category: 'sport', name: 'Soccer' },
    { id: 'st-sun', kind: 'emoji', emoji: '☀️', category: 'season', name: 'Sun' },
    { id: 'st-snow', kind: 'emoji', emoji: '❄️', category: 'season', name: 'Snow' },
    { id: 'st-plane', kind: 'emoji', emoji: '✈️', category: 'travel', name: 'Plane' },
    { id: 'st-beach', kind: 'emoji', emoji: '🏝️', category: 'travel', name: 'Island' },
    { id: 'st-music', kind: 'interactive', category: 'trending', name: 'Music', interactive: { type: 'music', payload: {} } },
    { id: 'st-location', kind: 'interactive', category: 'travel', name: 'Location', interactive: { type: 'location', payload: {} } },
    { id: 'st-poll', kind: 'interactive', category: 'mood', name: 'Poll', interactive: { type: 'poll', payload: { question: '', options: ['', ''] } } },
    { id: 'st-countdown', kind: 'interactive', category: 'trending', name: 'Countdown', interactive: { type: 'countdown', payload: { deadline: 0 } } },
    { id: 'st-mention', kind: 'interactive', category: 'mood', name: 'Mention', interactive: { type: 'mention', payload: { username: '' } } },
    { id: 'st-hashtag', kind: 'interactive', category: 'trending', name: 'Hashtag', interactive: { type: 'hashtag', payload: { tag: '' } } }
  ]);

  function searchStickers({ query = '', category = null, kind = null, limit = 40 } = {}) {
    const q = String(query).toLowerCase().trim();
    return REGISTRY.filter(sticker => {
      if (category && sticker.category !== category) return false;
      if (kind && sticker.kind !== kind) return false;
      if (!q) return true;
      return sticker.name.toLowerCase().includes(q) || (sticker.emoji || '').includes(q) || sticker.id.includes(q);
    }).slice(0, Math.max(1, Math.min(200, limit)));
  }

  /* ---------- favorites / recents via injected store (no global state) ---------- */

  function createStickerPrefs(store) {
    if (!store || typeof store.get !== 'function' || typeof store.set !== 'function')
      fail('store must implement get/set', 'BAD_STORE');
    const read = (key, fallback) => {
      try {
        const raw = store.get(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    };
    const write = (key, value) => store.set(key, JSON.stringify(value));
    return {
      toggleFavorite(assetId) {
        const favs = read('cx-sticker-favorites', []);
        const next = favs.includes(assetId) ? favs.filter(id => id !== assetId) : [...favs, assetId];
        write('cx-sticker-favorites', next);
        return next;
      },
      favorites() { return read('cx-sticker-favorites', []); },
      pushRecent(assetId) {
        const recents = read('cx-sticker-recents', []);
        const next = [assetId, ...recents.filter(id => id !== assetId)].slice(0, 24);
        write('cx-sticker-recents', next);
        return next;
      },
      recents() { return read('cx-sticker-recents', []); }
    };
  }

  /* ---------- placement math ---------- */

  function stickerAt(sticker, frame) {
    const s = validateSticker(sticker);
    if (frame < s.timing.startFrame || frame >= s.timing.startFrame + s.timing.durationFrames) return null;

    // keyframed properties override base transform
    const transform = { ...s.transform };
    let opacity = s.opacity;
    const frames = s.keyframes.map(k => k.frame).sort((a, b) => a - b);
    const props = [...new Set(s.keyframes.map(k => k.property))];
    for (const prop of props) {
      const kfs = s.keyframes.filter(k => k.property === prop).sort((a, b) => a.frame - b.frame);
      let value = kfs[0].value;
      for (let i = 0; i < kfs.length; i += 1) {
        if (frame >= kfs[i].frame) value = kfs[i].value;
        if (i + 1 < kfs.length && frame >= kfs[i].frame && frame < kfs[i + 1].frame) {
          const t = (frame - kfs[i].frame) / Math.max(1, kfs[i + 1].frame - kfs[i].frame);
          value = kfs[i].value + (kfs[i + 1].value - kfs[i].value) * t; // linear interpolation
          break;
        }
      }
      if (prop === 'x') transform.x = value;
      else if (prop === 'y') transform.y = value;
      else if (prop === 'scale') transform.scale = value;
      else if (prop === 'rotation') transform.rotation = value;
      else if (prop === 'opacity') opacity = clamp01(value);
    }
    void frames;

    // motion track: sample position/rotation by frame (linear between points)
    if (s.motionTrack) {
      const pts = [...s.motionTrack.points].sort((a, b) => a.frame - b.frame);
      let p = pts[0];
      for (let i = 1; i < pts.length; i += 1) {
        if (frame <= pts[i].frame) {
          const a = pts[i - 1];
          const b = pts[i];
          const t = (frame - a.frame) / Math.max(1, b.frame - a.frame);
          p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          break;
        }
        p = pts[i];
      }
      transform.x = p.x;
      transform.y = p.y;
    }

    // entrance animation envelope
    const local = frame - s.timing.startFrame;
    if (s.animation === 'fade') opacity *= clamp01(local / 10);
    else if (s.animation === 'pop') {
      const t = clamp01(local / 8);
      transform.scale *= t < 1 ? 0.4 + 0.6 * t + Math.sin(t * Math.PI) * 0.15 : 1;
      opacity *= clamp01(local / 4);
    } else if (s.animation === 'bounce') {
      const t = clamp01(local / 16);
      transform.y += t < 1 ? -Math.abs(Math.sin(t * Math.PI * 2)) * 30 * (1 - t) : 0;
      opacity *= clamp01(t * 2);
    } else if (s.animation === 'pulse') {
      transform.scale *= 1 + 0.06 * Math.sin(local / 4);
    } else if (s.animation === 'spin') {
      transform.rotation += local * 6;
    } else if (s.animation === 'shake') {
      transform.x += Math.sin(local * 2.3) * 4;
      transform.y += Math.cos(local * 1.9) * 4;
    }

    return { transform, opacity, zIndex: s.zIndex, sticker: s, interactive: s.interactive };
  }

  /* list stickers visible at frame with resolved state, sorted by z */
  function resolveStickers(stickers, frame) {
    const out = [];
    for (const sticker of stickers || []) {
      try {
        const state = stickerAt(sticker, frame);
        if (state) out.push(state);
      } catch { /* invalid sticker skipped — validation happens at command time */ }
    }
    out.sort((a, b) => a.zIndex - b.zIndex);
    return out;
  }

  /* Interactive metadata must be carried SEPARATELY from pixels: export
   * burns visuals only; this returns the metadata sidecar for publishing. */
  function interactiveSidecar(stickers) {
    return (stickers || [])
      .filter(s => s && s.kind === 'interactive' && s.interactive)
      .map(s => ({
        stickerId: s.assetId || s.uri || 'interactive',
        type: s.interactive.type,
        payload: s.interactive.payload || {},
        timing: { ...s.timing },
        transform: { ...s.transform }
      }));
  }

  return Object.freeze({
    StickerError,
    KINDS, INTERACTIVE_TYPES, CATEGORIES, REGISTRY,
    defaultSticker, validateSticker, searchStickers, createStickerPrefs,
    stickerAt, resolveStickers, interactiveSidecar
  });
});
