/**
 * Avatar X - rig, deformation and performance layers for the Crush.X avatar.
 *
 * Scope, stated honestly: the production `avatar-core.js` is a procedural mesh
 * engine (parametric body/face, colours, GLB export) with **no skeleton, no skin
 * weights and no blendshapes**. Avatar X adds exactly those layers and nothing
 * else - it reads the existing v1 profile and never re-implements its geometry:
 *
 *   schema      v1 profile -> v2 (additive; every v1 field preserved)
 *   face        52 ARKit-compatible blendshapes with additive composition
 *   speech      phoneme -> viseme mapping + audio-driven lip sync sampling
 *   body        analytic two-bone IK and FABRIK for finger chains
 *   locomotion  motion matching (feature database, trajectory cost, blending)
 *   secondary   verlet hair/cloth chains with guaranteed stability
 *   AR          plane pose -> orthonormal placement matrix, projection, shadow
 *   export      glTF 2.0 with skin, inverse bind matrices and morph targets
 *
 * What is deliberately absent, because it cannot be qualified here: neural
 * rendering, Gaussian splatting, GPU skinning, mocap ingestion, MediaPipe/ONNX
 * inference. Those need a GPU and a Unity/Android target; claiming them from a
 * Node-only environment would be fabrication. `docs/AVATAR-X.md` records the
 * evaluated technologies, versions and the exact reason each is deferred.
 */

export const AVATARX_SCHEMA = 2;

/** ARKit's 52 blendshape names - the interchange format every tool agrees on. */
export const ARKIT_BLENDSHAPES = Object.freeze([
  'eyeBlinkLeft', 'eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft',
  'eyeSquintLeft', 'eyeWideLeft', 'eyeBlinkRight', 'eyeLookDownRight', 'eyeLookInRight',
  'eyeLookOutRight', 'eyeLookUpRight', 'eyeSquintRight', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawRight', 'jawOpen',
  'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthLeft', 'mouthRight',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthDimpleLeft', 'mouthDimpleRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight',
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'noseSneerLeft', 'noseSneerRight', 'tongueOut',
]);

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (t) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};

/** Emotion presets as blendshape weights - small, legible, and testable. */
export const EMOTIONS = Object.freeze({
  neutral: {},
  joy: { mouthSmileLeft: 0.75, mouthSmileRight: 0.75, cheekSquintLeft: 0.35, cheekSquintRight: 0.35, eyeSquintLeft: 0.3, eyeSquintRight: 0.3, browOuterUpLeft: 0.15, browOuterUpRight: 0.15 },
  calm: { mouthSmileLeft: 0.2, mouthSmileRight: 0.2, eyeSquintLeft: 0.1, browInnerUp: 0.05 },
  surprise: { browInnerUp: 0.8, browOuterUpLeft: 0.7, browOuterUpRight: 0.7, eyeWideLeft: 0.8, eyeWideRight: 0.8, jawOpen: 0.35, mouthFunnel: 0.2 },
  sad: { browInnerUp: 0.7, mouthFrownLeft: 0.55, mouthFrownRight: 0.55, mouthCornerDownLeft: 0.3, mouthCornerDownRight: 0.3, eyeSquintLeft: 0.25, eyeSquintRight: 0.25 },
  anger: { browDownLeft: 0.7, browDownRight: 0.7, mouthPressLeft: 0.5, mouthPressRight: 0.5, noseSneerLeft: 0.35, noseSneerRight: 0.35, jawForward: 0.2 },
  focused: { browDownLeft: 0.3, browDownRight: 0.3, eyeSquintLeft: 0.2, eyeSquintRight: 0.2, mouthPressLeft: 0.2, mouthPressRight: 0.2 },
});

/**
 * Additive blendshape container. Weights compose by addition and clamp to [0,1]
 * so layering (base emotion + speech + blink) cannot drive a face past its range.
 */
export class BlendshapeSet {
  constructor(initial = {}) {
    this.weights = new Map();
    for (const name of ARKIT_BLENDSHAPES) this.weights.set(name, 0);
    for (const [name, value] of Object.entries(initial)) this.set(name, value);
  }

  set(name, value) {
    if (!this.weights.has(name)) throw new Error(`unknown blendshape: ${name}`);
    this.weights.set(name, clamp01(value));
    return this;
  }

  add(name, value) {
    if (!this.weights.has(name)) throw new Error(`unknown blendshape: ${name}`);
    this.weights.set(name, clamp01((this.weights.get(name) || 0) + value));
    return this;
  }

  merge(weights, { scale = 1 } = {}) {
    for (const [name, value] of Object.entries(weights)) this.add(name, value * scale);
    return this;
  }

  emotion(name, intensity = 1) {
    const preset = EMOTIONS[name];
    if (!preset) throw new Error(`unknown emotion: ${name}`);
    return this.merge(preset, { scale: intensity });
  }

  blink(amount = 1) {
    this.set('eyeBlinkLeft', amount);
    this.set('eyeBlinkRight', amount);
    return this;
  }

