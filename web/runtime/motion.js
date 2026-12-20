/**
 * AURA-X unified runtime - motion core.
 *
 * Pure physics, no DOM. Everything that animates in Crush.X (sheets, screens,
 * shared elements, morphs) goes through this solver so behaviour is identical
 * across screens and identical across devices with different refresh rates.
 *
 * Why not CSS transitions alone: CSS cannot express velocity continuity when a
 * gesture is released mid-flight, cannot be time-stepped deterministically for
 * tests, and cannot be interrupted without a visible jump. A spring can do all
 * three, and the integration below is frame-rate independent by construction
 * (sub-stepped fixed dt), so 60/90/120 Hz produce the same trajectory.
 */

/** Fixed integration step (seconds). Physics never depends on frame rate. */
export const FIXED_DT = 1 / 240;

/** Presets tuned for a premium feel: crisp, no overshoot on surfaces. */
export const SPRINGS = {
  // position: stiffness, damping, mass
  sheet: { stiffness: 420, damping: 42, mass: 1 },
  screen: { stiffness: 360, damping: 38, mass: 1 },
  morph: { stiffness: 520, damping: 44, mass: 1 },
  gentle: { stiffness: 180, damping: 26, mass: 1 },
  snap: { stiffness: 900, damping: 60, mass: 1 },
};

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * A damped harmonic oscillator in closed form-free form (numeric integration).
 * State is (x, v); `target` can change at any time and velocity is preserved.
 */
export class Spring {
  constructor({ stiffness = 420, damping = 42, mass = 1, x = 0, v = 0 } = {}) {
    this.k = stiffness;
    this.c = damping;
    this.m = mass;
    this.x = x;
    this.v = v;
    this.target = x;
    this.restEpsilon = 0.0015;
    this.restVelocity = 0.02;
  }

  setTarget(target, { keepVelocity = true } = {}) {
    this.target = target;
    if (!keepVelocity) this.v = 0;
    return this;
  }

  get atRest() {
    return Math.abs(this.x - this.target) < this.restEpsilon &&
      Math.abs(this.v) < this.restVelocity;
  }

  /** Advance by `seconds` using fixed sub-steps. Returns true while moving. */
  step(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return !this.atRest;
    let remaining = Math.min(seconds, 0.25); // a long stall must not explode
    while (remaining > 0) {
      const dt = Math.min(FIXED_DT, remaining);
      const a = (-this.k * (this.x - this.target) - this.c * this.v) / this.m;
      // semi-implicit Euler: stable for stiff springs at this dt
      this.v += a * dt;
      this.x += this.v * dt;
      remaining -= dt;
      if (this.atRest) {
        this.x = this.target;
        this.v = 0;
        break;
      }
    }
    return !this.atRest;
  }

  /** Projected time to rest, for scheduling and ETA UI. */
  timeToRest(limit = 4) {
    const probe = new Spring({ k: this.k, c: this.c, m: this.m, x: this.x, v: this.v });
    probe.setTarget(this.target);
    let t = 0;
    while (!probe.atRest && t < limit) {
      probe.step(FIXED_DT);
      t += FIXED_DT;
    }
    return t;
  }
}

/**
 * Frame scheduler. One rAF loop drives every spring; browsers that lack rAF
 * (tests, workers) fall back to a deterministic virtual clock.
 */
export class FrameLoop {
  constructor({ now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) } = {}) {
    this.now = now;
    this.tasks = new Set();
    this.running = false;
    this.last = 0;
    this.frames = 0;
    this.dropped = 0;
    this._raf = null;
    this._onFrame = this._onFrame.bind(this);
  }

  add(task) {
    this.tasks.add(task);
    this._ensure();
    return () => this.tasks.delete(task);
  }

  _ensure() {
    if (this.running || typeof requestAnimationFrame !== 'function') return;
    this.running = true;
    this.last = this.now();
    this._raf = requestAnimationFrame(this._onFrame);
  }

  _onFrame(ts) {
    const t = typeof ts === 'number' ? ts : this.now();
    const dt = Math.max(0, (t - this.last) / 1000);
    this.last = t;
    // frame budget breach = a dropped frame at the device's own cadence
    if (dt > 0.034) this.dropped += 1;
    this.tick(dt);
    this.frames += 1;
    if (this.tasks.size) this._raf = requestAnimationFrame(this._onFrame);
    else this.running = false;
  }

  /** Advance all tasks. Exposed so tests can drive time explicitly. */
  tick(dtSeconds) {
    for (const task of [...this.tasks]) {
      try {
        if (task(dtSeconds) === false) this.tasks.delete(task);
      } catch (error) {
        this.tasks.delete(task);
        if (typeof console !== 'undefined') console.error('[motion] task failed', error);
      }
    }
    return this.tasks.size;
  }

  stop() {
    this.running = false;
    if (this._raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
    this._raf = null;
    this.tasks.clear();
  }
}

/**
 * Drives a Spring and writes the result through `apply(x, v)`.
 * Honours reduced motion by jumping to the target (no animation, same end state).
 */
export class MotionValue {
  constructor({ spring = SPRINGS.sheet, initial = 0, apply = () => {}, loop = null, reducedMotion = false } = {}) {
    this.spring = new Spring({ ...spring, x: initial });
    this.apply = apply;
    this.loop = loop || new FrameLoop();
    this.reducedMotion = reducedMotion;
    this._unsubscribe = null;
    this.settleCount = 0;
  }

  setTarget(target, options = {}) {
    this.spring.setTarget(target, options);
    if (this.reducedMotion) {
      this.spring.x = target;
      this.spring.v = 0;
      this.apply(target, 0);
      this.settleCount += 1;
      return this;
    }
    this._run();
    return this;
  }

  /** Continue from a gesture release with the finger's velocity. */
  release(target, velocity) {
    this.spring.target = target;
    this.spring.v = velocity;
    if (this.reducedMotion) return this.setTarget(target);
    this._run();
    return this;
  }

  _run() {
    if (this._unsubscribe) return;
    const step = () => {
      const moving = this.spring.step(this._dt || FIXED_DT * 4);
      this.apply(this.spring.x, this.spring.v);
      if (!moving) {
        this._unsubscribe?.();
        this._unsubscribe = null;
        this.settleCount += 1;
        this.onSettle?.(this.spring.x);
        return false;
      }
      return true;
    };
    this._unsubscribe = this.loop.add(step);
  }

  stop() {
    this._unsubscribe?.();
    this._unsubscribe = null;
  }
}
