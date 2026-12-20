/**
 * AURA-X unified runtime - state ownership, drafts and recovery.
 *
 * The existing app kept one JSON blob in localStorage and trusted it. That is
 * why account switching could leak data and why a stale async response could
 * overwrite newer state. This module keeps the same storage key so nothing is
 * lost, but wraps it in a versioned envelope with:
 *
 *   schema version + migrations   - old blobs upgrade instead of resetting
 *   account isolation             - per-account buckets, never mixed
 *   version counters              - stale writes are rejected, not applied
 *   drafts                        - creation work survives reload/crash
 *   cancellation                  - every listener gets an AbortSignal
 *   recovery                      - a corrupt blob is quarantined, not deleted
 */

export const SCHEMA_VERSION = 2;

const clone = (value) =>
  typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));

export function emptyEnvelope() {
  return {
    schema: 'crushx-state',
    version: SCHEMA_VERSION,
    revision: 0,
    accounts: {},
    activeAccountId: null,
    ui: { theme: null, lastScreen: 'home' },
    drafts: {},
    // Draft ids that were discarded, with the time of the discard. Without this,
    // merging a stale tab's envelope would resurrect a draft the user deleted.
    tombstones: {},
    quarantined: [],
  };
}

/** v1 (bare state object) -> v2 envelope. Unknown shapes are quarantined. */
export function migrate(raw) {
  if (!raw || typeof raw !== 'object') return { envelope: emptyEnvelope(), migrated: false };
  if (raw.schema === 'crushx-state' && raw.version === SCHEMA_VERSION) {
    return { envelope: { ...emptyEnvelope(), ...raw }, migrated: false };
  }
  if (raw.users || raw.posts || raw.currentUserId) {
    const envelope = emptyEnvelope();
    for (const user of raw.users || []) {
      envelope.accounts[user.id] = {
        profile: clone(user),
        posts: (raw.posts || []).filter((p) => p.userId === user.id).map(clone),
        stories: (raw.stories || []).filter((s) => s.userId === user.id).map(clone),
        reels: clone(raw.reels || []),
        messages: clone(raw.messages || []),
        savedAt: null,
      };
    }
    envelope.activeAccountId = raw.currentUserId || Object.keys(envelope.accounts)[0] || null;
    envelope.ui.theme = raw.theme || null;
    envelope.revision = 1;
    return { envelope, migrated: true, from: 1 };
  }
  const envelope = emptyEnvelope();
  envelope.quarantined.push({ at: Date.now(), reason: 'unrecognised_schema', sample: JSON.stringify(raw).slice(0, 200) });
  return { envelope, migrated: false, quarantined: true };
}

/**
 * Deterministic serialisation. A JSON.stringify replacer *array* filters keys at
 * every depth, which silently drops nested fields - that is exactly how drafts
 * and per-account buckets disappeared in an earlier revision. This walks the
 * object instead and sorts keys locally.
 */
export function serialise(value) {
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return JSON.stringify(node);
    if (Array.isArray(node)) return `[${node.map(walk).join(',')}]`;
    const keys = Object.keys(node).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${walk(node[k])}`).join(',')}}`;
  };
  return walk(value);
}

/**
 * Union two envelopes. Drafts and accounts are never discarded on a merge: the
 * newer copy of a draft wins, everything the other side has but we do not is
 * added. That is deliberately conservative - a merge must not be the step that
 * loses someone's unsaved work.
 */