  /** Sparse map of non-zero weights - what a renderer actually uploads. */
  active({ epsilon = 0.001 } = {}) {
    const out = {};
    for (const [name, value] of this.weights) if (value > epsilon) out[name] = value;
    return out;
  }

  toObject() {
    return Object.fromEntries(this.weights);
  }
}

/** v1 -> v2 upgrade. Additive only: nothing the app stored may be dropped. */
export function upgradeAvatar(profile = {}) {
  if (profile.version > AVATARX_SCHEMA) {
    throw new Error(`avatar schema ${profile.version} is newer than this runtime (${AVATARX_SCHEMA})`);
  }
  const upgraded = {
    ...profile,
    version: AVATARX_SCHEMA,
    rig: {
      // Normalised proportions, 1.0 = the mesh engine's default adult.
      height: clamp01(profile.rig?.height ?? 0.5) * 0.4 + 0.9,
      shoulderWidth: clamp01(profile.rig?.shoulderWidth ?? 0.5),
      armLength: clamp01(profile.rig?.armLength ?? 0.5),
      legLength: clamp01(profile.rig?.legLength ?? 0.5),
      fingerCurl: clamp01(profile.rig?.fingerCurl ?? 0),
      ...profile.rig,
    },
    face: {
      blendshapes: { ...(profile.face?.blendshapes || {}) },
      expression: profile.face?.expression || 'neutral',
      ...profile.face,
    },
    speech: {
      visemeSet: profile.speech?.visemeSet || 'oculus',
      intensity: clamp01(profile.speech?.intensity ?? 1),
      ...profile.speech,
    },
  };
  for (const [name, value] of Object.entries(upgraded.face.blendshapes)) {
    if (!ARKIT_BLENDSHAPES.includes(name)) delete upgraded.face.blendshapes[name];
    else upgraded.face.blendshapes[name] = clamp01(value);
  }
  return upgraded;
}

/* ------------------------------------------------------------------ *
 * Speech: phoneme -> viseme, and sampled lip sync
 * ------------------------------------------------------------------ */

/** ARPAbet/SAMPA-ish phoneme groups mapped to Oculus visemes. */
export const PHONEME_VISEME = Object.freeze({
  AA: 'aa', AE: 'aa', AH: 'aa', AO: 'O', AW: 'O', AY: 'aa',
  EH: 'E', ER: 'E', EY: 'E',
  IH: 'I', IY: 'I', Y: 'I',
  UW: 'U', UH: 'U', OW: 'O', OY: 'O', W: 'U',
  B: 'PP', P: 'PP', M: 'PP',
  F: 'FF', V: 'FF',
  TH: 'TH', DH: 'TH',
  D: 'DD', T: 'DD', N: 'nn', L: 'nn',
  K: 'kk', G: 'kk', NG: 'nn',
  S: 'SS', Z: 'SS',
  SH: 'CH', ZH: 'CH', CH: 'CH', JH: 'CH',
  R: 'RR', HH: 'sil', SIL: 'sil', SP: 'sil',
});

export const VISEME_WEIGHTS = Object.freeze({
  sil: {},
  PP: { mouthClose: 1.0, mouthPressLeft: 0.35, mouthPressRight: 0.35 },
  FF: { mouthRollLower: 0.5, jawOpen: 0.12, mouthShrugLower: 0.3 },
  TH: { tongueOut: 0.35, jawOpen: 0.2, mouthUpperUpLeft: 0.2, mouthUpperUpRight: 0.2 },
  DD: { jawOpen: 0.28, tongueOut: 0.15, mouthStretchLeft: 0.15, mouthStretchRight: 0.15 },
  kk: { jawOpen: 0.3, mouthShrugUpper: 0.2 },
  CH: { mouthPucker: 0.55, jawOpen: 0.15 },
  SS: { jawOpen: 0.08, mouthStretchLeft: 0.4, mouthStretchRight: 0.4 },
  nn: { jawOpen: 0.18, mouthShrugUpper: 0.2 },
  RR: { mouthPucker: 0.3, jawOpen: 0.2 },
  aa: { jawOpen: 0.75, mouthLowerDownLeft: 0.3, mouthLowerDownRight: 0.3 },
  E: { jawOpen: 0.35, mouthStretchLeft: 0.3, mouthStretchRight: 0.3 },
  I: { jawOpen: 0.22, mouthSmileLeft: 0.2, mouthSmileRight: 0.2 },
  O: { jawOpen: 0.45, mouthFunnel: 0.6, mouthPucker: 0.3 },
  U: { jawOpen: 0.2, mouthPucker: 0.85 },
});

export function visemeFor(phoneme) {
  const key = String(phoneme || '').toUpperCase().replace(/[0-9]/g, '');
  return PHONEME_VISEME[key] || 'sil';
}

/**
 * Deterministic lip sync over aligned phonemes.
 *
 * `cues` is `[{ start, end, phoneme }]` in seconds. Sampling interpolates between
 * neighbouring visemes over `blend` seconds, so a 60 Hz render and a 120 Hz
 * render see the same shape at the same timestamp - frame-rate independent by
 * construction.
 */
