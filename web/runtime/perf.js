/**
 * AURA-X unified runtime - performance governor.
 *
 * Owns the answers to "is the device struggling, and what do we drop?" so no
 * individual screen has to guess. Signals come from real measurements
 * (frame timing, long tasks) and from browser-exposed constraints (memory,
 * battery, save-data). Thermal state is *not* exposed to the web platform; it is
 * carried as `unknown` and only updated if a native bridge supplies it.
 */

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

export class FrameMonitor {
  constructor({ capacity = 120 } = {}) {
    this.capacity = capacity;
    this.frames = [];
    this.longTasks = 0;
  }

  add(dtMs) {
    if (!Number.isFinite(dtMs) || dtMs < 0) return;
    this.frames.push(dtMs);
    if (this.frames.length > this.capacity) this.frames.shift();
    return this;
  }

  addLongTask(ms) {
    this.longTasks += 1;
    this.lastLongTaskMs = ms;
  }

  stats(targetFps = 60) {
    const frameBudget = 1000 / targetFps;
    const dropped = this.frames.filter((dt) => dt > frameBudget * 1.5).length;
    return {
      samples: this.frames.length,
      medianMs: Number(median(this.frames).toFixed(2)),
      p95Ms: (() => {
        if (!this.frames.length) return 0;
        const sorted = [...this.frames].sort((a, b) => a - b);
        return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2));
      })(),
      droppedRatio: this.frames.length ? Number((dropped / this.frames.length).toFixed(4)) : 0,
      longTasks: this.longTasks,
      estimatedFps: this.frames.length
        ? Number((1000 / Math.max(1, median(this.frames))).toFixed(1))
        : null,
    };
  }

  reset() {
    this.frames = [];
    this.longTasks = 0;
  }
}

/**
 * Priority task queue. Interaction work always runs before background work, and
 * only one heavy task runs at a time so the camera, an editor and a Unity view
 * cannot all fight for the same core.
 */
export class TaskScheduler {
  constructor({ concurrency = 1 } = {}) {
    this.concurrency = concurrency;
    this.queues = { interaction: [], visible: [], background: [] };
    this.running = 0;
    this.completed = 0;
    this.failed = 0;
  }

  enqueue(fn, { priority = 'visible', label = '' } = {}) {
    if (!this.queues[priority]) throw new Error(`unknown priority ${priority}`);
    return new Promise((resolve, reject) => {
      this.queues[priority].push({ fn, resolve, reject, label });
      // Defer the first pump to a microtask so work enqueued in the same tick
      // can still be reordered by priority (an interaction enqueued second must
      // not queue behind a background task enqueued first).
      if (!this._scheduled) {
        this._scheduled = true;
        queueMicrotask(() => {
          this._scheduled = false;
          this._pump();
        });
      }
    });
  }

  _next() {
    for (const priority of ['interaction', 'visible', 'background']) {
      if (this.queues[priority].length) return this.queues[priority].shift();
    }
    return null;
  }

  async _pump() {
    if (this.running >= this.concurrency) return;
    const task = this._next();
    if (!task) return;
    this.running += 1;
    try {
      const value = await task.fn();
      this.completed += 1;
      task.resolve(value);
    } catch (error) {
      this.failed += 1;
      task.reject(error);
    } finally {
      this.running -= 1;
      this._pump();
    }
  }

  get pending() {
    return this.queues.interaction.length + this.queues.visible.length + this.queues.background.length;
  }
}

/**
 * The governor: fuses measurements into one decision, with hysteresis so the
 * app does not oscillate between quality tiers every few seconds.
 */
export class PerformanceGovernor {
  constructor({
    env = {},
    monitor = new FrameMonitor(),
    scheduler = new TaskScheduler(),
    now = () => Date.now(),
    sustainMs = 4000,
    recoveryMs = 15000,
  } = {}) {
    this.env = env;
    this.monitor = monitor;
    this.scheduler = scheduler;
    this.now = now;
    this.sustainMs = sustainMs;
    this.recoveryMs = recoveryMs;
    this.tier = null;
    this.since = 0;
    this.decisions = [];
    this.bridge = { thermal: 'unknown', batteryLevel: null, charging: null };
  }

  /** Native bridges may push real thermal/battery state; nothing is invented. */
  updateBridgeState(patch) {
    this.bridge = { ...this.bridge, ...patch };
    return this;
  }

  evaluate({ chooseQuality, force = false } = {}) {
    const stats = this.monitor.stats();
    const pressure = {
      thermal: this.bridge.thermal,
      batteryLevel: this.bridge.batteryLevel,
      charging: this.bridge.charging,
      memoryUsedRatio: memoryUsedRatio(),
      fpsDropRatio: stats.droppedRatio,
    };
    const decision = chooseQuality(this.env, pressure);
    const t = this.now();
    if (!this.tier) {
      this.tier = decision.tier;
      this.since = t;
      this.decisions.push({ at: t, tier: this.tier, reasons: decision.reasons });
      return decision;
    }
    const rank = ['minimal', 'balanced', 'high', 'ultra'];
    const want = rank.indexOf(decision.tier);
    const have = rank.indexOf(this.tier);
    const held = t - this.since;
    const shouldChange = force ||
      (want < have && held >= this.sustainMs) ||
      (want > have && held >= this.recoveryMs);
    if (shouldChange && want !== have) {
      this.tier = decision.tier;
      this.since = t;
      this.decisions.push({ at: t, tier: this.tier, reasons: decision.reasons });
      return decision;
    }
    return { ...decision, tier: this.tier, held: true };
  }

  diagnostics() {
    return {
      tier: this.tier,
      since: this.since,
      frames: this.monitor.stats(),
      bridge: this.bridge,
      scheduler: { pending: this.scheduler.pending, completed: this.scheduler.completed, failed: this.scheduler.failed },
      decisions: this.decisions.slice(-10),
    };
  }
}

function memoryUsedRatio() {
  const perf = globalThis.performance;
  if (!perf?.memory?.usedJSHeapSize || !perf.memory.jsHeapSizeLimit) return null;
  return Number((perf.memory.usedJSHeapSize / perf.memory.jsHeapSizeLimit).toFixed(4));
}

/**
 * Caches keyed by an explicit budget so a quality change invalidates only what
 * the new tier cannot afford. Bounded: no cache grows without a cap.
 */
export class BudgetedCache {
  constructor({ capacity = 32, budgetKey = () => '' } = {}) {
    this.capacity = capacity;
    this.budgetKey = budgetKey;
    this.store = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const compound = `${this.budgetKey()}::${key}`;
    if (!this.store.has(compound)) {
      this.misses += 1;
      return undefined;
    }
    const value = this.store.get(compound);
    this.store.delete(compound);
    this.store.set(compound, value); // LRU refresh
    this.hits += 1;
    return value;
  }

  set(key, value) {
    const compound = `${this.budgetKey()}::${key}`;
    this.store.set(compound, value);
    while (this.store.size > this.capacity) {
      this.store.delete(this.store.keys().next().value);
    }
    return this;
  }

  stats() {
    return { size: this.store.size, capacity: this.capacity, hits: this.hits, misses: this.misses };
  }
}
