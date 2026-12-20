/**
 * AURA-X unified runtime - gesture and interaction arbitration.
 *
 * DOM-free by design: the adapter feeds pointer samples in, gets decisions out.
 * That is what makes edge-swipe-back, sheet dragging, nested scrolling and
 * multi-touch coexistence testable instead of "looks fine on my phone".
 */

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Velocity tracker over recent samples, robust to jitter and frame gaps. */
export class VelocityTracker {
  constructor({ windowMs = 90, maxSamples = 8 } = {}) {
    this.windowMs = windowMs;
    this.maxSamples = maxSamples;
    this.samples = [];
  }

  add(position, time = now()) {
    this.samples.push({ position, time });
    if (this.samples.length > this.maxSamples) this.samples.shift();
    const cutoff = time - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].time < cutoff) this.samples.shift();
    return this;
  }

  /** px per second, zero when the gesture paused. */
  velocity(currentTime = now()) {
    if (this.samples.length < 2) return 0;
    const last = this.samples[this.samples.length - 1];
    if (currentTime - last.time > 120) return 0; // finger held still
    const first = this.samples[0];
    const dt = (last.time - first.time) / 1000;
    if (dt <= 0) return 0;
    return (last.position - first.position) / dt;
  }

  reset() {
    this.samples = [];
    return this;
  }
}

/**
 * Drag sessions with axis locking. Locks to the first dominant axis so a
 * vertical sheet does not hijack a horizontal carousel, and vice versa.
 */
export class DragController {
  constructor({ lockThreshold = 8, axisBias = 1.2 } = {}) {
    this.lockThreshold = lockThreshold;
    this.axisBias = axisBias;
    this.active = false;
    this.axis = null;
  }

  start({ x, y, time = now() }) {
    this.active = true;
    this.axis = null;
    this.startPoint = { x, y };
    this.startTime = time;
    this.last = { x, y, time };
    this.tracker = new VelocityTracker();
    return this;
  }

  /** @returns {{ axis: 'x'|'y'|null, dx: number, dy: number, velocity: number }} */
  move({ x, y, time = now() }) {
    if (!this.active) return { axis: null, dx: 0, dy: 0, velocity: 0 };
    const dx = x - this.startPoint.x;
    const dy = y - this.startPoint.y;
    if (!this.axis) {
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (Math.max(adx, ady) >= this.lockThreshold) {
        this.axis = adx > ady * this.axisBias ? 'x' : 'y';
      }
    }
    const primary = this.axis === 'x' ? dx : dy;
    this.tracker.add(primary, time);
    this.last = { x, y, time };
    return { axis: this.axis, dx, dy, velocity: this.tracker.velocity(time) };
  }

  end({ time = now() } = {}) {
    const velocity = this.tracker ? this.tracker.velocity(time) : 0;
    const result = {
      axis: this.axis,
      dx: this.last.x - this.startPoint.x,
      dy: this.last.y - this.startPoint.y,
      velocity,
      duration: time - this.startTime,
      wasTap: Math.hypot(this.last.x - this.startPoint.x, this.last.y - this.startPoint.y) < 6 &&
        time - this.startTime < 400,
    };
    this.active = false;
    this.axis = null;
    return result;
  }

  cancel() {
    this.active = false;
    this.axis = null;
    this.tracker?.reset();
  }
}

/**
 * Edge-swipe-back recogniser with predictive progress.
 * Only starts inside `edgeWidth` and only for horizontal intent, so it never
 * competes with horizontal carousels that begin mid-screen.
 */
export class BackGesture {
  constructor({ edgeWidth = 24, commitRatio = 0.35, commitVelocity = 380, width = 390 } = {}) {
    this.edgeWidth = edgeWidth;
    this.commitRatio = commitRatio;
    this.commitVelocity = commitVelocity;
    this.width = width;
    this.tracking = false;
    this.progress = 0;
  }

  resize(width) {
    if (Number.isFinite(width) && width > 0) this.width = width;
    return this;
  }

  start({ x, y }) {
    this.tracking = x <= this.edgeWidth;
    this.originY = y;
    this.progress = 0;
    return this.tracking;
  }

  move({ x, y }) {
    if (!this.tracking) return 0;
    const dx = Math.max(0, x);
    this.progress = Math.min(1, dx / (this.width * this.commitRatio + this.width * 0.35));
    return this.progress;
  }

  /** @returns {{ committed: boolean, cancelled: boolean, progress: number }} */
  end({ velocity = 0, dx = 0 } = {}) {
    if (!this.tracking) return { committed: false, cancelled: true, progress: 0 };
    const committed = this.progress >= 1 || velocity > this.commitVelocity;
    const cancelled = !committed;
    if (committed) this.progress = 1;
    this.tracking = false;
    return { committed, cancelled, progress: this.progress, dx };
  }
}

/**
 * Multi-touch arbitration: one owner per gesture at a time, with a priority
 * order. Prevents a pinch and a sheet drag from fighting over the same pointers.
 */
export class GestureArbiter {
  constructor(priorities = ['pinch', 'sheet', 'back', 'scroll', 'tap']) {
    this.priorities = priorities;
    this.owner = null;
  }

  claim(name, { force = false } = {}) {
    const rank = this.priorities.indexOf(name);
    if (rank === -1) throw new Error(`unknown gesture ${name}`);
    if (!this.owner) {
      this.owner = name;
      return true;
    }
    const currentRank = this.priorities.indexOf(this.owner);
    if (rank < currentRank || force) {
      this.owner = name;
      return true;
    }
    return false;
  }

  release(name) {
    if (this.owner === name) this.owner = null;
    return this.owner === null;
  }
}