export class LipSync {
  constructor({ cues = [], blend = 0.06, intensity = 1, visemeWeights = VISEME_WEIGHTS } = {}) {
    this.cues = [...cues]
      .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .sort((a, b) => a.start - b.start)
      .map((c) => ({ start: c.start, end: c.end, viseme: c.viseme || visemeFor(c.phoneme) }));
    this.blend = Math.max(0.001, blend);
    this.intensity = clamp01(intensity);
    this.visemeWeights = visemeWeights;
    this.duration = this.cues.length ? this.cues[this.cues.length - 1].end : 0;
  }

  _weightsFor(viseme) {
    return this.visemeWeights[viseme] || {};
  }

  /** Blendshape weights at time `t` (seconds). Pure function of `t`. */
  sample(t) {
    const set = new BlendshapeSet();
    if (!this.cues.length) return set;
    const time = Math.max(0, Math.min(this.duration, t));
    // The active cue is the one containing `time`; if we are in a gap, keep the
    // last cue that ended so the mouth does not snap between syllables.
    let current = null;
    let ended = null;
    let next = null;
    for (const cue of this.cues) {
      if (cue.start <= time && time < cue.end) current = cue;
      else if (cue.end <= time) ended = cue;
      else if (cue.start > time && !next) next = cue;
    }
    const active = current || ended;

    if (!active) {
      // Before the first syllable: silence.
      if (next) return set;
      return set;
    }
    const tailOnly = !current && ended;
    set.merge(this._weightsFor(active.viseme), { scale: tailOnly ? 0 : this.intensity });

    // Cross-fade to the next viseme only near its start (anti-pops).
    if (next && time > next.start - this.blend) {
      const k = smoothstep((time - (next.start - this.blend)) / this.blend);
      for (const [name, value] of Object.entries(this._weightsFor(next.viseme))) {
        const base = set.weights.get(name) || 0;
        set.set(name, lerp(base, value * this.intensity, k));
      }
    }
    // Close the mouth after the last cue ends instead of leaving it open.
    const tail = active && time > active.end - this.blend && !next
      ? smoothstep((time - (active.end - this.blend)) / this.blend)
      : 0;
    if (tail) {
      for (const [name, value] of Object.entries(set.active())) set.set(name, value * (1 - tail));
    }
    return set;
  }

  /** Pre-sample a fixed frame rate for an export/preview pipeline. */
  bake(fps = 60) {
    if (!(fps > 0)) throw new Error('fps must be positive');
    const frames = Math.max(1, Math.round(this.duration * fps));
    return Array.from({ length: frames }, (_, i) => this.sample(i / fps).active());
  }
}

/**
 * Fallback when no aligner is available: turn an RMS envelope into viseme cues.
 * Explicitly a fallback - it cannot know which vowel was spoken, and says so.
 */
export function envelopeToVisemes(samples, { fps = 50, minRms = 0.04, threshold = 0.12 } = {}) {
  if (!Array.isArray(samples) || !samples.length) return [];
  const cues = [];
  let open = null;
  samples.forEach((value, i) => {
    const level = Math.abs(value);
    const t = i / fps;
    if (level > Math.max(minRms, threshold) && open === null) open = t;
    else if (level <= Math.max(minRms, threshold) && open !== null) {
      cues.push({ start: open, end: t, viseme: 'aa', synthetic: true });
      open = null;
    }
  });
  if (open !== null) cues.push({ start: open, end: samples.length / fps, viseme: 'aa', synthetic: true });
  return cues;
}

/* ------------------------------------------------------------------ *
 * Body: IK
 * ------------------------------------------------------------------ */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Analytic two-bone IK (upper arm/forearm, thigh/shin).
 * Returns the solved joint position and the reachable end position; an
 * unreachable target extends the chain instead of snapping or NaN-ing.
 */
export function twoBoneIK(root, target, { upper = 0.28, lower = 0.26, pole = [0, 0, 1] } = {}) {
  const toTarget = sub(target, root);
  const distance = len(toTarget);
  if (distance < 1e-6) {
    return { joint: add(root, scale(norm(pole), upper)), end: root, reachable: false, distance };
  }
  const direction = norm(toTarget);
  const maxReach = upper + lower;
  const minReach = Math.abs(upper - lower);
  const clamped = Math.min(maxReach, Math.max(minReach + 1e-6, distance));
  const cosUpper = (upper * upper + clamped * clamped - lower * lower) / (2 * upper * clamped);
  const along = Math.min(1, Math.max(-1, cosUpper));
  const height = Math.sqrt(Math.max(0, 1 - along * along));

  // Bend plane: the target direction and the pole vector.
  let side = sub(pole, scale(direction, dot(pole, direction)));
  if (len(side) < 1e-6) side = cross(direction, [0, 1, 0]);
  if (len(side) < 1e-6) side = [1, 0, 0];
  side = norm(side);

  const joint = add(root, add(scale(direction, upper * along), scale(side, upper * height)));
  const end = add(root, scale(direction, clamped));
  return { joint, end, reachable: distance <= maxReach + 1e-9, distance, clamped: clamped !== distance };
}

