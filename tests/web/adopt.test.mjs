/**
 * Adoption primitives and the security/reliability rules around them.
 *
 * Phase 8 asks specifically about the anonymous draft bucket: adoption by the
 * intended account only, shared-device ownership behaviour, account switching,
 * simultaneous tabs, interrupted adoption, stale writes and cross-account
 * leakage. Those are the tests below - each one is an attack or a race, not a
 * happy path.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { AdoptStorage, createAdoptAPI } from '../../web/runtime/adopt.js';
import { ScrollLedger } from '../../web/runtime/overlays.js';
import { StateStore } from '../../web/runtime/state.js';

/** In-memory localStorage stand-in shared by "tabs". */
class MemoryStorage {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed));
    this.writes = 0;
  }

  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }

  setItem(key, value) {
    this.writes += 1;
    this.map.set(key, String(value));
  }

  removeItem(key) {
    this.map.delete(key);
  }
}

const newStore = (storage, options = {}) => new StateStore({ storage, now: () => Date.now(), ...options });

/* ------------------------------------------------------------------ *
 * Scroll ledger
 * ------------------------------------------------------------------ */

test('ledger: release tokens are idempotent and depth never goes negative', () => {
  const states = [];
  const ledger = new ScrollLedger((action) => {
    states.push(action);
    return '';
  });
  const release = ledger.lock();
  assert.equal(ledger.depth, 1);
  assert.equal(release(), true);
  assert.equal(release(), false, 'second release must report failure');
  assert.equal(ledger.depth, 0);
  ledger.lock();
  ledger.lock();
  ledger.reset();
  assert.equal(ledger.depth, 0);
  assert.deepEqual(states, ['lock', 'unlock', 'lock', 'unlock']);
});

test('ledger: closing out of order still restores exactly once', () => {
  const applied = [];
  const ledger = new ScrollLedger((action) => {
    applied.push(action);
    return 'previous-value';
  });
  const a = ledger.lock();
  const b = ledger.lock();
  a();
  assert.equal(ledger.depth, 1);
  assert.deepEqual(applied, ['lock'], 'must not unlock while a surface remains');
  b();
  assert.equal(ledger.depth, 0);
  assert.deepEqual(applied, ['lock', 'unlock']);
});

/* ------------------------------------------------------------------ *
 * Module storage: stale writes, corruption, migration
 * ------------------------------------------------------------------ */

test('module storage: a stale tab cannot clobber a newer write', () => {
  const storage = new MemoryStorage();
  const tabA = new AdoptStorage({ storage, key: 'k', version: 1 });
  const tabB = new AdoptStorage({ storage, key: 'k', version: 1 });

  assert.deepEqual(tabA.write({ v: 1 }), { ok: true, revision: 1 });
  assert.deepEqual(tabB.read(), { v: 1 }); // tab B now holds revision 1
  assert.deepEqual(tabB.write({ v: 2 }), { ok: true, revision: 2 });

  const result = tabA.write({ v: 3 }); // tab A still believes it is at revision 1
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'stale_write');
  assert.equal(result.stored, 2);
  assert.deepEqual(new AdoptStorage({ storage, key: 'k', version: 1 }).read(), { v: 2 }, 'newer value was lost');
});

test('module storage: version mismatch migrates, never guesses', () => {
  const storage = new MemoryStorage({
    k: JSON.stringify({ version: 1, revision: 3, data: { old: true } }),
  });
  const migrated = new AdoptStorage({
    storage, key: 'k', version: 2,
    migrate: (data, from) => ({ ...data, migratedFrom: from }),
  });
  assert.deepEqual(migrated.read(), { old: true, migratedFrom: 1 });

  const unmigratable = new AdoptStorage({ storage, key: 'k', version: 2 });
  assert.equal(unmigratable.read('fallback'), 'fallback', 'unknown version must fall back');
});

test('module storage: corrupt data and missing storage degrade without throwing', () => {
  const storage = new MemoryStorage({ k: '{not json' });
  assert.equal(new AdoptStorage({ storage, key: 'k' }).read('default'), 'default');
  const broken = new AdoptStorage({ storage: null, key: 'k' });
  assert.equal(broken.read('default'), 'default');
  const write = broken.write({ a: 1 });
  assert.equal(write.ok, false);
  assert.equal(write.reason, 'unavailable');
});

/* ------------------------------------------------------------------ *
 * Anonymous draft bucket
 * ------------------------------------------------------------------ */

test('drafts: the anonymous bucket transfers to exactly one account and then disappears', () => {
  const store = newStore(new MemoryStorage());
  store.saveDraft('create', { caption: 'typed signed out' });

  // Signed out, the draft belongs to the local bucket only.
  assert.equal(store.draft('create')?.accountId, 'local');

  store.switchAccount('alice');
  assert.equal(store.draft('create')?.payload.caption, 'typed signed out');
  assert.equal(store.draft('create')?.accountId, 'alice', 'adoption must re-home the draft');
  assert.equal(store.envelope.drafts['local::create'], undefined, 'the local copy must not survive adoption');
  assert.deepEqual(store.listDrafts({ accountId: 'local' }), []);

  store.switchAccount('bob');
  assert.equal(store.draft('create'), null, 'a different account must not see the adopted draft');
  assert.deepEqual(store.listDrafts(), []);
});

