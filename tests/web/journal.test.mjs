/**
 * Draft journal: crash safety for editing sessions.
 *
 * A store keeps the latest draft. A journal keeps the steps, so a killed tab or
 * an Android process death costs one step instead of the session. These tests are
 * about what happens when storage is broken: torn tails, corrupt bytes, quota
 * failures, trims, and a payload that cannot be serialised at all.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { DraftJournal } from '../../web/runtime/editing.js';

class MemoryStorage {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed));
    this.writes = 0;
    this.failWrites = false;
  }

  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }

  setItem(key, value) {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.writes += 1;
    this.map.set(key, String(value));
  }

  removeItem(key) {
    this.map.delete(key);
  }
}

test('entries are appended in order and survive a reload', () => {
  const storage = new MemoryStorage();
  const journal = new DraftJournal({ storage, now: () => 1000 });
  journal.append('clip.add', { id: 'c1' });
  journal.append('clip.trim', { id: 'c1', start: 2 });
  journal.append('text.add', { id: 't1', text: 'hello' });

  const reloaded = new DraftJournal({ storage });
  assert.deepEqual(reloaded.replay().map((step) => step.kind), ['clip.add', 'clip.trim', 'text.add']);
  assert.deepEqual(reloaded.replay().map((step) => step.seq), [1, 2, 3]);
  assert.equal(reloaded.lastSeq, 3);
});

test('replay can start from a sequence number and filter by kind', () => {
  const journal = new DraftJournal({ storage: new MemoryStorage() });
  journal.append('clip.add', { id: 'c1' });
  journal.append('clip.trim', { id: 'c1' });
  journal.append('text.add', { id: 't1' });
  assert.deepEqual(journal.replay({ from: 1 }).map((s) => s.seq), [2, 3]);
  assert.deepEqual(journal.replay({ kinds: ['text.add'] }).map((s) => s.kind), ['text.add']);
});

test('a torn tail is dropped instead of replayed as valid content', () => {
  const storage = new MemoryStorage();
  const journal = new DraftJournal({ storage });
  journal.append('clip.add', { id: 'c1' });
  journal.append('clip.trim', { id: 'c1', start: 4 });
  const raw = JSON.parse(storage.getItem('crushx_draft_journal'));
  // Simulate a half-written entry: the payload changed after the checksum.
  raw.entries[1].payload.start = 999;
  storage.setItem('crushx_draft_journal', JSON.stringify(raw));

  const recovered = new DraftJournal({ storage });
  assert.equal(recovered.entries.length, 1, 'the altered entry and everything after it must be dropped');
  assert.equal(recovered.diagnostics().dropped, 1);
  assert.deepEqual(recovered.replay().map((s) => s.kind), ['clip.add']);
  // Appending after recovery must continue the sequence, not restart it.
  const next = recovered.append('clip.trim', { id: 'c1', start: 5 });
  assert.equal(next.seq, 2);
});

test('unparseable storage is reported and never trusted', () => {
  const storage = new MemoryStorage({ crushx_draft_journal: '{"entries": [{"seq":1,' });
  const journal = new DraftJournal({ storage });
  assert.equal(journal.entries.length, 0);
  assert.equal(journal.diagnostics().dropped, 1);
  // A fresh journal can still be used over the corrupt file.
  journal.append('clip.add', { id: 'c1' });
  const reloaded = new DraftJournal({ storage });
  assert.equal(reloaded.replay().length, 1);
});

test('a payload that cannot be serialised is refused, not corrupted into the log', () => {
  const journal = new DraftJournal({ storage: new MemoryStorage() });
  const circular = {};
  circular.self = circular;
  assert.equal(journal.append('bad', circular), null);
  assert.equal(journal.entries.length, 0);
  assert.throws(() => journal.append('', {}), /needs a kind/);
});

test('quota failure keeps the in-memory journal usable', () => {
  const storage = new MemoryStorage();
  const journal = new DraftJournal({ storage });
  journal.append('clip.add', { id: 'c1' });
  storage.failWrites = true;
  const entry = journal.append('clip.trim', { id: 'c1' });
  assert.ok(entry, 'the append still returns an entry in memory');
  assert.equal(journal.replay().length, 2);
  storage.failWrites = false;
  journal.append('clip.trim', { id: 'c1', start: 9 });
  assert.equal(new DraftJournal({ storage }).replay().length, 3);
});

test('the journal is bounded, and trimming is recorded', () => {
  const journal = new DraftJournal({ storage: new MemoryStorage(), maxEntries: 5 });
  for (let i = 0; i < 9; i += 1) journal.append('clip.move', { i });
  assert.equal(journal.entries.length, 5);
  assert.deepEqual(journal.replay().map((s) => s.payload.i), [4, 5, 6, 7, 8]);
  assert.ok(journal.diagnostics().dropped >= 1);
  assert.equal(journal.lastSeq, 9, 'sequence numbers must not reset when the head is trimmed');
});

test('fold folds the steps into one value', () => {
  const journal = new DraftJournal({ storage: new MemoryStorage() });
  journal.append('clip.add', { id: 'c1' });
  journal.append('clip.add', { id: 'c2' });
  journal.append('clip.remove', { id: 'c1' });
  const clips = journal.fold((accumulator, entry) => {
    if (entry.kind === 'clip.add') accumulator.push(entry.payload.id);
    if (entry.kind === 'clip.remove') accumulator = accumulator.filter((id) => id !== entry.payload.id);
    return accumulator;
  }, []);
  assert.deepEqual(clips, ['c2']);
});

test('compaction keeps a snapshot, replays a tail, and stays loadable', () => {
  const storage = new MemoryStorage();
  const journal = new DraftJournal({ storage });
  ['a', 'b', 'c', 'd'].forEach((id) => journal.append('clip.add', { id }));
  const result = journal.compact({ clips: ['a', 'b', 'c', 'd'] }, { keepLast: 2 });
  assert.equal(result.replayed, 2);

  const reloaded = new DraftJournal({ storage });
  // Every entry must still verify: compaction re-checksums the re-sequenced tail.
  assert.equal(reloaded.entries.length, reloaded.diagnostics().entries);
  assert.deepEqual(reloaded.diagnostics().dropped, 0);
  assert.equal(reloaded.entries[0].kind, 'snapshot');
  assert.deepEqual(reloaded.entries[0].payload, { clips: ['a', 'b', 'c', 'd'] });
  assert.equal(reloaded.entries.length, 3);
});

test('clear empties both the journal and storage', () => {
  const storage = new MemoryStorage();
  const journal = new DraftJournal({ storage });
  journal.append('clip.add', { id: 'c1' });
  journal.clear();
  assert.equal(journal.entries.length, 0);
  assert.equal(storage.getItem('crushx_draft_journal'), null);
  assert.deepEqual(journal.diagnostics(), { entries: 0, lastSeq: 0, dropped: 0, kinds: {} });
});