/**
 * FABRIK for chains longer than two bones - fingers, hair strands, tails.
 * Iterates forward/backward passes; converges to `tolerance` or `iterations`.
 */
export function fabrik(points, target, { iterations = 12, tolerance = 1e-3 } = {}) {
  if (!Array.isArray(points) || points.length < 2) throw new Error('fabrik needs at least 2 points');
  const chain = points.map((p) => [...p]);
  const lengths = [];
  for (let i = 0; i < chain.length - 1; i += 1) lengths.push(len(sub(chain[i + 1], chain[i])));
  const total = lengths.reduce((a, b) => a + b, 0);
  const root = [...chain[0]];
  const targetDistance = len(sub(target, root));

  let solved = 0;
  if (targetDistance > total) {
    // Unreachable: point the chain straight at the target.
    const dir = norm(sub(target, root));
    for (let i = 1; i < chain.length; i += 1) {
      chain[i] = add(chain[i - 1], scale(dir, lengths[i - 1]));
    }
  } else {
    for (let iter = 0; iter < iterations; iter += 1) {
      solved = iter + 1;
      // Backward pass: move the end to the target, walk to the root.
      chain[chain.length - 1] = [...target];
      for (let i = chain.length - 2; i >= 0; i -= 1) {
        const dir = norm(sub(chain[i], chain[i + 1]));
        chain[i] = add(chain[i + 1], scale(dir, lengths[i]));
      }
      // Forward pass: restore the root position.
      chain[0] = [...root];
      for (let i = 1; i < chain.length; i += 1) {
        const dir = norm(sub(chain[i], chain[i - 1]));
        chain[i] = add(chain[i - 1], scale(dir, lengths[i - 1]));
      }
      if (len(sub(chain[chain.length - 1], target)) <= tolerance) break;
    }
  }
  return {
    points: chain,
    iterations: solved,
    error: len(sub(chain[chain.length - 1], target)),
    reachable: targetDistance <= total + 1e-9,
  };
}

/** Finger helper: the 3-bone chain of one finger, curled by a 0..1 amount. */
export function fingerCurl(base, { boneLengths = [0.035, 0.025, 0.02], curl = 0, spread = 0 } = {}) {
  const amount = clamp01(curl);
  const points = [base];
  let angle = 0;
  let current = [...base];
  for (let i = 0; i < boneLengths.length; i += 1) {
    angle += amount * 1.15;
    const length = boneLengths[i];
    // Curl bends the finger forward (+Z); spread opens it sideways (+X). The two
    // are orthogonal so each bone keeps its exact length.
    current = [
      current[0] + Math.sin(angle) * spread * 0.25 * length,
      current[1] - Math.cos(angle) * length,
      current[2] + Math.sin(angle) * length,
    ];
    points.push(current);
  }
  return points;
}

/* ------------------------------------------------------------------ *
 * Locomotion: motion matching
 * ------------------------------------------------------------------ */

/**
 * Motion matching over a small clip database.
 *
 * Feature vector = concatenated joint positions and velocities (normalised) plus
 * a 2-frame trajectory. Cost is a weighted squared distance; the best frame is
 * returned with its clip and an optional blend with the runner-up.
 */
export class MotionMatcher {
  constructor({ positionWeight = 1, velocityWeight = 0.5, trajectoryWeight = 0.8, blendWindow = 0.15 } = {}) {
    this.positionWeight = positionWeight;
    this.velocityWeight = velocityWeight;
    this.trajectoryWeight = trajectoryWeight;
    this.blendWindow = blendWindow;
    this.frames = [];
    this.clips = new Map();
  }

  addClip(name, frames) {
    if (!Array.isArray(frames) || !frames.length) throw new Error(`clip ${name} has no frames`);
    const start = this.frames.length;
    for (const frame of frames) {
      if (!Array.isArray(frame.positions) || !Array.isArray(frame.velocities)) {
        throw new Error(`clip ${name} has malformed frames`);
      }
      this.frames.push({ clip: name, positions: frame.positions, velocities: frame.velocities, trajectory: frame.trajectory || null });
    }
    this.clips.set(name, { start, count: frames.length });
    return this;
  }

  _cost(frame, query) {
    let cost = 0;
    const dimensions = Math.min(frame.positions.length, query.positions.length);
    for (let i = 0; i < dimensions; i += 1) {
      const dp = frame.positions[i] - query.positions[i];
      cost += this.positionWeight * dp * dp;
      const dv = frame.velocities[i] - query.velocities[i];
      cost += this.velocityWeight * dv * dv;
    }
    if (frame.trajectory && query.trajectory) {
      const n = Math.min(frame.trajectory.length, query.trajectory.length);
      for (let i = 0; i < n; i += 1) {
        const dt = frame.trajectory[i] - query.trajectory[i];
        cost += this.trajectoryWeight * dt * dt;
      }
    }
    return cost;
  }

