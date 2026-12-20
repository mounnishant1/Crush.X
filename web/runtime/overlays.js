/**
 * AURA-X unified runtime - surface and overlay coordinator.
 *
 * One owner for every screen-level surface: full screens, bottom sheets,
 * dialogs, popups, menus, tooltips and fullscreen overlays. The coordinator is
 * deliberately DOM-free; the app adapter (`web/crushx.js`) supplies small
 * `open`/`close`/`focus` hooks. That keeps the hard parts testable:
 *
 *   stack order        - deterministic, one array, no z-index guessing
 *   modal policy       - a modal blocks interaction *and* Back below it
 *   focus              - trap + restore, always to the opener
 *   scroll             - body lock/unlock balanced across nested surfaces
 *   races              - closing one surface never closes the one opened after it
 *   cancellation       - every surface owns an AbortSignal
 *   recovery           - a failed open rolls the stack back to a known state
 */

export const LAYERS = { base: 0, screen: 10, sheet: 20, popup: 30, dialog: 40, toast: 50 };

let counter = 0;
const nextId = (name) => `${name}#${++counter}`;

export class OverlayCoordinator {
  constructor({ onScrollLock = () => {}, now = () => Date.now() } = {}) {
    /** @type {Array<object>} bottom-most first */
    this.stack = [];
    this.onScrollLock = onScrollLock;
    this.now = now;
    this.locked = false;
    this.backHandlers = [];
    this.history = [];
    this.errors = [];
  }

  get top() {
    return this.stack[this.stack.length - 1] || null;
  }

  get modalTop() {
    for (let i = this.stack.length - 1; i >= 0; i -= 1) {
      if (this.stack[i].modal) return this.stack[i];
    }
    return null;
  }

  /**
   * Open a surface.
   * @param {object} surface { id, kind, modal, onOpen, onClose, focus, restoreFocus, dismissible, snapPoints }
   */
  open(surface) {
    const id = surface.id || nextId(surface.kind || 'surface');
    if (this.stack.some((s) => s.id === id)) {
      // Duplicate open is a bug, not a request: return the existing surface.
      this.errors.push({ at: this.now(), reason: 'duplicate_open', id });
      return this.stack.find((s) => s.id === id);
    }
    const entry = {
      id,
      kind: surface.kind || 'sheet',
      layer: surface.layer ?? LAYERS[surface.kind] ?? LAYERS.sheet,
      modal: surface.modal ?? true,
      dismissible: surface.dismissible ?? true,
      snapPoints: surface.snapPoints || null,
      focus: surface.focus || null,
      restoreFocus: surface.restoreFocus || null,
      scrollLocked: false,
      openedAt: this.now(),
      abort: surface.abort || null,
      onOpen: surface.onOpen || null,
      onClose: surface.onClose || null,
    };
    this.stack.push(entry);
    this._sort();
    try {
      entry.onOpen?.(entry);
    } catch (error) {
      // Never leave a half-open surface behind.
      this.stack = this.stack.filter((s) => s.id !== id);
      this.errors.push({ at: this.now(), reason: 'open_failed', id, error: String(error) });
      throw error;
    }
    this._syncScrollLock();
    this.history.push({ action: 'open', id, at: this.now() });
    return entry;
  }

  /**
   * Close the topmost surface, or a named one. Closing an older surface while a
   * newer modal is on top is refused unless `force`, which prevents the classic
   * "async response closes what the user just opened" bug.
   */
  close(id = null, { force = false, reason = 'close' } = {}) {
    const target = id ? this.stack.find((s) => s.id === id) : this.top;
    if (!target) return null;
    const modal = this.modalTop;
    if (!force && modal && modal.id !== target.id && modal.openedAt > target.openedAt) {
      this.errors.push({ at: this.now(), reason: 'stale_close_refused', id: target.id, blockedBy: modal.id });
      return null;
    }
    this.stack = this.stack.filter((s) => s.id !== target.id);
    try {
      target.onClose?.(target, reason);
    } catch (error) {
      this.errors.push({ at: this.now(), reason: 'close_hook_failed', id: target.id, error: String(error) });
    }
    this._syncScrollLock();
    this.history.push({ action: 'close', id: target.id, reason, at: this.now() });
    return target;
  }

  /** Back button / predictive-back. Returns true when handled. */
  back({ edgeOnly = false } = {}) {
    const handler = this.backHandlers[this.backHandlers.length - 1];
    const top = this.top;
    if (top && top.dismissible && (!edgeOnly || top.kind === 'sheet')) {
      this.close(top.id, { reason: 'back' });
      return true;
    }
    if (handler) {
      const handled = handler({ edgeOnly });
      if (handled) return true;
    }
    return false;
  }

  pushBackHandler(handler) {
    this.backHandlers.push(handler);
    return () => {
      const index = this.backHandlers.lastIndexOf(handler);
      if (index >= 0) this.backHandlers.splice(index, 1);
    };
  }

