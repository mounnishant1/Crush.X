/* CrushX Effects Engine — one shared effect graph for all editors.
 * Deterministic transition math, blend-mode compositing and procedural
 * pixel effects (glitch, RGB split, bloom, grain, lens distortion,
 * chromatic aberration, light leak) used identically by preview/export.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEffectsEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class EffectError extends Error {
    constructor(message, code) { super(message); this.name = 'EffectError'; this.code = code || 'EFFECT_FAILED'; }
  }
  const fail = (m, c) => { throw new EffectError(m, c); };
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- transitions (clip boundary effects) ---------- */

  const TRANSITIONS = Object.freeze({
    none: { durationFrames: 0 },
    crossfade: { durationFrames: 15 },
    fadeThroughBlack: { durationFrames: 18 },
    zoom: { durationFrames: 18 },
    slideLeft: { durationFrames: 15 },
    slideRight: { durationFrames: 15 },
    maskWipe: { durationFrames: 20 },
    glitch: { durationFrames: 12 },
    rgbSplit: { durationFrames: 12 },
    lightLeak: { durationFrames: 20 },
    blurDissolve: { durationFrames: 18 },
    whipPan: { durationFrames: 10 },
    spinZoom: { durationFrames: 20 }
  });

  function transitionAt(name, progress) {
    const def = TRANSITIONS[name];
    if (!def) fail(`unknown transition ${name}`, 'BAD_TRANSITION');
    const t = clamp01(progress);
    switch (name) {
      case 'none': return { opacityA: 1, opacityB: 0, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'crossfade': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'fadeThroughBlack': {
        const half = t < 0.5 ? t * 2 : (1 - t) * 2;
        return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0, dim: 1 - half };
      }
      case 'zoom': return { opacityA: 1 - t, opacityB: t, scaleA: 1 + t * 0.35, scaleB: 0.7 + t * 0.3, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'slideLeft': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: (1 - t) * -100, offsetXB: t * 100, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'slideRight': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: (1 - t) * 100, offsetXB: t * -100, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'maskWipe': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, wipe: t, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'glitch': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0.6, glitch: Math.sin(t * Math.PI), flash: 0 };
      case 'rgbSplit': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: Math.sin(t * Math.PI), glitch: 0, flash: 0 };
      case 'lightLeak': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: Math.sin(t * Math.PI) * 0.6, leak: t };
      case 'blurDissolve': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: 0, blur: Math.sin(t * Math.PI) * 16, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'whipPan': return { opacityA: 1 - t, opacityB: t, scaleA: 1, scaleB: 1, offsetX: (1 - t) * -140, offsetXB: t * 140, blur: Math.sin(t * Math.PI) * 24, rgbSplit: 0, glitch: 0, flash: 0 };
      case 'spinZoom': return { opacityA: 1 - t, opacityB: t, scaleA: 1 + t * 0.5, scaleB: 1.5 - t * 0.5, rotateA: t * 90, rotateB: -90 + t * 90, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
      default: return { opacityA: 1, opacityB: 0, scaleA: 1, scaleB: 1, offsetX: 0, blur: 0, rgbSplit: 0, glitch: 0, flash: 0 };
    }
  }

  /* ---------- blend modes (real compositing math) ---------- */

  function blend(mode, base, blend_) {
    const [br, bg, bb] = base;
    const [sr, sg, sb] = blend_;
    const soft = (b, s) => (s < 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));
    switch (mode) {
      case 'normal': return [sr, sg, sb];
      case 'multiply': return [br * sr, bg * sg, bb * sb];
      case 'screen': return [1 - (1 - br) * (1 - sr), 1 - (1 - bg) * (1 - sg), 1 - (1 - bb) * (1 - sb)];
      case 'overlay': return [
        br < 0.5 ? 2 * br * sr : 1 - 2 * (1 - br) * (1 - sr),
        bg < 0.5 ? 2 * bg * sg : 1 - 2 * (1 - bg) * (1 - sg),
        bb < 0.5 ? 2 * bb * sb : 1 - 2 * (1 - bb) * (1 - sb)
      ];
      case 'soft-light': return [soft(br, sr), soft(bg, sg), soft(bb, sb)];
      case 'hard-light': return blend('overlay', blend_, base);
      case 'add': return [clamp01(br + sr), clamp01(bg + sg), clamp01(bb + sb)];
      case 'difference': return [Math.abs(br - sr), Math.abs(bg - sg), Math.abs(bb - sb)];
      case 'darken': return [Math.min(br, sr), Math.min(bg, sg), Math.min(bb, sb)];
      case 'lighten': return [Math.max(br, sr), Math.max(bg, sg), Math.max(bb, sb)];
      case 'color-dodge': return [
        sr >= 1 ? 1 : Math.min(1, br / (1 - sr)),
        sg >= 1 ? 1 : Math.min(1, bg / (1 - sg)),
        sb >= 1 ? 1 : Math.min(1, bb / (1 - sb))
      ];
      case 'color-burn': return [
        sr <= 0 ? 0 : 1 - Math.min(1, (1 - br) / sr),
        sg <= 0 ? 0 : 1 - Math.min(1, (1 - bg) / sg),
        sb <= 0 ? 0 : 1 - Math.min(1, (1 - bb) / sb)
      ];
      case 'screen-blend': return blend('screen', base, blend_);
      default: fail(`unknown blend mode ${mode}`, 'BAD_BLEND');
        return base;
    }
  }

  const BLEND_MODES = Object.freeze([
    'normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light',
    'add', 'difference', 'darken', 'lighten', 'color-dodge', 'color-burn'
  ]);

  /* ---------- procedural effects ---------- */

  function hashNoise(seed, x, y) {
    let h = (seed | 0) ^ (Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263));
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return ((h >>> 0) / 0xffffffff) * 2 - 1;
  }

  /* RGB separation: shift R/B channels horizontally by px amount. */
  function rgbSplitPixel(sample, x, y, width, amountPx) {
    if (!amountPx) return sample(x, y);
    const shift = Math.round(amountPx);
    const r = sample(Math.min(width - 1, Math.max(0, x + shift)), y);
    const b = sample(Math.min(width - 1, Math.max(0, x - shift)), y);
    const g = sample(x, y);
    return [r[0], g[1], b[2]];
  }

  /* Glitch: seeded block displacement + scanline darkening. */
  function glitchPixel(sample, x, y, width, height, { intensity = 0, seed = 99, block = 24 } = {}) {
    if (!intensity) return sample(x, y);
    const band = Math.floor(y / block);
    const jitter = hashNoise(seed, band, Math.floor(x / block));
    const shift = jitter > 1 - intensity * 0.6 ? Math.round(jitter * width * 0.08 * intensity) : 0;
    const sx = Math.min(width - 1, Math.max(0, x + shift));
    const px = sample(sx, y);
    const scan = (y % 3 === 0) ? 1 - intensity * 0.25 : 1;
    const tear = jitter > 0.97 - intensity * 0.1 ? 1 - intensity * 0.5 : 1;
    return [clamp01(px[0] * scan * tear), clamp01(px[1] * scan * tear), clamp01(px[2] * scan * tear)];
  }

  /* Lens distortion (barrel/pincushion) via coordinate remap. */
  function lensDistortCoords(x, y, width, height, k) {
    if (!k) return [x, y];
    const nx = (x / width) * 2 - 1;
    const ny = (y / height) * 2 - 1;
    const r2 = nx * nx + ny * ny;
    const f = 1 + k * r2;
    return [((nx * f + 1) / 2) * width, ((ny * f + 1) / 2) * height];
  }

  /* Chromatic aberration: radial per-channel scale difference. */
  function chromaticSample(sample, x, y, width, height, amount) {
    if (!amount) return sample(x, y);
    const [cx, cy] = [width / 2, height / 2];
    const dx = x - cx;
    const dy = y - cy;
    const r = sample(Math.round(cx + dx * (1 + amount)), Math.round(cy + dy * (1 + amount)));
    const b = sample(Math.round(cx + dx * (1 - amount)), Math.round(cy + dy * (1 - amount)));
    const g = sample(x, y);
    return [r[0], g[1], b[2]];
  }

  /* Bloom/glow: threshold + blur approximation (box blur passes). */
  function brightPass(px, threshold = 0.75) {
    const l = 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2];
    if (l <= threshold) return [0, 0, 0];
    const k = (l - threshold) / Math.max(1e-6, 1 - threshold);
    return [px[0] * k, px[1] * k, px[2] * k];
  }

  function boxBlurGrid(grid, width, height, radius, passes = 2) {
    let src = grid;
    for (let pass = 0; pass < passes; pass += 1) {
      const dst = new Array(width * height * 3);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let k = -radius; k <= radius; k += 1) {
            const xx = Math.min(width - 1, Math.max(0, x + k));
            const i = (y * width + xx) * 3;
            r += src[i]; g += src[i + 1]; b += src[i + 2]; n += 1;
          }
          const o = (y * width + x) * 3;
          dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n;
        }
      }
      // vertical pass
      const dst2 = new Array(width * height * 3);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let k = -radius; k <= radius; k += 1) {
            const yy = Math.min(height - 1, Math.max(0, y + k));
            const i = (yy * width + x) * 3;
            r += dst[i]; g += dst[i + 1]; b += dst[i + 2]; n += 1;
          }
          const o = (y * width + x) * 3;
          dst2[o] = r / n; dst2[o + 1] = g / n; dst2[o + 2] = b / n;
        }
      }
      src = dst2;
    }
    return src;
  }

  function bloomCombine(basePx, bloomPx, strength) {
    return [
      clamp01(basePx[0] + bloomPx[0] * strength),
      clamp01(basePx[1] + bloomPx[1] * strength),
      clamp01(basePx[2] + bloomPx[2] * strength)
    ];
  }

  /* Light leak: warm radial streak from a corner. */
  function lightLeak(x, y, width, height, progress) {
    if (!progress) return null;
    const nx = x / width;
    const ny = y / height;
    const d = Math.hypot(1 - nx, ny);
    const falloff = Math.max(0, 1 - d * 1.4);
    const strength = falloff * Math.sin(progress * Math.PI) * 0.7;
    if (strength <= 0) return null;
    return [strength, strength * 0.55, strength * 0.25];
  }

  /* Film grain with stable seed per (frame, pixel). */
  function filmGrain(px, x, y, frame, amount) {
    if (!amount) return px;
    const n = hashNoise(0x9e37 ^ frame, x, y) * amount * 0.14;
    return [clamp01(px[0] + n), clamp01(px[1] + n), clamp01(px[2] + n)];
  }

  /* Speed-based effect envelope: intensity scales with |speed-1|. */
  function speedEffectIntensity(speed, base = 0.5) {
    const s = Math.abs((speed || 1) - 1);
    return clamp01(base * Math.min(1.5, s * 2));
  }

  /* Beat-/audio-reactive envelope: given onset strength 0..1, pulse effect. */
  function reactiveIntensity(onset, base = 0.6, floor = 0.15) {
    return clamp01(floor + base * clamp01(onset));
  }

  /* ---------- effect instances (project-level definitions) ---------- */

  function defaultEffect() {
    return {
      id: null,
      type: null,          // registry key below
      intensity: 1,        // 0..1 user amount
      timing: { startFrame: 0, durationFrames: 60 },
      params: {},
      targetTrackId: null, // null = whole composition
      targetClipId: null
    };
  }

  const EFFECT_TYPES = Object.freeze({
    'blur.gaussian': { params: { radius: 8 } },
    'blur.directional': { params: { radius: 10, angle: 0 } },
    'blur.depth': { params: { near: 0.3, far: 0.8, strength: 1 } },
    'distortion.lens': { params: { k: 0.18 } },
    'distortion.chromatic': { params: { amount: 0.004 } },
    'color.rgbSplit': { params: { amountPx: 3 } },
    'color.glitch': { params: { intensity: 0.5, block: 24 } },
    'color.lightLeak': { params: { progress: 0.5 } },
    'color.grain': { params: { amount: 0.5 } },
    'light.bloom': { params: { threshold: 0.75, strength: 0.6, radius: 3 } },
    'light.glow': { params: { threshold: 0.6, strength: 0.8, radius: 5 } },
    'stylize.vhs': { params: { intensity: 0.5 } },
    'stylize.retro': { params: { intensity: 0.4 } },
    'particles.dust': { params: { density: 0.4, seed: 7 } },
    'depth.motionBlur': { params: { strength: 0.5, angle: 0 } },
    // capability-gated AI effects: only meaningful with a qualified model
    'segmentation.background': { params: {}, capability: 'segmentation' },
    'ai.objectRemoval': { params: {}, capability: 'generativeFill' },
    'ai.relight': { params: { direction: 'auto' }, capability: 'segmentation' }
  });

  function validateEffect(effect) {
    const e = { ...defaultEffect(), ...effect };
    if (!e.type || !EFFECT_TYPES[e.type]) fail(`unknown effect type ${e.type}`, 'BAD_TYPE');
    if (!(e.intensity >= 0 && e.intensity <= 1)) fail('intensity 0..1', 'BAD_INTENSITY');
    if (!Number.isInteger(e.timing.startFrame) || e.timing.startFrame < 0) fail('bad startFrame', 'BAD_FRAME');
    if (!Number.isInteger(e.timing.durationFrames) || e.timing.durationFrames < 1) fail('bad duration', 'BAD_DUR');
    return e;
  }

  function effectActiveAt(effect, frame) {
    const e = validateEffect(effect);
    return frame >= e.timing.startFrame && frame < e.timing.startFrame + e.timing.durationFrames;
  }

  return Object.freeze({
    EffectError,
    TRANSITIONS, BLEND_MODES, EFFECT_TYPES,
    transitionAt, blend,
    hashNoise, rgbSplitPixel, glitchPixel, lensDistortCoords, chromaticSample,
    brightPass, boxBlurGrid, bloomCombine, lightLeak, filmGrain,
    speedEffectIntensity, reactiveIntensity,
    defaultEffect, validateEffect, effectActiveAt
  });
});