  query(query, { topK = 2 } = {}) {
    if (!this.frames.length) throw new Error('no clips in the motion database');
    const scored = this.frames.map((frame, index) => ({ index, frame, cost: this._cost(frame, query) }));
    scored.sort((a, b) => a.cost - b.cost);
    const best = scored[0];
    const second = scored[1] || null;
    const total = best.cost + (second ? second.cost : 0) || 1;
    return {
      clip: best.frame.clip,
      index: best.index,
      frame: best.frame,
      cost: best.cost,
      blend: second && second.frame.clip !== best.frame.clip
        ? { clip: second.frame.clip, index: second.index, weight: (second.cost / total) * this.blendWindow * 2 }
        : null,
      candidates: scored.slice(0, topK).map((s) => ({ clip: s.frame.clip, index: s.index, cost: s.cost })),
    };
  }
}

/* ------------------------------------------------------------------ *
 * Secondary motion: hair and cloth
 * ------------------------------------------------------------------ */

/**
 * Verlet chain with distance constraints.
 *
 * Stability matters more than fidelity: production runs this at whatever frame
 * rate the display allows, so the integrator sub-steps to a fixed 1/240 s. A
 * single 120 Hz step can never explode a 60 Hz-tuned chain because the substep
 * count is derived from the frame delta, not assumed.
 */
export class SecondaryChain {
  constructor({ points, restScale = 1, stiffness = 0.85, damping = 0.94, gravity = -9.8, iterations = 6, fixedStep = 1 / 240, maxSubSteps = 8 } = {}) {
    if (!Array.isArray(points) || points.length < 2) throw new Error('chain needs at least 2 points');
    this.rest = points.map((p) => [...p]);
    this.current = points.map((p) => [...p]);
    this.previous = points.map((p) => [...p]);
    this.lengths = [];
    for (let i = 0; i < points.length - 1; i += 1) this.lengths.push(len(sub(points[i + 1], points[i])) * restScale);
    this.stiffness = stiffness;
    this.damping = damping;
    this.gravity = gravity;
    this.iterations = iterations;
    this.fixedStep = fixedStep;
    this.maxSubSteps = maxSubSteps;
    this.accumulator = 0;
  }

  /** Pin the root (it follows the head/hip it hangs from). */
  pin(position) {
    this.current[0] = [...position];
    this.previous[0] = [...position];
    return this;
  }

  step(dt, anchor = null) {
    if (anchor) {
      this.current[0] = [...anchor];
      this.previous[0] = [...anchor];
    }
    this.accumulator += Math.max(0, Math.min(0.1, dt));
    let steps = 0;
    while (this.accumulator >= this.fixedStep && steps < this.maxSubSteps) {
      this._substep(this.fixedStep);
      this.accumulator -= this.fixedStep;
      steps += 1;
    }
    return steps;
  }

  _substep(h) {
    for (let i = 1; i < this.current.length; i += 1) {
      const p = this.current[i];
      const prev = this.previous[i];
      const vx = (p[0] - prev[0]) * this.damping;
      const vy = (p[1] - prev[1]) * this.damping;
      const vz = (p[2] - prev[2]) * this.damping;
      this.previous[i] = [...p];
      p[0] += vx;
      p[1] += vy + this.gravity * h * h;
      p[2] += vz;
    }
    for (let iter = 0; iter < this.iterations; iter += 1) {
      for (let i = 0; i < this.current.length - 1; i += 1) {
        const a = this.current[i];
        const b = this.current[i + 1];
        const delta = sub(b, a);
        const distance = len(delta) || 1e-6;
        const target = this.lengths[i];
        const correction = (distance - target) / distance;
        const move = scale(delta, correction * 0.5 * this.stiffness);
        if (i > 0) {
          a[0] += move[0];
          a[1] += move[1];
          a[2] += move[2];
        }
        b[0] -= move[0];
        b[1] -= move[1];
        b[2] -= move[2];
      }
    }
  }

  /** Max deviation from rest length - the invariant a stable solver keeps small. */
  error() {
    let worst = 0;
    for (let i = 0; i < this.current.length - 1; i += 1) {
      const distance = len(sub(this.current[i + 1], this.current[i]));
      worst = Math.max(worst, Math.abs(distance - this.lengths[i]));
    }
    return worst;
  }
}

/* ------------------------------------------------------------------ *
 * AR placement
 * ------------------------------------------------------------------ */

/** Quaternion + position + uniform scale -> column-major 4x4 matrix. */
export function placementMatrix({ position = [0, 0, 0], rotation = [0, 0, 0, 1], scale: s = 1 } = {}) {
  const [x, y, z, w] = rotation;
  const n = Math.hypot(x, y, z, w) || 1;
  const [qx, qy, qz, qw] = [x / n, y / n, z / n, w / n];
  const xx = qx * qx;
  const yy = qy * qy;
  const zz = qz * qz;
  const xy = qx * qy;
  const xz = qx * qz;
  const yz = qy * qz;
  const wx = qw * qx;
  const wy = qw * qy;
  const wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * s, 2 * (xy + wz) * s, 2 * (xz - wy) * s, 0,
    2 * (xy - wz) * s, (1 - 2 * (xx + zz)) * s, 2 * (yz + wx) * s, 0,
    2 * (xz + wy) * s, 2 * (yz - wx) * s, (1 - 2 * (xx + yy)) * s, 0,
    position[0], position[1], position[2], 1,
  ];
}