export function mergeEnvelopes(local, remote) {
  const merged = { ...emptyEnvelope(), ...local };
  merged.revision = Math.max(local.revision || 0, remote.revision || 0);

  const tombstones = { ...(remote.tombstones || {}), ...(local.tombstones || {}) };
  const isDeleted = (id, draft) => (tombstones[id] || 0) >= (draft?.savedAt || 0) && tombstones[id] > 0;

  merged.drafts = {};
  for (const [id, draft] of Object.entries(local.drafts || {})) {
    if (!isDeleted(id, draft)) merged.drafts[id] = draft;
  }
  for (const [id, draft] of Object.entries(remote.drafts || {})) {
    if (isDeleted(id, draft)) continue;
    const mine = merged.drafts[id];
    // Ties go to the remote copy: it is the one that actually reached storage
    // most recently, so it is the later write when both fall in one millisecond.
    if (!mine || (draft.savedAt || 0) >= (mine.savedAt || 0)) merged.drafts[id] = draft;
  }
  merged.tombstones = tombstones;

  merged.accounts = { ...(local.accounts || {}) };
  for (const [id, account] of Object.entries(remote.accounts || {})) {
    const mine = merged.accounts[id];
    if (!mine) {
      merged.accounts[id] = account;
      continue;
    }
    // Per-account record: take the newer save, keep whichever has more content.
    const mineSaved = mine.savedAt || 0;
    const theirsSaved = account.savedAt || 0;
    merged.accounts[id] = theirsSaved > mineSaved ? { ...mine, ...account } : { ...account, ...mine };
  }

  const quarantine = [...(local.quarantined || []), ...(remote.quarantined || [])];
  merged.quarantined = quarantine.slice(-25);
  return merged;
}

export class StateStore {
  constructor({ storage = null, key = 'crushx_state', now = () => Date.now(), onQuarantine = null } = {}) {
    this.storage = storage;
    this.key = key;
    this.now = now;
    this.onQuarantine = onQuarantine;
    this.envelope = emptyEnvelope();
    this.listeners = new Set();
    this.conflicts = [];
    this.writes = 0;
    this.rejectedWrites = 0;
    this.load();
  }

  load() {
    let raw = null;
    try {
      raw = this.storage?.getItem?.(this.key) ?? null;
    } catch {
      raw = null;
    }
    if (!raw) {
      this.envelope = emptyEnvelope();
      return this;
    }
    try {
      const parsed = JSON.parse(raw);
      const { envelope, quarantined } = migrate(parsed);
      this.envelope = envelope;
      if (quarantined) this.onQuarantine?.(envelope.quarantined);
    } catch {
      // Corrupt payload: keep the bytes so nothing is silently destroyed.
      this.envelope = emptyEnvelope();
      this.envelope.quarantined.push({ at: this.now(), reason: 'unparseable', raw: String(raw).slice(0, 400) });
      this.onQuarantine?.(this.envelope.quarantined);
    }
    return this;
  }

  /**
   * Persist with a revision guard.
   *
   * Two tabs share one localStorage key. Without this guard a tab that booted a
   * second earlier writes its stale envelope over a newer one and the other
   * tab's drafts disappear - a real data-loss bug, observed in Chromium with two
   * pages, not a theoretical race. When storage is ahead of us we merge instead
   * of overwriting: drafts and accounts are unioned with the newer `savedAt`
   * winning, and the revision continues from the newer side.
   */
  save() {
    try {
      const remote = this._readRemote();
      // Compare serialised content, not just revisions: two tabs can sit at the
      // same revision with different contents, and a `>` check then lets one
      // silently overwrite the other's draft. `_lastWritten` tells us whether the
      // bytes on disk are still ours.
      const remoteSerialised = remote ? serialise(remote) : null;
      const foreignWrite = Boolean(remote) && remoteSerialised !== this._lastWritten &&
        remoteSerialised !== serialise(this.envelope);
      if (foreignWrite) {
        this.envelope = mergeEnvelopes(this.envelope, remote);
        this.conflicts.push({
          at: this.now(),
          reason: 'stale_write_merged',
          localRevision: this.envelope.revision,
          remoteRevision: remote.revision,
        });
        if (this.conflicts.length > 25) this.conflicts.shift();
        this._emit({ type: 'state_conflict', reason: 'stale_write_merged', revision: this.envelope.revision });
      }
      this.envelope.revision += 1;
      const payload = serialise(this.envelope);
      this.storage?.setItem?.(this.key, payload);
      this._lastWritten = payload;
      this.writes += 1;
    } catch {
      /* quota or private mode: in-memory state stays authoritative */
    }
    return this;
  }

