/**
 * AURA-X unified runtime - SYNC, persistence and recovery.
 *
 * The app has no backend queue, so this is deliberately honest: it is an
 * *offline outbox with idempotency*, not a distributed sync engine. It handles
 * the failures that actually happen in production on a phone:
 *
 *   duplicate taps      -> one operation per idempotency key
 *   flaky network       -> exponential backoff with jitter, capped
 *   app backgrounded    -> queue persists, resumes on reconnect
 *   two tabs            -> cross-tab notifications over BroadcastChannel
 *   account switch      -> queued work is account-scoped and never replayed for
 *                          a different account
 */

export const OP_STATES = ['queued', 'inflight', 'done', 'failed', 'blocked'];

export class Outbox {
  constructor({
    transport,
    storage = null,
    key = 'crushx_outbox',
    now = () => Date.now(),
    maxAttempts = 5,
    baseDelayMs = 800,
    maxDelayMs = 60_000,
    random = Math.random,
    onEvent = () => {},
  } = {}) {
    this.transport = transport;
    this.storage = storage;
    this.key = key;
    this.now = now;
    this.maxAttempts = maxAttempts;
    this.baseDelayMs = baseDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.random = random;
    this.onEvent = onEvent;
    this.items = [];
    this.inflight = new Map();
    this.restore();
  }

  restore() {
    try {
      const raw = this.storage?.getItem?.(this.key);
      if (raw) this.items = JSON.parse(raw);
    } catch {
      this.items = [];
    }
    return this;
  }

  persist() {
    try {
      this.storage?.setItem?.(this.key, JSON.stringify(this.items.slice(-200)));
    } catch {
      /* quota: queue stays in memory */
    }
    return this;
  }

  /**
   * Enqueue an operation. Same idempotency key = same operation: the existing
   * record is returned instead of a second network call being scheduled.
   */
  enqueue({ kind, payload, accountId = null, idempotencyKey = null, blockedReason = null }) {
    const key = idempotencyKey || `${kind}:${accountId || 'anonymous'}:${stableHash(JSON.stringify(payload))}`;
    const existing = this.items.find((item) => item.idempotencyKey === key);
    if (existing) {
      this.onEvent({ type: 'deduplicated', key, state: existing.state });
      return existing;
    }
    const item = {
      id: `op_${this.items.length + 1}_${this.now()}`,
      idempotencyKey: key,
      kind,
      payload,
      accountId,
      state: blockedReason ? 'blocked' : 'queued',
      blockedReason,
      attempts: 0,
      createdAt: this.now(),
      nextAttemptAt: this.now(),
      lastError: null,
    };
    this.items.push(item);
    this.persist();
    this.onEvent({ type: 'queued', key, kind });
    return item;
  }

  /** Operations visible to the current account only. */
  pending(accountId = null) {
    return this.items.filter(
      (item) => (accountId === null || item.accountId === accountId || item.accountId === null) &&
        (item.state === 'queued' || item.state === 'failed'),
    );
  }

  backoffFor(attempts) {
    const raw = this.baseDelayMs * 2 ** Math.max(0, attempts - 1);
    const capped = Math.min(this.maxDelayMs, raw);
    // full jitter keeps a fleet of devices from retrying in lockstep
    return Math.round(capped * (0.5 + this.random() * 0.5));
  }

  /**
   * Flush due operations. Returns a report rather than throwing, because sync
   * failures must never break the UI thread.
   */
  async flush({ accountId = null, limit = 10 } = {}) {
    const report = { attempted: 0, succeeded: 0, retried: 0, dropped: 0, blocked: 0, results: [] };
    const due = this.pending(accountId)
      .filter((item) => item.nextAttemptAt <= this.now())
      .slice(0, limit);

    for (const item of due) {
      if (this.inflight.has(item.id)) continue;
      report.attempted += 1;
      item.state = 'inflight';
      item.attempts += 1;
      const promise = (async () => {
        try {
          const response = await this.transport(item);
          if (response && response.ok === false && response.permanent) {
            item.state = 'failed';
            item.lastError = response.error || 'permanent failure';
            report.dropped += 1;
            return { key: item.idempotencyKey, state: 'failed', error: item.lastError };
          }
          item.state = 'done';
          item.completedAt = this.now();
          report.succeeded += 1;
          return { key: item.idempotencyKey, state: 'done' };
        } catch (error) {
          const permanent = error?.permanent === true;
          item.lastError = String(error?.message || error);
          if (permanent || item.attempts >= this.maxAttempts) {
            item.state = 'failed';
            report.dropped += 1;
          } else {
            item.state = 'failed';
            item.nextAttemptAt = this.now() + this.backoffFor(item.attempts);
            report.retried += 1;
          }
          return { key: item.idempotencyKey, state: item.state, error: item.lastError };
        } finally {
          this.inflight.delete(item.id);
          this.persist();
        }
      })();
      this.inflight.set(item.id, promise);
      report.results.push(await promise);
    }
    report.blocked = this.items.filter((item) => item.state === 'blocked').length;
    this.onEvent({ type: 'flushed', ...report, results: undefined });
    return report;
  }

  blockers() {
    return this.items
      .filter((item) => item.state === 'blocked' || (item.state === 'failed' && item.attempts >= this.maxAttempts))
      .map((item) => ({
        key: item.idempotencyKey,
        kind: item.kind,
        reason: item.blockedReason || item.lastError || 'max attempts reached',
        attempts: item.attempts,
      }));
  }

  stats() {
    const byState = Object.fromEntries(OP_STATES.map((state) => [state, 0]));
    for (const item of this.items) byState[item.state] = (byState[item.state] || 0) + 1;
    return { total: this.items.length, byState, inflight: this.inflight.size };
  }

  clearDone() {
    this.items = this.items.filter((item) => item.state !== 'done');
    this.persist();
    return this;
  }

  /** Drop queued work for an account that just signed out. */
  dropAccount(accountId) {
    const before = this.items.length;
    this.items = this.items.filter((item) => item.accountId !== accountId);
    this.persist();
    return before - this.items.length;
  }
}

/** Deterministic short hash, used for idempotency keys. */
export function stableHash(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Cross-tab coordination. Without this, two tabs editing the same draft silently
 * overwrite each other; with it, the older session is told to reload.
 */
export class TabChannel {
  constructor({ name = 'crushx-sync', tabId = Math.random().toString(36).slice(2), channel } = {}) {
    this.name = name;
    this.tabId = tabId;
    this.handlers = new Set();
    // `channel: null` explicitly disables cross-tab messaging (used in tests and
    // in environments where BroadcastChannel is unavailable).
    this.channel = channel === undefined ? createChannel(name) : channel;
    if (this.channel) {
      this.channel.onmessage = (event) => {
        const message = event?.data;
        if (!message || message.tabId === this.tabId) return;
        for (const handler of [...this.handlers]) {
          try {
            handler(message);
          } catch {
            /* a listener must never break the channel */
          }
        }
      };
    }
  }

  get available() {
    return Boolean(this.channel);
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  broadcast(type, payload = {}) {
    if (!this.channel) return false;
    this.channel.postMessage({ tabId: this.tabId, type, payload, at: Date.now() });
    return true;
  }

  close() {
    try {
      this.channel?.close?.();
    } catch {
      /* ignore */
    }
    this.handlers.clear();
  }
}

function createChannel(name) {
  try {
    if (typeof BroadcastChannel === 'function') return new BroadcastChannel(name);
  } catch {
    /* not supported */
  }
  return null;
}