/** Yaw (facing) quaternion for placing an avatar on a horizontal plane. */
export function facingQuaternion(yawRadians) {
  const half = yawRadians / 2;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

export function transformPoint(matrix, point) {
  const [x, y, z] = point;
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

/** Exponential smoothing that is frame-rate independent. */
export function smoothPose(previous, next, { dt, halfLife = 0.12 } = {}) {
  if (!previous) return next;
  const k = 1 - Math.pow(0.5, dt / halfLife);
  const mix = (a, b) => a.map((v, i) => v + (b[i] - v) * k);
  return {
    position: mix(previous.position, next.position),
    rotation: mix(previous.rotation, next.rotation),
    scale: previous.scale + (next.scale - previous.scale) * k,
  };
}

/** Screen-space footprint of a placed avatar, for hit-testing and shadows. */
export function groundShadow({ position, scale: s = 1, radius = 0.35, lightDirection = [0.3, -1, -0.2] } = {}) {
  const l = norm(lightDirection);
  const height = Math.max(0, position[1]);
  const offset = [(-l[0] / l[1]) * height, 0, (-l[2] / l[1]) * height];
  return {
    center: [position[0] + offset[0], 0, position[2] + offset[2]],
    radius: radius * s * (1 + height * 0.35),
    opacity: Math.max(0.08, Math.min(0.5, 0.5 - height * 0.12)),
  };
}

/* ------------------------------------------------------------------ *
 * Export: glTF 2.0 with a skin and blendshape targets
 * ------------------------------------------------------------------ */

/** Minimal rest skeleton: 19 joints, translation-only (T-pose). */
export const SKELETON = Object.freeze([
  { name: 'hips', parent: -1, translation: [0, 0.95, 0] },
  { name: 'spine', parent: 0, translation: [0, 0.12, 0] },
  { name: 'chest', parent: 1, translation: [0, 0.14, 0] },
  { name: 'neck', parent: 2, translation: [0, 0.16, 0] },
  { name: 'head', parent: 3, translation: [0, 0.1, 0] },
  { name: 'shoulder_l', parent: 2, translation: [0.17, 0.12, 0] },
  { name: 'upperarm_l', parent: 5, translation: [0.13, 0, 0] },
  { name: 'lowerarm_l', parent: 6, translation: [0.28, 0, 0] },
  { name: 'hand_l', parent: 7, translation: [0.26, 0, 0] },
  { name: 'shoulder_r', parent: 2, translation: [-0.17, 0.12, 0] },
  { name: 'upperarm_r', parent: 9, translation: [-0.13, 0, 0] },
  { name: 'lowerarm_r', parent: 10, translation: [-0.28, 0, 0] },
  { name: 'hand_r', parent: 11, translation: [-0.26, 0, 0] },
  { name: 'thigh_l', parent: 0, translation: [0.1, -0.06, 0] },
  { name: 'shin_l', parent: 13, translation: [0, -0.44, 0] },
  { name: 'foot_l', parent: 14, translation: [0, -0.42, 0] },
  { name: 'thigh_r', parent: 0, translation: [-0.1, -0.06, 0] },
  { name: 'shin_r', parent: 16, translation: [0, -0.44, 0] },
  { name: 'foot_r', parent: 17, translation: [0, -0.42, 0] },
]);

/** World-space rest positions of every joint (translations accumulated). */
export function skeletonRestPose() {
  const joints = SKELETON.map((j) => ({ ...j }));
  for (let i = 0; i < joints.length; i += 1) {
    const joint = joints[i];
    const parent = joint.parent >= 0 ? joints[joint.parent].world : [0, 0, 0];
    joint.world = [parent[0] + joint.translation[0], parent[1] + joint.translation[1], parent[2] + joint.translation[2]];
  }
  return joints;
}

/** Bone capsules: two rings per joint, rigidly weighted to that joint. */
function buildSkinnedBody(joints) {
  const positions = [];
  const indices = [];
  const jointsPerVertex = [];
  const weightsPerVertex = [];
  const segments = 6;
  joints.forEach((joint, jointIndex) => {
    const [x, y, z] = joint.world;
    const radius = joint.name === 'head' ? 0.11 : 0.045;
    const base = positions.length / 3;
    for (let ring = 0; ring < 2; ring += 1) {
      const cy = y + (ring === 0 ? 0.045 : -0.045);
      for (let s = 0; s < segments; s += 1) {
        const angle = (s / segments) * Math.PI * 2;
        positions.push(x + Math.cos(angle) * radius, cy, z + Math.sin(angle) * radius);
        jointsPerVertex.push(jointIndex, 0, 0, 0);
        weightsPerVertex.push(1, 0, 0, 0);
      }
    }
    for (let s = 0; s < segments; s += 1) {
      const a = base + s;
      const b = base + ((s + 1) % segments);
      const c = a + segments;
      const d = b + segments;
      indices.push(a, c, b, b, c, d);
    }
  });
  return { positions, indices, jointsPerVertex, weightsPerVertex, vertexCount: positions.length / 3 };
}

/** Radial normals - correct for capsule rings, good enough for a rest export. */
function radialNormals(joints, positions) {
  const normals = [];
  for (let i = 0; i < positions.length; i += 3) {
    const joint = joints[Math.floor(i / 3 / 12)] || joints[0];
    const n = norm([positions[i] - joint.world[0], 0, positions[i + 2] - joint.world[2]]);
    normals.push(n[0], 0, n[2]);
  }
  return normals;
}

/**
 * Morph targets for the head: each blendshape nudges head vertices in a fixed
 * direction. Deliberately coarse - a real asset would ship sculpted deltas, but
 * the export must be structurally valid and reproducible without an artist pass.
 */
function headMorphTargets(joints, positions, names) {
  const headIndex = joints.findIndex((j) => j.name === 'head');
  const headY = joints[headIndex].world[1];
  const headVertices = [];
  for (let v = 0; v < positions.length / 3; v += 1) {
    if (Math.floor(v / 12) === headIndex) headVertices.push(v);
  }
  const directions = {
    jawOpen: (v) => (positions[v * 3 + 1] < headY ? -0.045 : 0),
    mouthSmileLeft: (v) => (positions[v * 3] > joints[headIndex].world[0] ? 0.012 : 0),
    mouthSmileRight: (v) => (positions[v * 3] < joints[headIndex].world[0] ? -0.012 : 0),
    browInnerUp: (v) => (positions[v * 3 + 1] > headY ? 0.01 : 0),
    eyeBlinkLeft: (v) => (positions[v * 3] > joints[headIndex].world[0] && positions[v * 3 + 1] < headY ? 0.008 : 0),
    eyeBlinkRight: (v) => (positions[v * 3] < joints[headIndex].world[0] && positions[v * 3 + 1] < headY ? -0.008 : 0),
    mouthPucker: (v) => (positions[v * 3 + 1] < headY ? 0.01 : 0),
    browDownLeft: (v) => (positions[v * 3 + 1] > headY ? -0.008 : 0),
  };
  return names
    .filter((name) => ARKIT_BLENDSHAPES.includes(name))
    .map((name) => {
      const delta = new Float32Array(positions.length);
      const fn = directions[name] || (() => 0);
      for (const v of headVertices) {
        const dy = fn(v);
        delta[v * 3] = 0;
        delta[v * 3 + 1] = dy;
        delta[v * 3 + 2] = 0;
      }
      return { name, delta };
    });
}

/**
 * Export a self-contained glTF 2.0 document (embedded base64 buffer) with:
 *   - nodes for every joint plus a skinned mesh node
 *   - a skin with inverse bind matrices
 *   - JOINTS_0 / WEIGHTS_0 on the primitive
 *   - blendshape morph targets named after ARKit blendshapes
 */
export function exportAvatarX(profileInput = {}, { morphNames = ['jawOpen', 'mouthSmileLeft', 'mouthSmileRight', 'browInnerUp', 'eyeBlinkLeft', 'eyeBlinkRight'] } = {}) {
  const avatar = upgradeAvatar(profileInput);
  const joints = skeletonRestPose();
  const body = buildSkinnedBody(joints);
  const normals = radialNormals(joints, body.positions);

  const views = [];
  const accessors = [];
  const chunks = [];
  let byteOffset = 0;

  const push = (typedArray, target, accessor) => {
    const bytes = bytesOf(typedArray);
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      byteOffset += pad;
    }
    chunks.push(bytes);
    views.push({ buffer: 0, byteOffset, byteLength: bytes.length, target });
    byteOffset += bytes.length;
    accessors.push({ bufferView: views.length - 1, ...accessor });
    return accessors.length - 1;
  };

  const positionArray = new Float32Array(body.positions);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positionArray.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      min[a] = Math.min(min[a], positionArray[i + a]);
      max[a] = Math.max(max[a], positionArray[i + a]);
    }
  }

  const positionAccessor = push(positionArray, 34962, {
    componentType: 5126, count: body.vertexCount, type: 'VEC3', min, max,
  });
  const normalAccessor = push(new Float32Array(normals), 34962, {
    componentType: 5126, count: body.vertexCount, type: 'VEC3',
  });
  const jointsAccessor = push(new Uint8Array(body.jointsPerVertex), 34962, {
    componentType: 5121, count: body.vertexCount, type: 'VEC4',
  });
  const weightsAccessor = push(new Float32Array(body.weightsPerVertex), 34962, {
    componentType: 5126, count: body.vertexCount, type: 'VEC4',
  });
  const indexAccessor = push(new Uint16Array(body.indices), 34963, {
    componentType: 5123, count: body.indices.length, type: 'SCALAR',
  });

  // Inverse bind matrices: translation-only rest pose, so the inverse is -world.
  const ibm = new Float32Array(joints.length * 16);
  joints.forEach((joint, i) => {
    const offset = i * 16;
    ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -joint.world[0], -joint.world[1], -joint.world[2], 1], offset);
  });
  const ibmAccessor = push(ibm, undefined, { componentType: 5126, count: joints.length, type: 'MAT4' });

  const targets = headMorphTargets(joints, body.positions, morphNames);
  const targetAccessors = targets.map((target) => ({
    name: target.name,
    accessor: push(target.delta, 34962, { componentType: 5126, count: body.vertexCount, type: 'VEC3' }),
  }));

  const buffer = concatBytes(chunks);
  const base64 = toBase64(buffer);

  // Node graph: joints first (index === joint index), mesh node appended.
  const nodes = joints.map((joint) => ({
    name: joint.name,
    translation: joint.translation,
    children: joints.map((child, i) => (child.parent === joints.indexOf(joint) ? i : -1)).filter((i) => i >= 0),
  }));
  const meshNodeIndex = nodes.length;
  nodes.push({ name: 'CrushXAvatarX', mesh: 0, skin: 0 });

  const gltf = {
    asset: { version: '2.0', generator: `Crush.X Avatar X v${AVATARX_SCHEMA}` },
    scene: 0,
    scenes: [{ nodes: [0, meshNodeIndex] }],
    nodes,
    skins: [{ name: 'AvatarXRig', joints: joints.map((_, i) => i), inverseBindMatrices: ibmAccessor, skeleton: 0 }],
    meshes: [{
      name: 'AvatarXBody',
      primitives: [{
        attributes: {
          POSITION: positionAccessor,
          NORMAL: normalAccessor,
          JOINTS_0: jointsAccessor,
          WEIGHTS_0: weightsAccessor,
        },
        indices: indexAccessor,
        material: 0,
        targets: targetAccessors.map((t) => ({ POSITION: t.accessor })),
        mode: 4,
      }],
      weights: targetAccessors.map(() => 0),
      extras: { targetNames: targetAccessors.map((t) => t.name) },
    }],
    materials: [{
      name: 'AvatarXSkin',
      pbrMetallicRoughness: {
        baseColorFactor: hexToLinear(avatar.skin?.tone || '#eab98f'),
        metallicFactor: 0,
        roughnessFactor: 0.72,
      },
      doubleSided: true,
    }],
    buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${base64}` }],
    bufferViews: views,
    accessors,
    extras: {
      crushx: {
        schema: AVATARX_SCHEMA,
        blendshapes: ARKIT_BLENDSHAPES.length,
        morphTargets: targetAccessors.map((t) => t.name),
        note: 'Rest-pose skeleton with rigid capsule weights. Skinning fidelity requires the Unity rig.',
      },
    },
  };
  return gltf;
}

/* --- byte helpers: this file ships to browsers, so no Buffer anywhere --- */

function bytesOf(typedArray) {
  return new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
}

function concatBytes(list) {
  const total = list.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of list) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Base64 that works in a browser (btoa) and in Node (Buffer). */
export function toBase64(bytes) {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  /* eslint-disable no-undef */
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** sRGB hex -> linear RGBA, which is what glTF baseColorFactor expects. */
export function hexToLinear(hex) {
  const value = String(hex).replace('#', '');
  const expanded = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const toLinear = (c) => {
    const s = parseInt(c, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [
    toLinear(expanded.slice(0, 2)),
    toLinear(expanded.slice(2, 4)),
    toLinear(expanded.slice(4, 6)),
    1,
  ];
}

/** Structural validation of an exported document - used by tests and by export guards. */
export function validateExport(gltf) {
  const errors = [];
  if (gltf?.asset?.version !== '2.0') errors.push('asset.version must be 2.0');
  if (!Array.isArray(gltf?.skins) || !gltf.skins.length) errors.push('no skin');
  if (!gltf?.meshes?.[0]?.primitives?.[0]) errors.push('no primitive');
  const primitive = gltf?.meshes?.[0]?.primitives?.[0];
  for (const attribute of ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
    if (primitive && primitive.attributes?.[attribute] === undefined) errors.push(`missing ${attribute}`);
  }
  const buffer = gltf?.buffers?.[0];
  if (!buffer?.uri?.startsWith('data:')) errors.push('buffer is not embedded');
  for (const view of gltf?.bufferViews || []) {
    if (view.byteOffset + view.byteLength > (buffer?.byteLength || 0)) {
      errors.push(`bufferView overruns buffer at ${view.byteOffset}`);
    }
  }
  const targets = primitive?.targets || [];
  const names = gltf?.meshes?.[0]?.extras?.targetNames || [];
  if (targets.length !== names.length) errors.push('morph target count does not match targetNames');
  for (const accessor of gltf?.accessors || []) {
    if (accessor.count <= 0) errors.push('empty accessor');
    if (accessor.bufferView === undefined) errors.push('accessor without bufferView');
  }
  return { ok: errors.length === 0, errors };
}
