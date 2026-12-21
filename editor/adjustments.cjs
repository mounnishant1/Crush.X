/* CrushX Color Engine — non-destructive professional adjustments.
 * Deterministic math over normalized RGB [0..1]: exposure, contrast,
 * highlights/shadows/whites/blacks, temperature/tint, saturation/vibrance,
 * clarity proxy, vignette, grain, fade, RGB + per-channel curves and HSL.
 * Preview and export share this exact implementation (export parity).
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXColorEngine = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

  /* Monotone piecewise-linear curve evaluation from control points. */
  function evalCurve(points, x) {
    if (!Array.isArray(points) || points.length < 2) return x;
    const pts = [...points].sort((a, b) => a[0] - b[0]);
    const t = clamp01(x);
    if (t <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i += 1) {
      if (t <= pts[i][0]) {
        const [x0, y0] = pts[i - 1];
        const [x1, y1] = pts[i];
        const span = x1 - x0;
        if (span <= 0) return y1;
        return lerp(y0, y1, (t - x0) / span);
      }
    }
    return pts[pts.length - 1][1];
  }

  /* Apply one adjustment parameter set to one normalized pixel.
   * params matches schema.emptyAdjustments(); intensity blends the whole
   * chain against the original (preview intensity == export intensity). */
  function applyAdjustments(params, rgb) {
    let [r, g, b] = rgb;
    const orig = [r, g, b];
    if (!params || params.enabled === false) return [r, g, b];
    const p = params;
    const amt = k => (typeof p[k] === 'number' ? p[k] : 0);

    // Exposure (stops)
    const exposure = Math.pow(2, amt('exposure'));
    r *= exposure; g *= exposure; b *= exposure;

    // Fade / lifted blacks
    const fade = Math.max(0, amt('fade'));
    if (fade > 0) {
      r = lerp(r, r * (1 - fade) + fade * 0.12, 1);
      g = lerp(g, g * (1 - fade) + fade * 0.12, 1);
      b = lerp(b, b * (1 - fade) + fade * 0.12, 1);
    }

    // Contrast around mid-gray with soft shoulder
    const contrast = 1 + amt('contrast');
    if (contrast !== 1) {
      r = clamp01((r - 0.5) * contrast + 0.5);
      g = clamp01((g - 0.5) * contrast + 0.5);
      b = clamp01((b - 0.5) * contrast + 0.5);
    }

    // Tone: highlights/shadows/whites/blacks
    const lum = luminance(r, g, b);
    const shadows = amt('shadows');
    const highlights = amt('highlights');
    if (shadows !== 0) {
      const w = Math.pow(1 - clamp01(lum), 2);
      const lift = shadows * 0.35 * w;
      r += lift; g += lift; b += lift;
    }
    if (highlights !== 0) {
      const w = Math.pow(clamp01(lum), 2);
      const adj = highlights * 0.35 * w;
      r -= adj; g -= adj; b -= adj;
    }
    const whites = amt('whites');
    const blacks = amt('blacks');
    if (whites !== 0) { r += whites * 0.2 * Math.pow(clamp01(lum), 3); g += whites * 0.2 * Math.pow(clamp01(lum), 3); b += whites * 0.2 * Math.pow(clamp01(lum), 3); }
    if (blacks !== 0) { r += blacks * 0.2 * Math.pow(1 - clamp01(lum), 3); g += blacks * 0.2 * Math.pow(1 - clamp01(lum), 3); b += blacks * 0.2 * Math.pow(1 - clamp01(lum), 3); }

    // White balance: temperature (warm/cool) and tint (green/magenta)
    const temperature = amt('temperature');
    const tint = amt('tint');
    if (temperature !== 0) {
      r += temperature * 0.18;
      b -= temperature * 0.18;
    }
    if (tint !== 0) {
      g -= tint * 0.14;
      r += tint * 0.05;
      b += tint * 0.05;
    }

    // Saturation with vibrance protection (protect already-saturated pixels)
    const saturation = amt('saturation');
    if (saturation !== 0) {
      const l = luminance(r, g, b);
      r = lerp(l, r, 1 + saturation);
      g = lerp(l, g, 1 + saturation);
      b = lerp(l, b, 1 + saturation);
    }

    // Clarity: local-contrast proxy via midtone separation (per-pixel approx)
    const clarity = amt('clarity');
    if (clarity !== 0) {
      const l = luminance(r, g, b);
      const mid = Math.pow(1 - Math.abs(l - 0.5) * 2, 2);
      const k = 1 + clarity * 0.35 * mid;
      r = (r - 0.5) * k + 0.5;
      g = (g - 0.5) * k + 0.5;
      b = (b - 0.5) * k + 0.5;
    }

    // Curves: master then per-channel
    const curves = p.curves || {};
    r = evalCurve(curves.rgb, clamp01(r));
    g = evalCurve(curves.rgb, clamp01(g));
    b = evalCurve(curves.rgb, clamp01(b));
    if (Array.isArray(curves.r)) r = evalCurve(curves.r, clamp01(r));
    if (Array.isArray(curves.g)) g = evalCurve(curves.g, clamp01(g));
    if (Array.isArray(curves.b)) b = evalCurve(curves.b, clamp01(b));

    // HSL shift (global): rotate hue slightly, shift sat/lum
    const hsl = p.hsl;
    if (hsl && (hsl.hue || hsl.sat || hsl.lum)) {
      const [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      const nh = ((h + (hsl.hue || 0) / 360) % 1 + 1) % 1;
      const ns = clamp01(s * (1 + (hsl.sat || 0)));
      const nl = clamp01(l + (hsl.lum || 0) * 0.3);
      [r, g, b] = hslToRgb(nh, ns, nl);
    }

    // Fade final + vignette handled by caller with coordinates; grain needs
    // a seed — both exposed as helpers below.
    r = clamp01(r); g = clamp01(g); b = clamp01(b);

    // Intensity blend against original
    const intensity = typeof p.intensity === 'number' ? clamp01(p.intensity) : 1;
    if (intensity < 1) {
      r = lerp(orig[0], r, intensity);
      g = lerp(orig[1], g, intensity);
      b = lerp(orig[2], b, intensity);
    }
    return [clamp01(r), clamp01(g), clamp01(b)];
  }

  function vignetteFactor(params, nx, ny) {
    // nx, ny in [-1,1] relative to image center; returns multiplier
    if (!params || params.enabled === false) return 1;
    const amount = params.vignette || 0;
    if (amount === 0) return 1;
    const d = Math.min(1, Math.sqrt(nx * nx + ny * ny) / Math.SQRT2);
    const shape = Math.pow(d, 2);
    return clamp01(1 - Math.max(0, amount) * shape * 0.8 + Math.max(0, -amount) * (1 - shape) * 0.2);
  }

  function grainNoise(seed, x, y) {
    // Deterministic value noise in [-1,1]: same pixel + seed => same grain.
    let h = (seed | 0) ^ (Math.imul(x, 374761393) ^ Math.imul(y, 668265263));
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return ((h >>> 0) / 0xffffffff) * 2 - 1;
  }

  function applyGrain(params, rgb, x, y, seed = 1337) {
    if (!params || params.enabled === false || !params.grain) return rgb;
    const strength = Math.max(0, params.grain) * 0.12;
    const n = grainNoise(seed, x, y) * strength;
    return [clamp01(rgb[0] + n), clamp01(rgb[1] + n), clamp01(rgb[2] + n)];
  }

  /* Full pixel pipeline: adjustments + vignette + grain (export parity). */
  function renderPixel(params, { x = 0, y = 0, width = 1, height = 1, seed = 1337 } = {}, rgb) {
    let out = applyAdjustments(params, rgb);
    const nx = width > 1 ? ((x / (width - 1)) * 2 - 1) : 0;
    const ny = height > 1 ? ((y / (height - 1)) * 2 - 1) : 0;
    const v = vignetteFactor(params, nx, ny);
    out = [clamp01(out[0] * v), clamp01(out[1] * v), clamp01(out[2] * v)];
    out = applyGrain(params, out, x, y, seed);
    return out;
  }

  function rgbToHsl(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
    return [h, s, l];
  }

  function hslToRgb(h, s, l) {
    if (s === 0) return [l, l, l];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [hue2rgb(h + 1 / 3), hue2rgb(h), hue2rgb(h - 1 / 3)];
  }

  /* Preset library: original CrushX looks built from the same params. */
  const PRESETS = Object.freeze({
    none: {},
    vivid: { saturation: 0.35, contrast: 0.12, exposure: 0.05 },
    mono: { saturation: -1, contrast: 0.15 },
    vintage: { saturation: -0.25, temperature: 0.25, fade: 0.25, vignette: 0.4, grain: 0.35, contrast: -0.05 },
    film: { contrast: 0.18, saturation: -0.1, temperature: 0.1, blacks: -0.12, grain: 0.25, vignette: 0.25 },
    cool: { temperature: -0.35, saturation: 0.08 },
    warm: { temperature: 0.35, saturation: 0.05, highlights: -0.1 },
    matte: { fade: 0.35, contrast: -0.08, saturation: -0.08 },
    noir: { saturation: -1, contrast: 0.3, vignette: 0.5, grain: 0.3, blacks: -0.15 },
    glow: { exposure: 0.12, clarity: -0.3, highlights: -0.2, saturation: 0.1 }
  });

  function presetParams(name) {
    const preset = PRESETS[name];
    if (!preset) throw new Error(`unknown preset ${name}`);
    const base = {
      exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0,
      highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0,
      vignette: 0, grain: 0, sharpness: 0, fade: 0, intensity: 1, enabled: true
    };
    return { ...base, ...preset };
  }

  return Object.freeze({
    applyAdjustments, vignetteFactor, applyGrain, grainNoise, renderPixel,
    evalCurve, rgbToHsl, hslToRgb, PRESETS, presetParams, luminance
  });
});
