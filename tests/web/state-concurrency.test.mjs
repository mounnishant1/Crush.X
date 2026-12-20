/**
 * Two tabs, one storage key.
 *
 * The bug this file pins down was found in Chromium, not in theory: a tab that
 * booted a moment earlier held a stale envelope, wrote it over the newer one, and
 * the other tab's draft vanished. A stale write must merge, never overwrite.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { StateStore, mergeEnvelopes } from '../../web/runtime/state.js';

class SharedStorage {
  constructor() {
    this.map = new Map();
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

const newStore = (storage, now = () => 1000) => new StateStore({ storage, key: 'crushx_runtime_state', now });

test('a stale tab cannot overwrite another tab\'s draft', () => {
  const storage = new SharedStorage();
  const tabA = newStore(storage, () => 5000);
  const tabB = newStore(storage, () => 6000); // boots with the same (empty) envelope

  tabA.load();
  tabA.switchAccount('alice');
  tabA.saveDraft('create', { caption: 'alice only' });

  // tabB never reloaded: its revision is behind tabA's.
  assert.ok(tabB.envelope.revision < tabA.envelope.revision, 'test setup: tabB must be stale');
  tabB.switchAccount('bob');
  tabB.saveDraft('create', { caption: 'bob only' });

  const fresh = newStore(storage);
  fresh.load();
  const drafts = Object.keys(fresh.envelope.drafts).sort();
  assert.deepEqual(drafts, ['alice::create', 'bob::create'], 'both tabs\' drafts must survive');
  assert.equal(fresh.draft('create', { accountId: 'alice' }).payload.caption, 'alice only');
  assert.equal(fresh.draft('create', { accountId: 'bob' }).payload.caption, 'bob only');
});

test('the merge records the conflict instead of hiding it', () => {
  const storage = new SharedStorage();
  const tabA = newStore(storage, () => 5000);
  const tabB = newStore(storage, () => 6000);
  tabA.switchAccount('alice');
  tabA.saveDraft('create', { caption: 'alice only' });
  tabB.switchAccount('bob');
  tabB.saveDraft('create', { caption: 'bob only' });

  assert.equal(tabB.conflicts.length, 1, 'the stale write must be recorded');
  assert.equal(tabB.conflicts[0].reason, 'stale_write_merged');
  assert.ok(tabB.conflicts[0].remoteRevision >= 1);
});

test('the newer copy of a draft wins, and nothing else is dropped', () => {
  const older = { revision: 1, drafts: { 'a::create': { savedAt: 10, payload: { caption: 'old' } } }, accounts: {} };
  const newer = { revision: 4, drafts: { 'a::create': { savedAt: 20, payload: { caption: 'new' } }, 'a::note': { savedAt: 5, payload: {} } }, accounts: {} };
  const merged = mergeEnvelopes(older, newer);
  assert.equal(merged.revision, 4);
  assert.equal(merged.drafts['a::create'].payload.caption, 'new', 'newer savedAt must win');
  assert.ok(merged.drafts['a::note'], 'a draft only the other side has must be kept');

  // And the reverse direction must not resurrect the old caption.
  const mergedBack = mergeEnvelopes(newer, older);
  assert.equal(mergedBack.drafts['a::create'].payload.caption, 'new');
});

test('accounts are unioned, with the newer record winning per account', () => {
  const local = { revision: 2, accounts: { alice: { savedAt: 10, profile: { name: 'A1' } } }, drafts: {} };
  const remote = { revision: 3, accounts: { alice: { savedAt: 20, profile: { name: 'A2' } }, bob: { savedAt: 5, profile: { name: 'B' } } }, drafts: {} };
  const merged = mergeEnvelopes(local, remote);
  assert.equal(merged.accounts.alice.profile.name, 'A2');
  assert.equal(merged.accounts.bob.profile.name, 'B');
});

test('a foreign write at the same revision is still merged, not overwritten', () => {
  const storage = new SharedStorage();
  const tabA = newStore(storage, () => 5000);
  const tabB = newStore(storage, () => 6000);
  tabA.switchAccount('alice');
  tabA.saveDraft('create', { caption: 'alice only' });
  tabB.load(); // tabB now matches tabA's revision
  tabA.saveDraft('create', { caption: 'alice again' });
  // Force the equal-revision case the `>` guard missed.
  tabB.envelope.revision = tabA.envelope.revision;
  tabB.switchAccount('bob');
  tabB.saveDraft('create', { caption: 'bob only' });

  const fresh = newStore(storage);
  fresh.load();
  assert.equal(fresh.draft('create', { accountId: 'alice' })?.payload.caption, 'alice again', 'alice survived');
  assert.equal(fresh.draft('create', { accountId: 'bob' })?.payload.caption, 'bob only');
});

test('a discarded draft does not come back from the other tab', () => {
  const storage = new SharedStorage();
  const tabA = newStore(storage, () => 5000);
  const tabB = newStore(storage, () => 6000);
  tabA.switchAccount('alice');
  tabA.saveDraft('create', { caption: 'will be deleted' });
  tabB.load();
  assert.equal(tabA.discardDraft('create'), true);
  // tabB still holds the old draft in memory and writes for another reason.
  tabB.saveDraft('note', { text: 'unrelated' });

  const fresh = newStore(storage);
  fresh.load();
  assert.equal(fresh.draft('create', { accountId: 'alice' }), null, 'a deleted draft must stay deleted');
  assert.equal(fresh.draft('note', { accountId: 'alice' })?.payload.text, 'unrelated');
  assert.ok(Object.keys(fresh.envelope.tombstones).some((key) => key.endsWith('::create')));
});

test('without contention, save stays a plain incrementing write', () => {
  const storage = new SharedStorage();
  const store = newStore(storage);
  store.switchAccount('alice');
  const before = store.envelope.revision;
  store.save();
  assert.equal(store.conflicts.length, 0, 'no conflict without another tab');
  assert.ok(store.envelope.revision > before);
});

test('corrupt storage in another tab is ignored rather than merged into live state', () => {
  const storage = new SharedStorage();
  const store = newStore(storage);
  store.switchAccount('alice');
  store.saveDraft('create', { caption: 'keep me' });
  storage.setItem('crushx_runtime_state', '{not json');
  // The next save must not throw and must not read the corrupt payload as state.
  store.saveDraft('create', { caption: 'still here' });
  assert.equal(store.draft('create').payload.caption, 'still here');
  assert.equal(store.conflicts.length, 0, 'unparseable remote is not a merge conflict');
});