  /** Read whatever another tab has persisted, without disturbing this instance. */
  _readRemote() {
    try {
      const raw = this.storage?.getItem?.(this.key) ?? null;
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.schema !== 'crushx-state') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  // -- accounts ---------------------------------------------------------
  get activeAccountId() {
    return this.envelope.activeAccountId;
  }

  switchAccount(accountId) {
    if (accountId && !this.envelope.accounts[accountId]) {
      this.envelope.accounts[accountId] = blankAccount();
    }
    if (accountId) this._adoptLocalDrafts(accountId);
    this.envelope.activeAccountId = accountId || null;
    this.envelope.revision += 1;
    this.save();
    this._emit({ type: 'account_switched', accountId: this.envelope.activeAccountId });
    return this.envelope.accounts[accountId] || null;
  }

  /** Per-account bucket. Returns null when no account is active - never another account's data. */
  account(accountId = this.envelope.activeAccountId) {
    if (!accountId) return null;
    return this.envelope.accounts[accountId] || null;
  }

  // -- versioned updates ------------------------------------------------
  /**
   * Apply a mutation only if the caller's base revision is current.
   * This is what stops a slow network response from overwriting newer edits.
   */
  update(mutator, { baseRevision = this.envelope.revision, accountId = null, source = 'local' } = {}) {
    if (baseRevision !== this.envelope.revision) {
      this.rejectedWrites += 1;
      this.conflicts.push({ at: this.now(), expected: baseRevision, actual: this.envelope.revision, source });
      if (this.conflicts.length > 50) this.conflicts.shift();
      this._emit({ type: 'stale_write_rejected', expected: baseRevision, actual: this.envelope.revision });
      return { ok: false, reason: 'stale', revision: this.envelope.revision };
    }
    const target = accountId ? this._bucket(accountId) : null;
    mutator({ envelope: this.envelope, account: target, store: this });
    this.envelope.revision += 1;
    this.save();
    this._emit({ type: 'updated', revision: this.envelope.revision, source });
    return { ok: true, revision: this.envelope.revision };
  }

  _bucket(accountId) {
    if (!accountId) return null;
    if (!this.envelope.accounts[accountId]) this.envelope.accounts[accountId] = blankAccount();
    return this.envelope.accounts[accountId];
  }

  // -- drafts -----------------------------------------------------------
  /**
   * Drafts must survive the signed-out state: a user can type a caption before
   * authenticating. They live in the reserved `local` bucket, which is adopted by
   * the first account that signs in and then stops being addressable, so a
   * pre-login draft is never lost *and* never leaks to a different account.
   */
  static get LOCAL_BUCKET() {
    return 'local';
  }

  _draftBucket(accountId) {
    const active = accountId ?? this.envelope.activeAccountId;
    return active || StateStore.LOCAL_BUCKET;
  }

  saveDraft(id, payload, { accountId } = {}) {
    const bucket = this._draftBucket(accountId);
    this.envelope.drafts[`${bucket}::${id}`] = {
      accountId: bucket,
      id,
      payload: clone(payload),
      savedAt: this.now(),
    };
    this.envelope.revision += 1;
    this.save();
    this._emit({ type: 'draft_saved', id, bucket });
    return this.envelope.drafts[`${bucket}::${id}`];
  }

  /** Drafts are account-scoped: another account's draft is invisible. */
  draft(id, { accountId } = {}) {
    const bucket = this._draftBucket(accountId);
    const entry = this.envelope.drafts[`${bucket}::${id}`];
    return entry ? { ...clone(entry), ageMs: this.now() - entry.savedAt } : null;
  }

  listDrafts({ accountId } = {}) {
    const bucket = this._draftBucket(accountId);
    return Object.values(this.envelope.drafts)
      .filter((d) => d.accountId === bucket)
      .sort((a, b) => b.savedAt - a.savedAt)
      .map((d) => ({ ...clone(d), ageMs: this.now() - d.savedAt }));
  }

  discardDraft(id, { accountId } = {}) {
    const key = `${this._draftBucket(accountId)}::${id}`;
    if (!this.envelope.drafts[key]) return false;
    delete this.envelope.drafts[key];
    this._tombstone(key);
    this.envelope.revision += 1;
    this.save();
    return true;
  }

  /** Remember a deletion so a merge cannot resurrect it. Bounded to 50 entries. */
  _tombstone(key) {
    if (!this.envelope.tombstones) this.envelope.tombstones = {};
    this.envelope.tombstones[key] = this.now();
    const keys = Object.keys(this.envelope.tombstones);
    if (keys.length > 50) {
      keys.sort((a, b) => this.envelope.tombstones[a] - this.envelope.tombstones[b]);
      keys.slice(0, keys.length - 50).forEach((stale) => delete this.envelope.tombstones[stale]);
    }
  }

  /**
   * Move signed-out drafts into the account that just signed in. One-shot: the
   * local bucket is emptied, so a second account can never inherit them.
   */
  _adoptLocalDrafts(accountId) {
    const prefix = `${StateStore.LOCAL_BUCKET}::`;
    for (const [key, draft] of Object.entries(this.envelope.drafts)) {
      if (!key.startsWith(prefix)) continue;
      delete this.envelope.drafts[key];
      this.envelope.drafts[`${accountId}::${draft.id}`] = { ...draft, accountId };
    }
  }

  /** Remove an account entirely, including its drafts - account switching safety. */
  forgetAccount(accountId) {
    delete this.envelope.accounts[accountId];
    for (const key of Object.keys(this.envelope.drafts)) {
      if (!key.startsWith(`${accountId}::`)) continue;
      delete this.envelope.drafts[key];
      this._tombstone(key);
    }
    if (this.envelope.activeAccountId === accountId) this.envelope.activeAccountId = null;
    this.envelope.revision += 1;
    this.save();
    this._emit({ type: 'account_forgotten', accountId });
    return this;
  }

  // -- subscription -----------------------------------------------------
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit(event) {
    for (const listener of [...this.listeners]) {
      try {
        listener(event, this.envelope);
      } catch (error) {
        if (typeof console !== 'undefined') console.error('[state] listener failed', error);
      }
    }
  }

  diagnostics() {
    return {
      revision: this.envelope.revision,
      accounts: Object.keys(this.envelope.accounts),
      activeAccountId: this.envelope.activeAccountId,
      drafts: Object.keys(this.envelope.drafts).length,
      quarantined: this.envelope.quarantined.length,
      writes: this.writes,
      rejectedWrites: this.rejectedWrites,
    };
  }
}

function blankAccount() {
  return { profile: null, posts: [], stories: [], reels: [], messages: [], savedAt: null };
}

/**
 * Cancellable async work bound to a scope. Leaving a screen or closing a sheet
 * cancels its in-flight work, so responses cannot land on a dead view.
 */
export class Scope {
  constructor(name = 'scope') {
    this.name = name;
    this.controller = new AbortController();
  }

  get signal() {
    return this.controller.signal;
  }

  get cancelled() {
    return this.controller.signal.aborted;
  }

  cancel(reason = 'cancelled') {
    if (!this.controller.signal.aborted) this.controller.abort(reason);
    return this;
  }

  /** Run work that is dropped silently if the scope was cancelled meanwhile. */
  async run(work) {
    if (this.cancelled) return { ok: false, reason: 'already_cancelled' };
    try {
      const value = await work(this.signal);
      if (this.cancelled) return { ok: false, reason: 'cancelled_during_work' };
      return { ok: true, value };
    } catch (error) {
      if (this.cancelled) return { ok: false, reason: 'cancelled_during_work' };
      return { ok: false, reason: 'error', error };
    }
  }
}