test('drafts: adoption is one-shot - a second account cannot inherit them', () => {
  const store = newStore(new MemoryStorage());
  store.saveDraft('create', { caption: 'anonymous' });
  store.switchAccount('alice');
  assert.equal(store.draft('create')?.payload.caption, 'anonymous');
  store.switchAccount('bob');
  assert.equal(store.draft('create'), null, 'bob inherited alice\'s pre-login draft');
});

test('drafts: an interrupted adoption does not duplicate or lose the draft', () => {
  const storage = new MemoryStorage();
  const store = newStore(storage);
  store.saveDraft('create', { caption: 'interrupted' });

  store.switchAccount('alice');
  // Simulate the process dying mid-session: a fresh store reads the same storage.
  const reloaded = newStore(storage);
  reloaded.load();
  assert.equal(reloaded.draft('create', { accountId: 'alice' })?.payload.caption, 'interrupted');
  reloaded.switchAccount('alice'); // signing in again must not clone it
  const drafts = reloaded.listDrafts({ accountId: 'alice' });
  assert.equal(drafts.length, 1, `duplicated draft: ${JSON.stringify(drafts)}`);
  assert.equal(reloaded.envelope.drafts['local::create'], undefined, 'local bucket was not emptied');
});

test('drafts: signing out hides account drafts and signing back restores them', () => {
  const store = newStore(new MemoryStorage());
  store.switchAccount('alice');
  store.saveDraft('create', { caption: 'alice draft' });
  store.switchAccount(null);
  assert.equal(store.draft('create'), null, 'draft leaked while signed out');
  store.switchAccount('alice');
  assert.equal(store.draft('create')?.payload.caption, 'alice draft');
});

test('drafts: discard is scoped to one account', () => {
  const store = newStore(new MemoryStorage());
  store.switchAccount('alice');
  store.saveDraft('create', { caption: 'a' });
  store.switchAccount('bob');
  store.saveDraft('create', { caption: 'b' });
  store.discardDraft('create');
  assert.equal(store.draft('create'), null);
  store.switchAccount('alice');
  assert.equal(store.draft('create')?.payload.caption, 'a', 'bob discarded alice\'s draft');
});

/* ------------------------------------------------------------------ *
 * StateStore: simultaneous tabs and stale updates
 * ------------------------------------------------------------------ */

test('state: a stale update carrying an old revision is rejected, not applied', () => {
  const store = newStore(new MemoryStorage());
  store.switchAccount('alice');
  const base = store.envelope.revision;
  // The mutator receives a context object: { envelope, account, store }.
  const first = store.update(({ account }) => {
    account.profile = { displayName: 'first writer' };
  }, { baseRevision: base, accountId: 'alice' });
  assert.equal(first.ok, true);

  const stale = store.update(({ account }) => {
    account.profile = { displayName: 'stale writer' };
  }, { baseRevision: base, accountId: 'alice' });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale');
  assert.equal(store.conflicts.length, 1);
  assert.equal(store.envelope.accounts.alice.profile.displayName, 'first writer', 'stale mutation was applied anyway');
});

test('state: two tabs see each other\'s committed revision after reload', () => {
  const storage = new MemoryStorage();
  const tab1 = newStore(storage);
  const tab2 = newStore(storage);
  tab1.switchAccount('alice');
  tab1.saveDraft('create', { caption: 'from tab 1' });
  tab2.load();
  assert.equal(tab2.draft('create', { accountId: 'alice' })?.payload.caption, 'from tab 1');
  assert.equal(tab2.envelope.revision, tab1.envelope.revision);
});

test('state: a corrupt envelope is recovered instead of crashing the app', () => {
  const storage = new MemoryStorage({ crushx_single_file_state: '{{{{' });
  const store = newStore(storage);
  const loaded = store.load();
  assert.ok(loaded, 'load must return a usable envelope');
  assert.equal(typeof store.envelope.revision, 'number');
  store.saveDraft('create', { caption: 'after recovery' });
  assert.equal(store.draft('create')?.payload.caption, 'after recovery');
});

test('state: cleared storage resets drafts rather than resurrecting them', () => {
  const storage = new MemoryStorage();
  const store = newStore(storage);
  store.saveDraft('create', { caption: 'gone' });
  storage.removeItem(store.key); // the store's own key, not the app's legacy key
  store.load();
  assert.equal(store.draft('create'), null);
});

/* ------------------------------------------------------------------ *
 * Adopt API surface without a DOM
 * ------------------------------------------------------------------ */

test('adopt: the API is usable without a document and reports honest diagnostics', () => {
  const api = createAdoptAPI({ doc: null });
  assert.equal(api.version, 1);
  const release = api.lockScroll();
  assert.equal(api.scrollLockDepth, 1);
  release();
  assert.equal(api.scrollLockDepth, 0);
  assert.equal(api.tier(), 'balanced');
  assert.equal(api.storage('k').write({ a: 1 }).ok, false, 'no storage must not pretend to write');
  const diagnostics = api.diagnostics();
  assert.deepEqual(Object.keys(diagnostics).sort(), ['frames', 'overlays', 'scrollLock', 'tier', 'version']);
  assert.equal(typeof api.drag(null), 'function', 'drag on a missing element must return a no-op detacher');
});