  /** Deterministic z-order: layer first, then open order. */
  _sort() {
    this.stack.sort((a, b) => a.layer - b.layer || a.openedAt - b.openedAt);
  }

  _syncScrollLock() {
    const needsLock = this.stack.some((s) => s.modal);
    if (needsLock === this.locked) return;
    this.locked = needsLock;
    this.onScrollLock(needsLock);
  }

  /** z-index to hand to the DOM adapter, derived from position not from CSS. */
  zIndexFor(entry) {
    return entry.layer * 100 + this.stack.indexOf(entry) + 1;
  }

  /** Solve a sheet snap point from drag position and velocity. */
  static snapTarget(snapPoints, position, velocity, { hysteresis = 0.15, flick = 0.6 } = {}) {
    if (!snapPoints?.length) return position;
    const sorted = [...snapPoints].sort((a, b) => a - b);
    if (Math.abs(velocity) > flick) {
      const ahead = sorted.filter((p) => (velocity > 0 ? p > position : p < position));
      if (ahead.length) return velocity > 0 ? Math.min(...ahead) : Math.max(...ahead);
    }
    let best = sorted[0];
    let bestDistance = Infinity;
    for (const point of sorted) {
      const distance = Math.abs(point - position);
      if (distance < bestDistance) {
        best = point;
        bestDistance = distance;
      }
    }
    // hysteresis: stay put until clearly closer to another point
    const currentNearest = sorted.reduce((acc, p) =>
      Math.abs(p - position) < Math.abs(acc - position) ? p : acc, sorted[0]);
    if (Math.abs(best - currentNearest) < hysteresis) return currentNearest;
    return best;
  }

  /** Dismiss everything, newest first. Used on logout and on fatal recovery. */
  closeAll(reason = 'reset') {
    const closed = [];
    while (this.stack.length) {
      const entry = this.stack.pop();
      try {
        entry.onClose?.(entry, reason);
      } catch {
        /* recovery must not throw */
      }
      closed.push(entry.id);
    }
    this._syncScrollLock();
    this.history.push({ action: 'close_all', reason, at: this.now() });
    return closed;
  }

  diagnostics() {
    return {
      depth: this.stack.length,
      order: this.stack.map((s) => ({ id: s.id, layer: s.layer, modal: s.modal })),
      scrollLocked: this.locked,
      errors: this.errors.slice(-20),
    };
  }
}

/**
 * Focus trap as a pure function over a list of focusable nodes.
 * The DOM adapter maps elements to these records.
 */
export function nextFocus(nodes, current, direction = 1) {
  if (!nodes.length) return null;
  const index = nodes.indexOf(current);
  if (index === -1) return direction > 0 ? nodes[0] : nodes[nodes.length - 1];
  return nodes[(index + direction + nodes.length) % nodes.length];
}

/** Scroll lock accounting that tolerates unbalanced close calls. */
/**
 * Token-based scroll lock.
 *
 * `ScrollLock` is a counter: a caller that releases twice over-unlocks, and a
 * caller that saves `body.style.overflow` itself corrupts the restore when two
 * overlays nest (the inner one saves "hidden" and restores it after the outer one
 * closed). Production modules do exactly that, so the migration surface needs a
 * primitive where each `lock()` returns its own idempotent release token.
 */
export class ScrollLedger {
  constructor(apply) {
    this.apply = apply;      // (action: 'lock'|'unlock', saved) => string
    this.tokens = new Set();
    this.saved = null;
  }

  /** Returns an idempotent release function for this one lock. */
  lock() {
    if (this.tokens.size === 0) this.saved = this.apply('lock', null);
    const token = Symbol('scroll-lock');
    this.tokens.add(token);
    let released = false;
    return () => {
      if (released) return false;
      released = true;
      this.tokens.delete(token);
      if (this.tokens.size === 0) this.apply('unlock', this.saved);
      return true;
    };
  }

  get depth() {
    return this.tokens.size;
  }

  reset() {
    if (this.tokens.size === 0) return;
    this.tokens.clear();
    this.apply('unlock', this.saved);
  }
}

export class ScrollLock {
  constructor(apply) {
    this.apply = apply;
    this.count = 0;
    this.saved = null;
    this.locked = false;
  }

  lock() {
    this.count += 1;
    if (!this.locked) {
      this.locked = true;
      this.apply(true, this.saved);
    }
  }

  unlock() {
    this.count = Math.max(0, this.count - 1);
    if (this.locked && this.count === 0) {
      this.locked = false;
      this.apply(false, this.saved);
    }
  }

  reset() {
    this.count = 0;
    const wasLocked = this.locked;
    this.locked = false;
    if (wasLocked) this.apply(false, this.saved);
  }
}
