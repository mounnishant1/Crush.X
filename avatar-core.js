/* Crush.X Avatar Core — parametric 3D avatar model, mesh generation,
 * expression mapping, presets, account-scoped persistence and GLB export.
 *
 * Pure functions: runs in the browser and under Node tests. No network calls,
 * no camera access and no biometric storage. Face samples are transient inputs
 * that only ever produce in-memory expression weights.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXAvatarCore = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const SCHEMA_VERSION = 1;
  const MAX_IMPORT_BYTES = 64 * 1024;
  const HISTORY_LIMIT = 50;
  const PRESET_LIMIT = 20;

  /* ------------------------------------------------------------------ *
   * Small math helpers
   * ------------------------------------------------------------------ */
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const num = (v, dflt) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
  const smooth = (edge0, edge1, x) => {
    const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const gauss = (x, mean, sigma) => Math.exp(-((x - mean) * (x - mean)) / (2 * sigma * sigma));
  const hexToRgb = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return [1, 0.8, 0.7];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const mixRgb = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

  /* ------------------------------------------------------------------ *
   * Catalogs
   * ------------------------------------------------------------------ */
  const SKIN_TONES = Object.freeze([
    '#f9dcc8', '#f3c9a8', '#eab98f', '#dca878', '#c98c5e',
    '#b4764a', '#96603b', '#7a4c2f', '#5f3b24', '#4a2e1c'
  ]);
  const HAIR_COLORS = Object.freeze([
    '#14100d', '#2b1d12', '#4a2f1b', '#6b4423', '#8a5a2b',
    '#b5793a', '#d9a441', '#e6c66f', '#a63d2f', '#7d3c98',
    '#2e86c1', '#e91e63', '#f5f5f5', '#9e9e9e'
  ]);
  const EYE_COLORS = Object.freeze(['#3b2f2f', '#5b3a1e', '#2e6b4f', '#3a6ea5', '#6b4fa0', '#7a7a7a']);
  const FACE_SHAPES = Object.freeze(['oval', 'round', 'square', 'heart', 'oblong']);
  const HAIR_STYLES = Object.freeze(['none', 'buzz', 'short', 'long', 'ponytail', 'bun']);
  const FACIAL_HAIR = Object.freeze(['none', 'stubble', 'beard', 'mustache']);
  const TOPS = Object.freeze(['tee', 'hoodie', 'jacket', 'dress']);
  const BOTTOMS = Object.freeze(['jeans', 'shorts', 'skirt']);
  const SHOES = Object.freeze(['sneakers', 'boots', 'heels']);
  const ACCESSORIES = Object.freeze(['glasses', 'hat', 'earrings', 'necklace', 'bag']);
  const OUTFIT_PRESETS = Object.freeze({
    casual:   { top: 'tee',     bottom: 'jeans',   shoes: 'sneakers', topColor: '#e8e8e8', bottomColor: '#3f5e8c', shoeColor: '#f5f5f5' },
    street:   { top: 'hoodie',  bottom: 'jeans',   shoes: 'sneakers', topColor: '#454545', bottomColor: '#2c3e50', shoeColor: '#e74c3c' },
    formal:   { top: 'jacket',  bottom: 'jeans',   shoes: 'boots',    topColor: '#2c3e50', bottomColor: '#1a252f', shoeColor: '#3e2723' },
    summer:   { top: 'tee',     bottom: 'shorts',  shoes: 'sneakers', topColor: '#ffd166', bottomColor: '#ef8354', shoeColor: '#ffffff' },
    party:    { top: 'dress',   bottom: 'skirt',   shoes: 'heels',    topColor: '#9b59b6', bottomColor: '#8e44ad', shoeColor: '#f1c40f' },
    sporty:   { top: 'tee',     bottom: 'shorts',  shoes: 'sneakers', topColor: '#1abc9c', bottomColor: '#16a085', shoeColor: '#ecf0f1' }
  });

  /* ------------------------------------------------------------------ *
   * Avatar definition: validation and sanitizing
   * ------------------------------------------------------------------ */
  function defaultAvatar() {
    return {
      version: SCHEMA_VERSION,
      name: 'My Avatar',
      face: { shape: 'oval', width: 0.5, jaw: 0.5, chin: 0.5, cheekbone: 0.5, forehead: 0.5 },
      skin: { tone: '#eab98f' },
      eyes: { size: 0.5, spacing: 0.5, tilt: 0.5, color: '#3b2f2f', browThickness: 0.5, browHeight: 0.5, browColor: '#2b1d12' },
      lips: { fullness: 0.5, width: 0.5, color: '#c97070' },
      nose: { length: 0.5, width: 0.5, bridge: 0.5 },
      ears: { size: 0.5, protrusion: 0.5 },
      hair: { style: 'short', color: '#2b1d12' },
      facialHair: { style: 'none', color: '#2b1d12' },
      body: { height: 0.5, shoulders: 0.5, weight: 0.5 },
      outfit: { preset: 'casual', top: 'tee', bottom: 'jeans', shoes: 'sneakers', topColor: '#e8e8e8', bottomColor: '#3f5e8c', shoeColor: '#f5f5f5' },
      accessories: { glasses: false, hat: false, earrings: false, necklace: false, bag: false },
      expression: { preset: 'neutral', weights: {} }
    };
  }

  const RANGES = Object.freeze({
    'face.width': [0, 1], 'face.jaw': [0, 1], 'face.chin': [0, 1], 'face.cheekbone': [0, 1], 'face.forehead': [0, 1],
    'eyes.size': [0, 1], 'eyes.spacing': [0, 1], 'eyes.tilt': [0, 1], 'eyes.browThickness': [0, 1], 'eyes.browHeight': [0, 1],
    'lips.fullness': [0, 1], 'lips.width': [0, 1],
    'nose.length': [0, 1], 'nose.width': [0, 1], 'nose.bridge': [0, 1],
    'ears.size': [0, 1], 'ears.protrusion': [0, 1],
    'body.height': [0, 1], 'body.shoulders': [0, 1], 'body.weight': [0, 1]
  });
  const HEX_FIELDS = Object.freeze(['skin.tone', 'eyes.color', 'eyes.browColor', 'lips.color', 'hair.color', 'facialHair.color', 'outfit.topColor', 'outfit.bottomColor', 'outfit.shoeColor']);
  const ENUM_FIELDS = Object.freeze({
    'face.shape': FACE_SHAPES, 'hair.style': HAIR_STYLES, 'facialHair.style': FACIAL_HAIR,
    'outfit.top': TOPS, 'outfit.bottom': BOTTOMS, 'outfit.shoes': SHOES, 'outfit.preset': Object.keys(OUTFIT_PRESETS)
  });
  const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

  function getPath(obj, path) {
    return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
  }
  function setPath(obj, path, value) {
    const keys = path.split('.');
    let acc = obj;
    for (let i = 0; i < keys.length - 1; i++) acc = acc[keys[i]];
    acc[keys[keys.length - 1]] = value;
  }

  function validateAvatar(avatar) {
    const errors = [];
    if (!avatar || typeof avatar !== 'object' || Array.isArray(avatar)) return ['avatar must be an object'];
    const walk = (obj, prefix) => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { errors.push(prefix + ' must be an object'); return; }
      for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.includes(key)) errors.push(prefix + '.' + key + ' is not allowed');
      }
    };
    walk(avatar, 'avatar');
    if (errors.length) return errors;
    if (avatar.version !== SCHEMA_VERSION) errors.push('unsupported avatar version: ' + String(avatar.version));
    if (typeof avatar.name !== 'string' || !avatar.name.trim() || avatar.name.length > 60) errors.push('name must be 1-60 characters');
    for (const [path, [lo, hi]] of Object.entries(RANGES)) {
      const v = getPath(avatar, path);
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) errors.push(path + ' must be a number in [' + lo + ', ' + hi + ']');
    }
    for (const path of HEX_FIELDS) {
      const v = getPath(avatar, path);
      if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) errors.push(path + ' must be a #rrggbb color');
    }
    for (const [path, allowed] of Object.entries(ENUM_FIELDS)) {
      const v = getPath(avatar, path);
      if (typeof v !== 'string' || !allowed.includes(v)) errors.push(path + ' must be one of: ' + allowed.join(', '));
    }
    for (const key of ACCESSORIES) {
      if (typeof (avatar.accessories && avatar.accessories[key]) !== 'boolean') errors.push('accessories.' + key + ' must be a boolean');
    }
    if (!avatar.expression || typeof avatar.expression !== 'object') errors.push('expression must be an object');
    else {
      if (typeof avatar.expression.preset !== 'string') errors.push('expression.preset must be a string');
      const w = avatar.expression.weights;
      if (!w || typeof w !== 'object' || Array.isArray(w)) errors.push('expression.weights must be an object');
      else {
        for (const [k, v] of Object.entries(w)) {
          if (FORBIDDEN_KEYS.includes(k)) errors.push('expression.weights.' + k + ' is not allowed');
          else if (typeof v !== 'number' || !Number.isFinite(v) || v < -1 || v > 1.5) errors.push('expression.weights.' + k + ' must be a number in [-1, 1.5]');
        }
      }
    }
    return errors;
  }

  /* Merge any input with defaults, clamping numbers and whitelisting strings.
   * Unknown keys are dropped (including prototype-pollution vectors). */
  function sanitizeAvatar(input) {
    const base = defaultAvatar();
    if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
    const out = base;
    out.version = SCHEMA_VERSION;
    if (typeof input.name === 'string' && input.name.trim()) out.name = input.name.trim().slice(0, 60);
    for (const [path, [lo, hi]] of Object.entries(RANGES)) {
      const v = getPath(input, path);
      if (typeof v === 'number' && Number.isFinite(v)) setPath(out, path, clamp(v, lo, hi));
    }
    for (const path of HEX_FIELDS) {
      const v = getPath(input, path);
      if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) setPath(out, path, v.toLowerCase());
    }
    for (const [path, allowed] of Object.entries(ENUM_FIELDS)) {
      const v = getPath(input, path);
      if (typeof v === 'string' && allowed.includes(v)) setPath(out, path, v);
    }
    for (const key of ACCESSORIES) {
      const v = input.accessories && input.accessories[key];
      if (typeof v === 'boolean') out.accessories[key] = v;
    }
    const expression = input.expression;
    if (expression && typeof expression === 'object') {
      if (typeof expression.preset === 'string' && expression.preset.length <= 40) out.expression.preset = expression.preset;
      if (expression.weights && typeof expression.weights === 'object' && !Array.isArray(expression.weights)) {
        const weights = {};
        for (const [k, v] of Object.entries(expression.weights)) {
          if (!FORBIDDEN_KEYS.includes(k) && typeof v === 'number' && Number.isFinite(v)) weights[k] = clamp(v, -1, 1.5);
        }
        out.expression.weights = weights;
      }
    }
    return out;
  }

  function applyOutfitPreset(avatar, presetId) {
    const p = OUTFIT_PRESETS[presetId];
    if (!p) return avatar;
    avatar.outfit = { preset: presetId, top: p.top, bottom: p.bottom, shoes: p.shoes, topColor: p.topColor, bottomColor: p.bottomColor, shoeColor: p.shoeColor };
    return avatar;
  }

  /* ------------------------------------------------------------------ *
   * Expression presets and AURA-X mood mapping
   * ------------------------------------------------------------------ */
  const EXPRESSION_PRESETS = Object.freeze({
    neutral: {},
    smile: { smile: 1 },
    grin: { smile: 1, jawOpen: 0.35 },
    surprise: { browRaise: 1, jawOpen: 0.6, eyeWide: 0.8 },
    sadness: { browRaise: 0.45, frown: 1 },
    anger: { browFurrow: 1, frown: 0.6 },
    blink: { blink: 1 },
    thinking: { browFurrow: 0.5, squint: 0.4 }
  });
  const MOOD_EXPRESSION = Object.freeze({
    happy: 'smile', joy: 'smile', excited: 'grin', grateful: 'smile',
    calm: 'neutral', neutral: 'neutral', listening: 'neutral',
    thinking: 'thinking', focused: 'thinking',
    sad: 'sadness', concerned: 'sadness',
    surprised: 'surprise', shocked: 'surprise',
    angry: 'anger', frustrated: 'anger'
  });

  function expressionForMood(mood) {
    const key = String(mood || '').toLowerCase();
    return MOOD_EXPRESSION[key] || 'neutral';
  }

  function weightsForPreset(name) {
    const preset = EXPRESSION_PRESETS[name];
    return preset ? Object.assign({}, preset) : {};
  }

  /* Map a transient face sample (same shape as the Unity FaceSample struct)
   * into expression weights. Confidence gating and decay happen in the
   * smoother below; this function never persists anything. */
  function weightsFromFaceSample(sample) {
    const weights = {};
    if (!sample || typeof sample !== 'object' || !sample.Valid) return weights;
    const conf = num(sample.Confidence, 0);
    if (conf < 0.4) return weights;
    const mouth = clamp(num(sample.MouthOpen, 0), 0, 1);
    const blink = clamp(num(sample.Blink, 0), 0, 1);
    if (mouth > 0.05) weights.jawOpen = mouth;
    if (blink > 0.05) weights.blink = blink;
    return weights;
  }

  /* Temporal smoother: exponential half-life approach while tracking is
   * confident, decay toward neutral on tracking loss or low confidence. */
  function createExpressionSmoother(options) {
    const opts = options || {};
    const halfLife = clamp(num(opts.halfLife, 0.12), 0.01, 2);
    const lossHalfLife = clamp(num(opts.lossHalfLife, 0.35), 0.01, 4);
    const minConfidence = clamp(num(opts.minConfidence, 0.4), 0, 1);
    let current = {};
    let lastGoodAt = null;

    const blend = (from, to, alpha) => {
      const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
      const out = {};
      for (const k of keys) {
        const v = lerp(num(from[k], 0), num(to[k], 0), alpha);
        if (Math.abs(v) > 0.001) out[k] = v;
      }
      return out;
    };

    return {
      step(sample, dt, now) {
        const t = num(now, 0);
        const step = clamp(num(dt, 0.016), 0, 0.25);
        const good = !!(sample && sample.Valid && num(sample.Confidence, 0) >= minConfidence);
        if (good) lastGoodAt = t;
        const tracking = good || (lastGoodAt !== null && t - lastGoodAt < 1.5);
        const target = good ? weightsFromFaceSample(sample) : (tracking ? current : {});
        const life = tracking && good ? halfLife : lossHalfLife;
        const alpha = 1 - Math.pow(0.5, step / life);
        current = blend(current, target, alpha);
        return Object.assign({}, current);
      },
      current() { return Object.assign({}, current); },
      reset() { current = {}; lastGoodAt = null; }
    };
  }

  /* ------------------------------------------------------------------ *
   * Mesh generation
   * ------------------------------------------------------------------ */
  function createMeshBuilder() {
    const positions = [];
    const colors = [];
    const indices = [];
    const parts = [];
    let vertexBase = 0;
    let indexBase = 0;
    let currentPart = null;

    function beginPart(name) {
      currentPart = { name, vertexStart: positions.length / 3, indexStart: indices.length, indexCount: 0 };
      parts.push(currentPart);
    }
    function endPart() {
      if (currentPart) currentPart.indexCount = indices.length - currentPart.indexStart;
      currentPart = null;
    }
    function pushVertex(x, y, z, rgb) {
      positions.push(x, y, z);
      colors.push(rgb[0], rgb[1], rgb[2]);
      return positions.length / 3 - 1;
    }
    function pushTri(a, b, c) {
      indices.push(a, b, c);
      if (currentPart) currentPart.indexCount = indices.length - currentPart.indexStart;
    }
    function finish() {
      endPart();
      return {
        positions, colors, indices, parts,
        basePositions: positions.slice(),
        vertexCount: positions.length / 3,
        triangleCount: indices.length / 3
      };
    }
    return { beginPart, endPart, pushVertex, pushTri, finish, get vertexBase() { return vertexBase; } };
  }

  /* UV sphere. deform(p) may mutate {x,y,z} (world space). */
  function addSphere(builder, opts) {
    const c = opts.center;
    const rx = opts.radius * (opts.scale ? opts.scale[0] : 1);
    const ry = opts.radius * (opts.scale ? opts.scale[1] : 1);
    const rz = opts.radius * (opts.scale ? opts.scale[2] : 1);
    const segments = opts.segments || 12;
    const rings = opts.rings || 8;
    const color = opts.color;
    const deform = opts.deform;
    const keep = opts.keep; // optional predicate({x,y,z}, u) -> boolean
    const ringStart = [];
    let kept = 0;
    for (let i = 0; i <= rings; i++) {
      const theta = (i / rings) * Math.PI;
      const st = Math.sin(theta), ct = Math.cos(theta);
      const rowStart = [];
      for (let j = 0; j <= segments; j++) {
        const phi = (j / segments) * Math.PI * 2;
        let p = {
          x: c[0] + st * Math.cos(phi) * rx,
          y: c[1] + ct * ry,
          z: c[2] + st * Math.sin(phi) * rz
        };
        const u = { theta, phi, nx: st * Math.cos(phi), ny: ct, nz: st * Math.sin(phi) };
        if (deform) deform(p, u);
        if (keep && !keep(p, u)) { rowStart.push(-1); continue; }
        rowStart.push(builder.pushVertex(p.x, p.y, p.z, color));
        kept++;
      }
      ringStart.push(rowStart);
    }
    if (!kept) return;
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < segments; j++) {
        const a = ringStart[i][j], b = ringStart[i][j + 1], cIdx = ringStart[i + 1][j], d = ringStart[i + 1][j + 1];
        const quad = [a, b, cIdx, d].filter(v => v >= 0);
        if (quad.length === 4) {
          builder.pushTri(quad[0], quad[2], quad[1]);
          builder.pushTri(quad[1], quad[2], quad[3]);
        } else if (quad.length === 3) {
          builder.pushTri(quad[0], quad[2], quad[1]);
        }
      }
    }
  }

  /* Lathe (revolve) around Y: profile entries [y, radiusX, radiusZ]. */
  function addLathe(builder, opts) {
    const profile = opts.profile;
    const segments = opts.segments || 12;
    const color = opts.color;
    const cx = opts.centerX || 0;
    const cz = opts.centerZ || 0;
    const deform = opts.deform;
    const rows = [];
    for (const [y, rx, rz] of profile) {
      const row = [];
      for (let j = 0; j <= segments; j++) {
        const phi = (j / segments) * Math.PI * 2;
        let p = { x: cx + Math.cos(phi) * rx, y, z: cz + Math.sin(phi) * rz };
        if (deform) deform(p, { phi });
        row.push(builder.pushVertex(p.x, p.y, p.z, color));
      }
      rows.push(row);
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let j = 0; j < segments; j++) {
        builder.pushTri(rows[i][j], rows[i + 1][j], rows[i][j + 1]);
        builder.pushTri(rows[i][j + 1], rows[i + 1][j], rows[i + 1][j + 1]);
      }
    }
  }

  function addBox(builder, opts) {
    const [cx, cy, cz] = opts.center;
    const [hx, hy, hz] = opts.half;
    const color = opts.color;
    const yaw = opts.yaw || 0;
    const cy2 = Math.cos(yaw), sy2 = Math.sin(yaw);
    const rot = (x, z) => [cx + x * cy2 - z * sy2, cz + x * sy2 + z * cy2];
    const corners = [];
    for (const sy of [-1, 1]) for (const sz of [-1, 1]) for (const sx of [-1, 1]) {
      const [x, z] = rot(sx * hx, sz * hz);
      corners.push(builder.pushVertex(x, cy + sy * hy, z, color));
    }
    // corners indexed [sy][sz][sx] with sx fastest
    const at = (sy, sz, sx) => corners[(((sy + 1) / 2) * 2 + ((sz + 1) / 2)) * 2 + ((sx + 1) / 2)];
    const quad = (a, b, c, d) => { builder.pushTri(a, b, c); builder.pushTri(a, c, d); };
    quad(at(-1, -1, -1), at(-1, -1, 1), at(-1, 1, 1), at(-1, 1, -1)); // bottom
    quad(at(1, -1, 1), at(1, -1, -1), at(1, 1, -1), at(1, 1, 1));     // top
    quad(at(-1, -1, 1), at(-1, -1, -1), at(1, -1, -1), at(1, -1, 1)); // front (-z? keep consistent)
    quad(at(-1, 1, -1), at(-1, 1, 1), at(1, 1, 1), at(1, 1, -1));     // back
    quad(at(-1, 1, 1), at(-1, -1, 1), at(1, -1, 1), at(1, 1, 1));     // +x
    quad(at(1, 1, -1), at(1, -1, -1), at(-1, -1, -1), at(-1, 1, -1)); // -x
  }

  /* Cylinder between two points (for limbs), radius r0 at a, r1 at b. */
  function addLimb(builder, a, b, r0, r1, color, segments) {
    segments = segments || 8;
    const axis = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(axis[0], axis[1], axis[2]) || 1e-6;
    const n = [axis[0] / len, axis[1] / len, axis[2] / len];
    // Build orthonormal basis around n.
    let up = Math.abs(n[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
    const t1 = [
      up[1] * n[2] - up[2] * n[1],
      up[2] * n[0] - up[0] * n[2],
      up[0] * n[1] - up[1] * n[0]
    ];
    const l1 = Math.hypot(t1[0], t1[1], t1[2]) || 1e-6;
    const e1 = [t1[0] / l1, t1[1] / l1, t1[2] / l1];
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    const ring = (origin, r) => {
      const row = [];
      for (let j = 0; j <= segments; j++) {
        const phi = (j / segments) * Math.PI * 2;
        const ox = Math.cos(phi) * r, oz = Math.sin(phi) * r;
        row.push(builder.pushVertex(
          origin[0] + e1[0] * ox + e2[0] * oz,
          origin[1] + e1[1] * ox + e2[1] * oz,
          origin[2] + e1[2] * ox + e2[2] * oz,
          color
        ));
      }
      return row;
    };
    const rows = [ring(a, r0), ring(b, r1)];
    for (let j = 0; j < segments; j++) {
      builder.pushTri(rows[0][j], rows[1][j], rows[0][j + 1]);
      builder.pushTri(rows[0][j + 1], rows[1][j], rows[1][j + 1]);
    }
    // caps
    const capCenter = (origin, r) => builder.pushVertex(origin[0], origin[1], origin[2], color);
    const ca = capCenter(a, r0), cb = capCenter(b, r1);
    for (let j = 0; j < segments; j++) {
      builder.pushTri(ca, rows[0][j + 1], rows[0][j]);
      builder.pushTri(cb, rows[1][j], rows[1][j + 1]);
    }
  }

  /* Head unit-sphere deformation driven by face parameters. */
  function makeHeadDeform(avatar) {
    const face = avatar.face;
    const nose = avatar.nose;
    const lips = avatar.lips;
    const eyes = avatar.eyes;
    const shape = face.shape;
    const widthBase = 1 + (face.width - 0.5) * 0.36;
    const jawMul = 1 + (face.jaw - 0.5) * 0.4;
    const chinDrop = (face.chin - 0.5) * 0.16;
    const cheekPush = (face.cheekbone - 0.5) * 0.10;
    const foreheadPush = (face.forehead - 0.5) * 0.08;
    const noseLen = 0.10 + nose.length * 0.14;
    const noseWide = 0.16 + nose.width * 0.14;
    const bridge = 0.5 + nose.bridge * 0.5;
    const lipFull = 0.02 + lips.fullness * 0.07;
    const lipWide = 0.30 + lips.width * 0.18;
    const eyeSep = 0.30 + (eyes.spacing - 0.5) * 0.12;
    const socketDepth = 0.030 + (1 - eyes.size) * 0.02;
    // Shape multipliers per region.
    const shapeJaw = shape === 'square' ? 1.14 : shape === 'round' ? 1.06 : shape === 'heart' ? 0.92 : shape === 'oblong' ? 0.96 : 1;
    const shapeUpper = shape === 'heart' ? 1.10 : shape === 'oblong' ? 0.94 : shape === 'square' ? 1.04 : 1;

    return function deform(p, u) {
      const cx = 0, cy = 1.62, cz = 0;
      const r = 0.34;
      const nx = (p.x - cx) / r, ny = (p.y - cy) / r, nz = (p.z - cz) / r;
      // Face width across the mid-face.
      const widthGauss = gauss(ny, -0.05, 0.75);
      let x = p.x;
      x = cx + nx * r * (widthBase * (1 + (shapeUpper - 1) * smooth(0.1, 0.8, ny)) * (1 + (widthGauss - 0.6) * 0.05));
      // Jaw region: lower third narrows/widens.
      const jawMask = smooth(-0.05, -0.45, ny);
      x = cx + (x - cx) * lerp(1, jawMul * shapeJaw, jawMask);
      // Chin length.
      let y = p.y;
      if (ny < -0.55) y -= chinDrop * ((-ny - 0.55) / 0.45);
      // Cheekbone push (front sides, mid height).
      let z = p.z;
      const cheekMask = gauss(ny, -0.02, 0.22) * smooth(0.35, 0.75, Math.abs(nx)) * smooth(0.2, 0.7, nz);
      z += cheekPush * cheekMask;
      // Forehead.
      const foreheadMask = smooth(0.35, 0.75, ny) * smooth(0.1, 0.6, nz);
      z += foreheadPush * foreheadMask;
      // Brow ridge.
      const browMask = gauss(ny, 0.16 + (0.5 - avatar.eyes.browHeight) * 0.10, 0.10) * smooth(0.3, 0.7, nz) * smooth(0.55, 0.2, Math.abs(nx));
      z += 0.018 * browMask;
      // Eye sockets.
      const eyeY = 0.06;
      const dL = Math.hypot(nx + eyeSep, ny - eyeY);
      const dR = Math.hypot(nx - eyeSep, ny - eyeY);
      const socketMask = Math.max(gauss(dL, 0, 0.16), gauss(dR, 0, 0.16)) * smooth(0.3, 0.7, nz);
      z -= socketDepth * socketMask;
      // Nose: center-front bump.
      const noseMaskY = gauss(ny, -0.10, 0.24);
      const noseMaskX = gauss(nx, 0, noseWide * bridge);
      const noseTip = gauss(ny, -0.24, 0.10) * gauss(nx, 0, noseWide * 0.7);
      const noseFront = smooth(0.55, 0.9, nz);
      z += (noseLen * noseMaskY * noseMaskX + 0.05 * noseTip) * noseFront;
      // Nostril flare at the base.
      const nostril = gauss(ny, -0.30, 0.06) * gauss(Math.abs(nx), noseWide * 0.8, 0.08) * noseFront;
      x += Math.sign(nx || 1) * 0.02 * nose.width * nostril;
      // Lips.
      const lipY = -0.40;
      const lipMask = gauss(ny, lipY, 0.075) * smooth(lipWide * 0.4, lipWide, Math.abs(nx) < lipWide ? lipWide - Math.abs(nx) : 0) * smooth(0.4, 0.8, nz);
      z += lipFull * lipMask;
      // Mouth line indentation.
      const mouthLine = gauss(ny, lipY, 0.022) * smooth(0.15, lipWide * 0.7, lipWide * 0.7 - Math.abs(nx)) * smooth(0.4, 0.8, nz);
      z -= 0.020 * mouthLine;
      p.x = x; p.y = y; p.z = z;
    };
  }

  /* Build the complete avatar mesh from its definition. */
  function buildAvatarMesh(avatarInput, options) {
    const avatar = sanitizeAvatar(avatarInput);
    const detail = clamp(num(options && options.detail, 1), 0.4, 1.6);
    const seg = base => Math.max(6, Math.round(base * detail));
    const builder = createMeshBuilder();
    const skin = hexToRgb(avatar.skin.tone);
    const hair = hexToRgb(avatar.hair.color);
    const lip = hexToRgb(avatar.lips.color);
    const eyeWhite = [0.97, 0.97, 0.97];
    const iris = hexToRgb(avatar.eyes.color);
    const brow = hexToRgb(avatar.eyes.browColor);
    const top = hexToRgb(avatar.outfit.topColor);
    const bottom = hexToRgb(avatar.outfit.bottomColor);
    const shoe = hexToRgb(avatar.outfit.shoeColor);
    const headC = [0, 1.62, 0];
    const headR = 0.34;

    // Body proportions.
    const heightScale = lerp(0.92, 1.10, avatar.body.height);
    const shoulderScale = lerp(0.86, 1.22, avatar.body.shoulders);
    const weightScale = lerp(0.88, 1.25, avatar.body.weight);
    const sy = (y) => y * heightScale;
    const headY = sy(1.62);

    /* ---------------- head ---------------- */
    builder.beginPart('head');
    const headDeform = makeHeadDeform(avatar);
    addSphere(builder, {
      center: [0, headY, 0], radius: headR, segments: seg(20), rings: seg(14), color: skin,
      deform: (p, u) => {
        // Deform in head-local space around canonical center, then recenter.
        const local = { x: p.x, y: p.y - headY + 1.62, z: p.z };
        headDeform(local, u);
        p.x = local.x;
        p.y = local.y - 1.62 + headY;
        p.z = local.z;
      }
    });
    builder.endPart();

    /* ---------------- ears ---------------- */
    builder.beginPart('ears');
    const earSize = 0.075 * lerp(0.75, 1.35, avatar.ears.size);
    const earOut = 0.02 + avatar.ears.protrusion * 0.05;
    const halfWidth = headR * (1 + (avatar.face.width - 0.5) * 0.36);
    for (const side of [-1, 1]) {
      addSphere(builder, {
        center: [side * (halfWidth + earOut * 0.6), headY - 0.01, -0.02], radius: earSize,
        scale: [0.45, 1, 0.7], segments: 8, rings: 6, color: skin
      });
    }
    builder.endPart();

    /* ---------------- eyes ---------------- */
    builder.beginPart('eyes');
    const eyeSep = 0.115 + (avatar.eyes.spacing - 0.5) * 0.045;
    const eyeR = 0.055 * lerp(0.78, 1.28, avatar.eyes.size);
    const eyeY = headY + 0.02;
    const eyeZ = 0.235;
    for (const side of [-1, 1]) {
      addSphere(builder, {
        center: [side * eyeSep, eyeY, eyeZ], radius: eyeR, segments: seg(12), rings: seg(8), color: eyeWhite
      });
      addSphere(builder, {
        center: [side * eyeSep, eyeY, eyeZ + eyeR * 0.72], radius: eyeR * 0.5,
        scale: [1, 1, 0.45], segments: seg(10), rings: seg(6), color: iris
      });
    }
    builder.endPart();

    /* ---------------- brows ---------------- */
    builder.beginPart('brows');
    const browThick = 0.014 * lerp(0.6, 1.7, avatar.eyes.browThickness);
    const browY = eyeY + 0.075 + (avatar.eyes.browHeight - 0.5) * 0.05;
    const tilt = (avatar.eyes.tilt - 0.5) * 0.5;
    for (const side of [-1, 1]) {
      addSphere(builder, {
        center: [side * eyeSep, browY, eyeZ + 0.045], radius: 1,
        scale: [0.085, browThick, 0.022], segments: 10, rows: 6, color: brow,
        deform: (p) => { p.y += side * (p.x - side * eyeSep) * tilt; }
      });
    }
    builder.endPart();

    /* ---------------- lips ---------------- */
    builder.beginPart('lips');
    const lipHalf = 0.075 + avatar.lips.width * 0.055;
    const lipY = headY - 0.135;
    const lipZ = 0.275;
    const lipThick = 0.016 + avatar.lips.fullness * 0.030;
    addSphere(builder, {
      center: [0, lipY + lipThick * 0.55, lipZ], radius: 1,
      scale: [lipHalf, lipThick, 0.045], segments: 14, rings: 8, color: lip
    });
    addSphere(builder, {
      center: [0, lipY - lipThick * 0.55, lipZ - 0.004], radius: 1,
      scale: [lipHalf * 0.92, lipThick * 0.9, 0.042], segments: 14, rings: 8, color: lip
    });
    builder.endPart();

    /* ---------------- hair ---------------- */
    const hairStyle = avatar.hair.style;
    if (hairStyle !== 'none') {
      builder.beginPart('hair');
      const volume = hairStyle === 'buzz' ? 1.045 : hairStyle === 'long' ? 1.10 : hairStyle === 'short' ? 1.13 : 1.09;
      const frontHairline = hairStyle === 'buzz' ? -0.15 : hairStyle === 'short' ? -0.16 : -0.05;
      const keepCap = (p) => {
        const ny = (p.y - headY) / headR;
        return ny > frontHairline || (p.z < -0.12 && ny > -0.75);
      };
      addSphere(builder, {
        center: [0, headY, -0.01], radius: headR, scale: [volume, volume, volume],
        segments: seg(18), rings: seg(12), color: hair, keep: keepCap,
        deform: (p) => {
          const ny = (p.y - headY) / headR;
          // Hair sits slightly proud of the skull, more at the back.
          const backness = clamp((-p.z / headR + 1) / 2, 0, 1);
          p.z -= 0.012 * backness * smooth(-0.7, 0.4, ny);
          p.y += 0.010 * smooth(0.2, 0.9, ny);
        }
      });
      if (hairStyle === 'long') {
        addSphere(builder, {
          center: [0, headY - 0.24, -0.14], radius: headR,
          scale: [1.14, 1.5, 0.75], segments: 16, rings: 10, color: hair,
          keep: (p) => p.z < 0.10 && p.y > headY - 0.62
        });
      }
      if (hairStyle === 'ponytail') {
        addSphere(builder, {
          center: [0, headY - 0.06, -0.34], radius: 0.10,
          scale: [0.7, 2.6, 0.7], segments: 10, rings: 8, color: hair
        });
      }
      if (hairStyle === 'bun') {
        addSphere(builder, {
          center: [0, headY + 0.30, -0.14], radius: 0.115, segments: 12, rings: 8, color: hair
        });
      }
      builder.endPart();
    }

    /* ---------------- facial hair ---------------- */
    const fh = avatar.facialHair.style;
    if (fh !== 'none') {
      builder.beginPart('facialHair');
      const fhColor = mixRgb(hair, skin, 0.15);
      const shell = (yMin, scale, color) => addSphere(builder, {
        center: [0, headY, 0], radius: headR * scale, segments: 16, rings: 10, color,
        keep: (p) => (p.y - headY) / headR < yMin && p.z > -0.08
      });
      if (fh === 'stubble') shell(-0.30, 1.02, fhColor);
      if (fh === 'beard') shell(-0.18, 1.05, fhColor);
      if (fh === 'mustache') {
        addSphere(builder, {
          center: [0, headY - 0.108, 0.268], radius: 1,
          scale: [0.075 + avatar.lips.width * 0.03, 0.020, 0.035], segments: 10, rings: 6, color: fhColor
        });
      }
      builder.endPart();
    }

    /* ---------------- neck + torso ---------------- */
    const shoulderY = sy(1.30);
    const chestY = sy(1.12);
    const waistY = sy(0.95);
    const hipY = sy(0.82);
    const crotchY = sy(0.74);
    const shoulderR = 0.20 * shoulderScale * weightScale;
    const chestR = 0.185 * weightScale;
    const waistR = 0.145 * lerp(0.85, 1.35, avatar.body.weight);
    const hipR = 0.165 * lerp(0.85, 1.3, avatar.body.weight);
    const isDress = avatar.outfit.top === 'dress';
    const torsoColor = isDress ? top : top;

    builder.beginPart('neck');
    addLimb(builder, [0, shoulderY + 0.02, 0.01], [0, headY - 0.26, 0], 0.070, 0.082, skin, seg(10));
    builder.endPart();

    builder.beginPart('torso');
    addLathe(builder, {
      profile: [
        [hipY, hipR * 0.92, hipR * 0.62],
        [waistY, waistR, waistR * 0.66],
        [chestY, chestR, chestR * 0.64],
        [shoulderY, shoulderR, shoulderR * 0.55]
      ],
      segments: seg(14), color: torsoColor
    });
    builder.endPart();

    /* ---------------- arms ---------------- */
    builder.beginPart('arms');
    const sleeveMode = avatar.outfit.top;
    const armColor = sleeveMode === 'jacket' || sleeveMode === 'hoodie' ? top : skin;
    const forearmColor = sleeveMode === 'jacket' || sleeveMode === 'hoodie' ? top : skin;
    const upperArmR = 0.055 * lerp(0.85, 1.3, avatar.body.weight);
    for (const side of [-1, 1]) {
      const sx = side * (shoulderR * 0.92);
      const shoulder = [sx, shoulderY - 0.03, 0];
      const elbow = [sx + side * 0.045, sy(1.05), 0.01];
      const wrist = [sx + side * 0.065, sy(0.86), 0.055];
      addLimb(builder, shoulder, elbow, upperArmR, upperArmR * 0.82, armColor, 8);
      addLimb(builder, elbow, wrist, upperArmR * 0.82, upperArmR * 0.62, forearmColor, 8);
      // hand
      addSphere(builder, { center: [wrist[0], wrist[1] - 0.035, wrist[2] + 0.01], radius: 0.045, scale: [0.8, 1.1, 0.6], segments: 8, rings: 6, color: skin });
    }
    builder.endPart();

    /* ---------------- legs ---------------- */
    builder.beginPart('legs');
    const legColor = avatar.outfit.bottom === 'jeans' || avatar.outfit.bottom === 'shorts' ? bottom : skin;
    const shorts = avatar.outfit.bottom === 'shorts';
    const skirt = avatar.outfit.bottom === 'skirt';
    const legR = 0.068 * lerp(0.85, 1.3, avatar.body.weight);
    const legTopY = shorts ? sy(0.62) : hipY;
    for (const side of [-1, 1]) {
      const hx = side * hipR * 0.5;
      const knee = [hx + side * 0.01, sy(0.42), 0.005];
      const ankle = [hx + side * 0.012, sy(0.075), 0];
      if (skirt) {
        addLimb(builder, [hx, hipY - 0.02, 0], knee, legR, legR * 0.8, skin, 8);
      } else {
        addLimb(builder, [hx, legTopY, 0], knee, legR, legR * 0.78, legColor, 8);
      }
      addLimb(builder, knee, ankle, legR * 0.78, legR * 0.55, skirt ? skin : legColor, 8);
    }
    if (skirt) {
      addLathe(builder, {
        profile: [[hipY + 0.04, hipR * 0.8, hipR * 0.55], [hipY - 0.16, hipR * 1.25, hipR * 0.95]],
        segments: 14, color: bottom
      });
    }
    builder.endPart();

    /* ---------------- feet ---------------- */
    builder.beginPart('feet');
    const shoeH = avatar.outfit.shoes === 'boots' ? 0.075 : 0.045;
    for (const side of [-1, 1]) {
      const hx = side * hipR * 0.5;
      addBox(builder, {
        center: [hx, sy(0.03) + shoeH * 0.5, 0.045],
        half: [0.052, shoeH, 0.115], color: shoe
      });
      if (avatar.outfit.shoes === 'heels') {
        addBox(builder, { center: [hx, sy(0.03) * 0.5, -0.045], half: [0.03, sy(0.03) * 0.5 + 0.02, 0.025], color: shoe });
      }
    }
    builder.endPart();

    /* ---------------- accessories ---------------- */
    const acc = avatar.accessories;
    if (acc.glasses) {
      builder.beginPart('glasses');
      const frame = [0.15, 0.15, 0.15];
      for (const side of [-1, 1]) {
        addSphere(builder, {
          center: [side * eyeSep, eyeY, eyeZ + 0.055], radius: 1,
          scale: [eyeR * 1.7, eyeR * 1.35, 0.010], segments: 12, rings: 8, color: [0.55, 0.65, 0.75]
        });
        addSphere(builder, {
          center: [side * eyeSep, eyeY, eyeZ + 0.052], radius: 1,
          scale: [eyeR * 1.85, eyeR * 1.5, 0.006], segments: 12, rings: 8, color: frame
        });
      }
      addBox(builder, { center: [0, eyeY, eyeZ + 0.055], half: [eyeSep - eyeR * 1.6, 0.008, 0.006], color: frame });
      for (const side of [-1, 1]) {
        addBox(builder, {
          center: [side * (halfWidth + 0.01), eyeY, 0.06], half: [0.006, 0.006, 0.17], color: frame
        });
      }
      builder.endPart();
    }
    if (acc.hat) {
      builder.beginPart('hat');
      const hatColor = hexToRgb('#2f6fb0');
      addSphere(builder, {
        center: [0, headY + 0.03, 0], radius: headR, scale: [1.16, 1.05, 1.16],
        segments: 16, rings: 10, color: hatColor,
        keep: (p) => (p.y - headY) / headR > 0.35
      });
      addLathe(builder, {
        profile: [[headY + 0.115, headR * 1.18, headR * 1.18], [headY + 0.10, headR * 1.75, headR * 1.9]],
        segments: 16, color: hatColor, deform: (p) => { if (p.z > 0) p.z += 0.03; }
      });
      builder.endPart();
    }
    if (acc.earrings) {
      builder.beginPart('earrings');
      const gold = [0.95, 0.78, 0.30];
      for (const side of [-1, 1]) {
        addSphere(builder, {
          center: [side * (halfWidth + 0.045), headY - earSize * 0.9, -0.02],
          radius: 0.018, segments: 8, rings: 6, color: gold
        });
      }
      builder.endPart();
    }
    if (acc.necklace) {
      builder.beginPart('necklace');
      const silver = [0.85, 0.87, 0.9];
      const nY = shoulderY + 0.045;
      for (let j = 0; j < 16; j++) {
        const phi = (j / 16) * Math.PI * 2;
        addSphere(builder, {
          center: [Math.cos(phi) * 0.085, nY - Math.max(0, Math.sin(phi)) * 0.02, Math.sin(phi) * 0.075 + 0.005],
          radius: 0.011, segments: 6, rings: 4, color: silver
        });
      }
      builder.endPart();
    }
    if (acc.bag) {
      builder.beginPart('bag');
      const bagColor = hexToRgb('#8d5524');
      addBox(builder, { center: [-hipR - 0.06, waistY - 0.02, 0.03], half: [0.075, 0.09, 0.045], color: bagColor });
      // strap
      for (let j = 0; j < 10; j++) {
        const t = j / 9;
        addSphere(builder, {
          center: [lerp(-hipR - 0.04, shoulderR * 0.6, t), lerp(waistY + 0.06, shoulderY - 0.01, t), lerp(0.05, -0.02, t) + 0.03],
          radius: 0.014, segments: 6, rings: 4, color: bagColor
        });
      }
      builder.endPart();
    }

    const mesh = builder.finish();
    mesh.avatar = sanitizeAvatar(avatar);
    return mesh;
  }

  /* ------------------------------------------------------------------ *
   * Expressions: apply weights as vertex deformations on top of base mesh
   * ------------------------------------------------------------------ */
  const EXPRESSION_CHANNELS = Object.freeze(['smile', 'frown', 'jawOpen', 'browRaise', 'browFurrow', 'blink', 'eyeWide', 'squint']);

  function sanitizeWeights(weights) {
    const out = {};
    if (!weights || typeof weights !== 'object') return out;
    for (const k of EXPRESSION_CHANNELS) {
      const v = weights[k];
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = clamp(v, -1, 1.5);
    }
    return out;
  }

  /* Recompute smooth vertex normals from triangles. */
  function recomputeNormals(positions, indices) {
    const normals = new Float64Array(positions.length);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const idx of [a, b, c]) {
        normals[idx] += nx; normals[idx + 1] += ny; normals[idx + 2] += nz;
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
      normals[i] /= len; normals[i + 1] /= len; normals[i + 2] /= len;
    }
    return normals;
  }

  /* Apply expression weights to a mesh built by buildAvatarMesh.
   * Mutates mesh.positions and mesh.normals; base geometry stays in
   * mesh.basePositions so repeated calls are idempotent per weight set. */
  function applyExpression(mesh, weightsInput) {
    const w = sanitizeWeights(weightsInput);
    const base = mesh.basePositions;
    const pos = mesh.positions;
    for (let i = 0; i < base.length; i++) pos[i] = base[i];
    const headY = 1.62 * lerp(0.92, 1.10, mesh.avatar.body.height);
    const headR = 0.34;
    const eyeSep = 0.115 + (mesh.avatar.eyes.spacing - 0.5) * 0.045;
    const eyeY = headY + 0.02;
    const mouthY = headY - 0.135;
    const smile = num(w.smile, 0), frown = num(w.frown, 0);
    const jaw = num(w.jawOpen, 0), browRaise = num(w.browRaise, 0), browFurrow = num(w.browFurrow, 0);
    const blink = num(w.blink, 0), eyeWide = num(w.eyeWide, 0), squint = num(w.squint, 0);

    const parts = mesh.parts;
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      const partEnd = pi + 1 < parts.length ? parts[pi + 1].vertexStart : mesh.vertexCount;
      const isHead = part.name === 'head' || part.name === 'lips' || part.name === 'ears';
      const isEye = part.name === 'eyes';
      const isBrow = part.name === 'brows';
      const isHair = part.name === 'hair' || part.name === 'facialHair';
      for (let vi = part.vertexStart; vi < partEnd; vi++) {
        const i = vi * 3;
        const x = base[i], y = base[i + 1], z = base[i + 2];
        const relY = (y - headY) / headR;
        const front = z > 0.08;
        // Jaw open: lower face drops, mouth opens.
        if (isHead && jaw > 0 && relY < -0.15 && front) {
          const mask = smooth(-0.15, -0.9, relY) * smooth(0.08, 0.3, z);
          pos[i + 1] -= jaw * 0.16 * mask;
          pos[i + 2] -= jaw * 0.03 * mask;
        }
        // Smile: mouth corners lift and pull outward.
        if ((isHead || part.name === 'lips') && smile > 0) {
          const dy = y - mouthY;
          const corner = gauss(Math.abs(x), 0.085, 0.055) * gauss(dy, 0, 0.06) * smooth(0.1, 0.3, z);
          pos[i + 1] += smile * 0.055 * corner;
          pos[i] += Math.sign(x || 1) * smile * 0.020 * corner;
          pos[i + 2] += smile * 0.012 * gauss(dy, 0, 0.05) * smooth(0.1, 0.3, z);
        }
        // Frown: corners drop.
        if ((isHead || part.name === 'lips') && frown > 0) {
          const dy = y - mouthY;
          const corner = gauss(Math.abs(x), 0.085, 0.055) * gauss(dy, 0, 0.06) * smooth(0.1, 0.3, z);
          pos[i + 1] -= frown * 0.045 * corner;
        }
        // Brows.
        if (isBrow) {
          pos[i + 1] += browRaise * 0.050;
          pos[i] += Math.sign(x || 1) * browFurrow * -0.022;
          pos[i + 1] -= browFurrow * 0.014;
        }
        // Eyes: blink closes vertically, eyeWide/squint scale.
        if (isEye) {
          const openScale = clamp(1 - blink * 0.95, 0.05, 1) * (1 + eyeWide * 0.25) * (1 - squint * 0.45);
          pos[i + 1] = eyeY + (y - eyeY) * openScale;
          if (blink > 0.6) pos[i + 2] = z * (1 - (blink - 0.6) * 0.15);
        }
        // Hair follows jaw slightly when mouth is wide open.
        if (isHair && jaw > 0.5 && relY < -0.4 && front) {
          pos[i + 1] -= (jaw - 0.5) * 0.03;
        }
      }
    }
    mesh.normals = recomputeNormals(mesh.positions, mesh.indices);
    mesh.expression = Object.assign({}, w);
    return mesh;
  }

  /* part.vertexCount is a function of index range; store helper on parts. */
  function finalizeMeshParts(mesh) {
    for (const part of mesh.parts) {
      part.vertexCount = () => {
        // Vertex range runs to the next part start (or mesh end).
        const start = part.vertexStart;
        let end = mesh.vertexCount;
        const idx = mesh.parts.indexOf(part);
        if (idx >= 0 && idx + 1 < mesh.parts.length) end = mesh.parts[idx + 1].vertexStart;
        return end - start;
      };
    }
    return mesh;
  }

  /* ------------------------------------------------------------------ *
   * Renderer: perspective projection + painter's algorithm on canvas 2D
   * ------------------------------------------------------------------ */
  function projectPoint(x, y, z, camera) {
    // Rotate around Y (yaw) then X (pitch).
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const cx = Math.cos(camera.pitch), sx = Math.sin(camera.pitch);
    const y1 = y * cx - z1 * sx;
    const z2 = y * sx + z1 * cx;
    // Camera sits at +z looking toward -z: the avatar's face (+z side) is visible.
    const depth = camera.distance - z2;
    if (depth <= 0.05) return null;
    const k = camera.focal / depth;
    return {
      x: camera.centerX + x1 * k * camera.scale,
      y: camera.centerY - (y1 - camera.targetY) * k * camera.scale,
      depth,
      k
    };
  }

  function defaultCamera(width, height, options) {
    const opts = options || {};
    const zoom = clamp(num(opts.zoom, 1), 0.35, 4);
    return {
      yaw: num(opts.yaw, 0),
      pitch: clamp(num(opts.pitch, 0), -0.9, 0.9),
      distance: 3.1,
      focal: 2.4,
      scale: Math.min(width, height) * 0.42 * zoom,
      centerX: width / 2,
      centerY: height / 2,
      targetY: num(opts.targetY, 0.95),
      zoom
    };
  }

  /* Rendering quality profiles. Each profile bounds the pixel ratio used for
   * the canvas backing store so low-end devices render fewer fragments while
   * ultra keeps full retina detail. Detail scales sphere tessellation. */
  const QUALITY_PROFILES = Object.freeze({
    low: { maxPixelRatio: 1, detail: 0.6 },
    balanced: { maxPixelRatio: 1.5, detail: 0.8 },
    high: { maxPixelRatio: 2, detail: 1 },
    ultra: { maxPixelRatio: 3, detail: 1.35 }
  });
  const QUALITY_ORDER = Object.freeze(['low', 'balanced', 'high', 'ultra']);

  function qualityProfile(name) {
    return QUALITY_PROFILES[name] || QUALITY_PROFILES.balanced;
  }

  function clampPixelRatio(ratio, profileName) {
    const max = qualityProfile(profileName).maxPixelRatio;
    return Math.max(1, Math.min(num(ratio, 1), max));
  }

  /* Render mesh into a 2D context. background=null → transparent (sticker). */
  function renderAvatarMesh(ctx, mesh, options) {
    const opts = options || {};
    const started = nowMs();
    const width = ctx.canvas.width, height = ctx.canvas.height;
    const camera = defaultCamera(width, height, opts);
    const light = [0.45, 0.75, 0.5];
    const ll = Math.hypot(light[0], light[1], light[2]);
    light[0] /= ll; light[1] /= ll; light[2] /= ll;
    const ambient = num(opts.ambient, 0.45);

    ctx.save();
    if (opts.background) {
      ctx.fillStyle = opts.background;
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.clearRect(0, 0, width, height);
    }

    const positions = mesh.positions;
    const normals = mesh.normals || recomputeNormals(positions, mesh.indices);
    const colors = mesh.colors;
    const projected = new Array(mesh.vertexCount);
    for (let vi = 0; vi < mesh.vertexCount; vi++) {
      const i = vi * 3;
      projected[vi] = projectPoint(positions[i], positions[i + 1], positions[i + 2], camera);
    }

    // Rotate the light with the model for stable shading.
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
    const lx = light[0] * cy + light[2] * sy;
    const lz = -light[0] * sy + light[2] * cy;
    const cx2 = Math.cos(camera.pitch), sx2 = Math.sin(camera.pitch);
    const ly = light[1] * cx2 - lz * sx2;
    const lz2 = light[1] * sx2 + lz * cx2;

    const tris = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
      const pa = projected[a], pb = projected[b], pc = projected[c];
      if (!pa || !pb || !pc) continue;
      tris.push({
        a, b, c, pa, pb, pc,
        depth: (pa.depth + pb.depth + pc.depth) / 3
      });
    }
    tris.sort((x, y) => y.depth - x.depth);

    for (const tri of tris) {
      const { a, b, c, pa, pb, pc } = tri;
      const na = a * 3;
      // Two-sided shading: flip the normal toward the light so lighting stays
      // stable regardless of winding (painter's algorithm handles occlusion).
      const nx = normals[na], ny = normals[na + 1], nz = normals[na + 2];
      const nrx = nx * cy + nz * sy;
      const nrz = -nx * sy + nz * cy;
      const nry = ny * cx2 - nrz * sx2;
      const nrz2 = ny * sx2 + nrz * cx2;
      let diff = nrx * lx + nry * ly + nrz2 * lz2;
      if (diff < 0) diff = -(nrx * lx + nry * ly + nrz2 * lz2);
      if (diff < 0) diff = 0;
      const intensity = clamp(ambient + (1 - ambient) * diff, 0, 1.25);
      const r = Math.round(clamp(colors[na] * intensity, 0, 1) * 255);
      const g = Math.round(clamp(colors[na + 1] * intensity, 0, 1) * 255);
      const bl = Math.round(clamp(colors[na + 2] * intensity, 0, 1) * 255);
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + bl + ')';
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.lineTo(pc.x, pc.y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    lastRenderMs = nowMs() - started;
    return { triangles: tris.length, camera, elapsedMs: lastRenderMs };
  }

  let lastRenderMs = 0;
  function nowMs() {
    try {
      if (typeof performance !== 'undefined' && performance.now) return performance.now();
    } catch { /* fall through */ }
    const parts = process.hrtime();
    return parts[0] * 1e3 + parts[1] / 1e6;
  }
  function lastRenderTimeMs() { return lastRenderMs; }

  /* ------------------------------------------------------------------ *
   * Undo / redo history (bounded, snapshot based)
   * ------------------------------------------------------------------ */
  function createHistory(initial, limit) {
    const cap = clamp(Math.floor(num(limit, HISTORY_LIMIT)), 2, 500);
    const snapshots = [JSON.stringify(sanitizeAvatar(initial))];
    let index = 0;
    return {
      commit(avatar) {
        const next = JSON.stringify(sanitizeAvatar(avatar));
        if (next === snapshots[index]) return false;
        snapshots.splice(index + 1);
        snapshots.push(next);
        if (snapshots.length > cap) snapshots.shift();
        index = snapshots.length - 1;
        return true;
      },
      undo() { if (index > 0) { index--; return this.current(); } return null; },
      redo() { if (index < snapshots.length - 1) { index++; return this.current(); } return null; },
      current() { return JSON.parse(snapshots[index]); },
      canUndo() { return index > 0; },
      canRedo() { return index < snapshots.length - 1; },
      size() { return snapshots.length; }
    };
  }

  /* ------------------------------------------------------------------ *
   * Account-scoped persistence
   * ------------------------------------------------------------------ */
  const STORAGE_PREFIX = 'crushx.avatar.v1.';
  function storageKeys(userId) {
    if (typeof userId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(userId)) {
      throw new Error('INVALID_USER_ID');
    }
    return {
      current: STORAGE_PREFIX + userId + '.current',
      draft: STORAGE_PREFIX + userId + '.draft',
      presets: STORAGE_PREFIX + userId + '.presets'
    };
  }
  function memoryStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); }
    };
  }
  function browserStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch { /* denied */ }
    return memoryStorage();
  }

  function createAvatarStore(storage, userId) {
    const store = storage || browserStorage();
    const keys = storageKeys(userId);
    const readJson = (key, fallback) => {
      try {
        const raw = store.getItem(key);
        if (!raw) return fallback;
        if (raw.length > MAX_IMPORT_BYTES) return fallback;
        return JSON.parse(raw);
      } catch { return fallback; }
    };
    const writeJson = (key, value) => {
      const raw = JSON.stringify(value);
      if (raw.length > MAX_IMPORT_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
      store.setItem(key, raw);
    };
    return {
      userId,
      hasSaved() {
        try { return !!store.getItem(keys.current); } catch { return false; }
      },
      load() {
        const saved = readJson(keys.current, null);
        if (!saved) return defaultAvatar();
        const errors = validateAvatar(sanitizeAvatar(saved));
        return errors.length ? defaultAvatar() : sanitizeAvatar(saved);
      },
      save(avatar) {
        // Fail closed: invalid input is rejected, never silently clamped.
        const errors = validateAvatar(avatar);
        if (errors.length) throw new Error('INVALID_AVATAR: ' + errors[0]);
        const clean = sanitizeAvatar(avatar);
        writeJson(keys.current, clean);
        return clean;
      },
      saveDraft(avatar) { writeJson(keys.draft, sanitizeAvatar(avatar)); },
      loadDraft() {
        const draft = readJson(keys.draft, null);
        return draft ? sanitizeAvatar(draft) : null;
      },
      clearDraft() { store.removeItem(keys.draft); },
      listPresets() {
        const list = readJson(keys.presets, []);
        if (!Array.isArray(list)) return [];
        return list.filter(p => p && typeof p === 'object' && typeof p.name === 'string').slice(0, PRESET_LIMIT);
      },
      savePreset(name, avatar) {
        if (typeof name !== 'string' || !name.trim() || name.length > 40) throw new Error('INVALID_PRESET_NAME');
        const presets = this.listPresets().filter(p => p.name !== name.trim());
        presets.unshift({ name: name.trim(), avatar: sanitizeAvatar(avatar), savedAt: Date.now() });
        while (presets.length > PRESET_LIMIT) presets.pop();
        writeJson(keys.presets, presets);
        return presets;
      },
      deletePreset(name) {
        const presets = this.listPresets().filter(p => p.name !== name);
        writeJson(keys.presets, presets);
        return presets;
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Import / export
   * ------------------------------------------------------------------ */
  function exportAvatar(avatar) {
    const clean = sanitizeAvatar(avatar);
    const errors = validateAvatar(clean);
    if (errors.length) throw new Error('INVALID_AVATAR: ' + errors[0]);
    return JSON.stringify({ kind: 'crushx-avatar', version: SCHEMA_VERSION, avatar: clean }, null, 2);
  }

  function importAvatar(json) {
    if (typeof json !== 'string') return { ok: false, errors: ['import must be a JSON string'] };
    if (json.length > MAX_IMPORT_BYTES) return { ok: false, errors: ['import exceeds ' + MAX_IMPORT_BYTES + ' bytes'] };
    let parsed;
    try { parsed = JSON.parse(json); }
    catch (e) { return { ok: false, errors: ['invalid JSON: ' + e.message] }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, errors: ['import must be an object'] };
    if (parsed.kind !== 'crushx-avatar') return { ok: false, errors: ['unrecognized import kind'] };
    if (parsed.version !== SCHEMA_VERSION) return { ok: false, errors: ['unsupported import version'] };
    // Fail closed on malformed or hostile payloads; never silently repair them.
    const errors = validateAvatar(parsed.avatar);
    if (errors.length) return { ok: false, errors };
    return { ok: true, avatar: sanitizeAvatar(parsed.avatar), errors: [] };
  }

  /* ------------------------------------------------------------------ *
   * GLB (glTF 2.0 binary) export
   * ------------------------------------------------------------------ */
  function buildGLB(mesh, avatarInput) {
    const avatar = sanitizeAvatar(avatarInput || mesh.avatar);
    const vCount = mesh.vertexCount;
    const iCount = mesh.indices.length;
    const posBytes = vCount * 3 * 4;
    const nrmBytes = vCount * 3 * 4;
    const colBytes = vCount * 3 * 4;
    const idxBytes = iCount * 4;
    const binStride = 4;
    const binLength = posBytes + nrmBytes + colBytes + idxBytes;
    const binPadded = Math.ceil(binLength / binStride) * binStride;
    const bin = new ArrayBuffer(binPadded);
    const binView = new DataView(bin);
    const positions = mesh.positions;
    const normals = mesh.normals || recomputeNormals(positions, mesh.indices);
    const colors = mesh.colors;
    let off = 0;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vCount * 3; i++) {
      binView.setFloat32(off, positions[i], true);
      const m = i % 3;
      if (positions[i] < min[m]) min[m] = positions[i];
      if (positions[i] > max[m]) max[m] = positions[i];
      off += 4;
    }
    for (let i = 0; i < vCount * 3; i++) { binView.setFloat32(off, normals[i], true); off += 4; }
    for (let i = 0; i < vCount * 3; i++) { binView.setFloat32(off, colors[i], true); off += 4; }
    for (let i = 0; i < iCount; i++) { binView.setUint32(off, mesh.indices[i], true); off += 4; }

    const gltf = {
      asset: { version: '2.0', generator: 'Crush.X Avatar Core v' + SCHEMA_VERSION },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: avatar.name || 'CrushX Avatar', mesh: 0 }],
      meshes: [{
        name: 'AvatarMesh',
        primitives: [{
          attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 },
          indices: 3,
          material: 0,
          mode: 4
        }]
      }],
      materials: [{
        name: 'AvatarSkin',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 0.9
        },
        doubleSided: true
      }],
      buffers: [{ byteLength: binPadded }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
        { buffer: 0, byteOffset: posBytes, byteLength: nrmBytes, target: 34962 },
        { buffer: 0, byteOffset: posBytes + nrmBytes, byteLength: colBytes, target: 34962 },
        { buffer: 0, byteOffset: posBytes + nrmBytes + colBytes, byteLength: idxBytes, target: 34963 }
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: vCount, type: 'VEC3', min, max },
        { bufferView: 1, componentType: 5126, count: vCount, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: vCount, type: 'VEC3' },
        { bufferView: 3, componentType: 5125, count: iCount, type: 'SCALAR' }
      ]
    };

    const jsonText = JSON.stringify(gltf);
    const jsonPadded = Math.ceil((jsonText.length + 1) / 4) * 4;
    const totalLength = 12 + 8 + jsonPadded + 8 + binPadded;
    const out = new Uint8Array(totalLength);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, 0x46546c67, true);  // 'glTF'
    outView.setUint32(4, 2, true);
    outView.setUint32(8, totalLength, true);
    outView.setUint32(12, jsonPadded, true);
    outView.setUint32(16, 0x4e4f534a, true); // 'JSON'
    const jsonBytes = new TextEncoder().encode(jsonText);
    out.set(jsonBytes, 20);
    for (let i = jsonBytes.length; i < jsonPadded; i++) out[20 + i] = 0x20;
    const binChunkOffset = 20 + jsonPadded;
    outView.setUint32(binChunkOffset, binPadded, true);
    outView.setUint32(binChunkOffset + 4, 0x004e4942, true); // 'BIN\0'
    out.set(new Uint8Array(bin), binChunkOffset + 8);
    return out;
  }

  /* Independent structural validation of a GLB byte array. */
  function describeGLB(bytes) {
    const errors = [];
    if (!(bytes instanceof Uint8Array)) return { ok: false, errors: ['not a Uint8Array'] };
    if (bytes.length < 28) return { ok: false, errors: ['file too small'] };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== 0x46546c67) errors.push('bad magic');
    const version = view.getUint32(4, true);
    if (version !== 2) errors.push('unsupported version ' + version);
    const length = view.getUint32(8, true);
    if (length !== bytes.length) errors.push('length mismatch: header ' + length + ' vs actual ' + bytes.length);
    const jsonLen = view.getUint32(12, true);
    const jsonType = view.getUint32(16, true);
    if (jsonType !== 0x4e4f534a) errors.push('first chunk is not JSON');
    let gltf = null;
    try {
      gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)).replace(/\x20+$/, ''));
    } catch (e) { errors.push('JSON chunk unreadable: ' + e.message); }
    let binLength = 0;
    if (gltf) {
      const binOffset = 20 + jsonLen;
      if (binOffset + 8 <= bytes.length) {
        binLength = view.getUint32(binOffset, true);
        const binType = view.getUint32(binOffset + 4, true);
        if (binType !== 0x004e4942) errors.push('second chunk is not BIN');
        if (binOffset + 8 + binLength > bytes.length) errors.push('BIN chunk exceeds file');
      } else errors.push('missing BIN chunk');
      const buffer = gltf.buffers && gltf.buffers[0];
      if (!buffer) errors.push('missing buffers[0]');
      else if (buffer.byteLength > binLength) errors.push('buffer.byteLength exceeds BIN chunk');
      const prim = gltf.meshes && gltf.meshes[0] && gltf.meshes[0].primitives && gltf.meshes[0].primitives[0];
      if (!prim) errors.push('missing primitive');
      else {
        for (const attr of ['POSITION', 'NORMAL', 'COLOR_0']) {
          if (typeof prim.attributes[attr] !== 'number') errors.push('missing attribute ' + attr);
        }
        if (typeof prim.indices !== 'number') errors.push('missing indices accessor');
      }
      const accessors = gltf.accessors || [];
      const pos = accessors[0];
      if (!pos) errors.push('missing POSITION accessor');
      else {
        if (pos.type !== 'VEC3' || pos.componentType !== 5126) errors.push('POSITION accessor malformed');
        if (!Array.isArray(pos.min) || pos.min.length !== 3 || !Array.isArray(pos.max) || pos.max.length !== 3) errors.push('POSITION accessor missing min/max');
        else {
          for (let i = 0; i < 3; i++) {
            if (!(pos.min[i] <= pos.max[i])) errors.push('POSITION min > max on axis ' + i);
          }
        }
        const bv = (gltf.bufferViews || [])[pos.bufferView];
        if (bv && pos.count * 12 > bv.byteLength) errors.push('POSITION accessor overruns bufferView');
      }
      const idx = accessors[3];
      if (idx) {
        const bv = (gltf.bufferViews || [])[idx.bufferView];
        if (bv && idx.count * 4 > bv.byteLength) errors.push('index accessor overruns bufferView');
      }
    }
    // Verify all POSITION values are finite by scanning the BIN payload.
    if (gltf && binLength >= 12) {
      const binStart = 20 + jsonLen + 8;
      const posCount = (gltf.accessors[0] || {}).count || 0;
      for (let i = 0; i < posCount * 3; i++) {
        const v = view.getFloat32(binStart + i * 4, true);
        if (!Number.isFinite(v)) { errors.push('non-finite POSITION value at ' + i); break; }
      }
    }
    return {
      ok: errors.length === 0,
      errors,
      stats: {
        bytes: bytes.length,
        vertexCount: gltf && gltf.accessors[0] ? gltf.accessors[0].count : 0,
        indexCount: gltf && gltf.accessors[3] ? gltf.accessors[3].count : 0,
        generator: gltf && gltf.asset ? gltf.asset.generator : ''
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Named character presets (original parametric configurations)
   * ------------------------------------------------------------------ */
  const CHARACTER_PRESETS = Object.freeze({
    nova: () => {
      const a = defaultAvatar();
      a.name = 'Nova';
      a.face.shape = 'heart'; a.face.width = 0.42; a.face.chin = 0.42; a.face.cheekbone = 0.66;
      a.skin.tone = '#f3c9a8';
      a.eyes.size = 0.62; a.eyes.spacing = 0.48; a.eyes.color = '#2e6b4f'; a.eyes.browHeight = 0.62;
      a.lips.fullness = 0.66; a.lips.color = '#c96070';
      a.nose.length = 0.42; a.nose.width = 0.42;
      a.hair.style = 'long'; a.hair.color = '#4a2f1b';
      applyOutfitPreset(a, 'summer');
      a.accessories.earrings = true;
      return a;
    },
    atlas: () => {
      const a = defaultAvatar();
      a.name = 'Atlas';
      a.face.shape = 'square'; a.face.width = 0.68; a.face.jaw = 0.72; a.face.chin = 0.62; a.face.cheekbone = 0.60;
      a.skin.tone = '#c98c5e';
      a.eyes.size = 0.46; a.eyes.color = '#3b2f2f'; a.eyes.browThickness = 0.72;
      a.lips.fullness = 0.44;
      a.nose.length = 0.62; a.nose.width = 0.62; a.nose.bridge = 0.68;
      a.hair.style = 'buzz'; a.hair.color = '#14100d';
      a.facialHair.style = 'stubble'; a.facialHair.color = '#14100d';
      a.body.shoulders = 0.78; a.body.weight = 0.66; a.body.height = 0.72;
      applyOutfitPreset(a, 'sporty');
      return a;
    },
    mira: () => {
      const a = defaultAvatar();
      a.name = 'Mira';
      a.face.shape = 'oval'; a.face.width = 0.46; a.face.forehead = 0.58;
      a.skin.tone = '#96603b';
      a.eyes.size = 0.58; a.eyes.tilt = 0.64; a.eyes.color = '#5b3a1e';
      a.lips.fullness = 0.72; a.lips.color = '#a95050';
      a.nose.length = 0.52; a.nose.width = 0.55;
      a.hair.style = 'bun'; a.hair.color = '#14100d';
      applyOutfitPreset(a, 'formal');
      a.accessories.glasses = true;
      return a;
    },
    kai: () => {
      const a = defaultAvatar();
      a.name = 'Kai';
      a.face.shape = 'oblong'; a.face.width = 0.5; a.face.jaw = 0.48; a.face.chin = 0.58;
      a.skin.tone = '#eab98f';
      a.eyes.size = 0.52; a.eyes.color = '#3a6ea5'; a.eyes.browHeight = 0.44;
      a.lips.fullness = 0.48;
      a.nose.length = 0.48; a.nose.bridge = 0.56;
      a.hair.style = 'ponytail'; a.hair.color = '#2b1d12';
      applyOutfitPreset(a, 'street');
      a.accessories.bag = true;
      return a;
    }
  });

  function listCharacterPresets() {
    return Object.keys(CHARACTER_PRESETS);
  }
  function buildCharacterPreset(id) {
    const factory = CHARACTER_PRESETS[id];
    if (!factory) throw new Error('UNKNOWN_PRESET: ' + id);
    return factory();
  }

  /* Rebuild + finalize pipeline used by UI and tests. */
  function createRenderableAvatar(avatarInput, weights, options) {
    const mesh = finalizeMeshParts(buildAvatarMesh(avatarInput, options));
    applyExpression(mesh, weights || (avatarInput && avatarInput.expression && avatarInput.expression.weights) || {});
    return mesh;
  }

  return Object.freeze({
    SCHEMA_VERSION,
    SKIN_TONES, HAIR_COLORS, EYE_COLORS, FACE_SHAPES, HAIR_STYLES, FACIAL_HAIR,
    TOPS, BOTTOMS, SHOES, ACCESSORIES, OUTFIT_PRESETS, EXPRESSION_PRESETS, MOOD_EXPRESSION,
    defaultAvatar,
    validateAvatar,
    sanitizeAvatar,
    applyOutfitPreset,
    expressionForMood,
    weightsForPreset,
    weightsFromFaceSample,
    createExpressionSmoother,
    buildAvatarMesh,
    finalizeMeshParts,
    applyExpression,
    recomputeNormals,
    renderAvatarMesh,
    lastRenderTimeMs,
    projectPoint,
    defaultCamera,
    QUALITY_PROFILES,
    QUALITY_ORDER,
    qualityProfile,
    clampPixelRatio,
    createHistory,
    storageKeys,
    memoryStorage,
    browserStorage,
    createAvatarStore,
    exportAvatar,
    importAvatar,
    buildGLB,
    describeGLB,
    listCharacterPresets,
    buildCharacterPreset,
    createRenderableAvatar
  });
});
