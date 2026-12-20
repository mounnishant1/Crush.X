/**
 * Chunked asset storage: resume, verify, corrupt, sweep.
 *
 * Runs against an in-memory IndexedDB stand-in that implements the same
 * request/transaction shape the real API uses, so the same AssetStore code that
 * runs in Chromium is exercised here. The browser test in
 * tests/browser/real-browser.test.mjs covers the real IndexedDB implementation.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { AssetStore, sha256 } from '../../web/runtime/assets.js';

const keyOf = (key) => (Array.isArray(key) ? JSON.stringify(key) : String(key));

/**
 * Structured-clone stand-in. JSON alone would turn an ArrayBuffer into `{}`,
 * which silently erased chunk data the first time this test was written.
 */
const cloneRecord = (record) => {
  if (!record || typeof record !== 'object') return record;
  const copy = { ...record };
  for (const [key, value] of Object.entries(record)) {
    if (value instanceof ArrayBuffer) copy[key] = value.slice(0);
    else if (ArrayBuffer.isView(value)) copy[key] = value.slice();
    else if (Array.isArray(value)) copy[key] = [...value];
    else if (value && typeof value === 'object') copy[key] = cloneRecord(value);
  }
  return copy;
};

/**
 * In-memory IndexedDB stand-in: same request/transaction/callback shape as the
 * real API, keyed by JSON so compound keys ([assetId, index]) behave like IDB.
 * A request completes on a later task, exactly as the real implementation does -
 * a synchronous stand-in would hide ordering bugs.
 */
class FakeIDB {
  constructor() {
    this.databases = new Map();
    this.failure = null; // { store, field, fragment } - fails one write, once
  }

  database(name) {
    return this.databases.get(name);
  }

  open(name) {
    const request = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    const isNew = !this.databases.has(name);
    if (isNew) this.databases.set(name, { assets: new Map(), chunks: new Map() });
    const data = this.databases.get(name);
    const db = {
      objectStoreNames: { contains: (store) => store in data },
      createObjectStore: () => {},
      transaction: (names) => this.transaction(data, names),
      close() {},
    };
    request.result = db;
    setTimeout(() => {
      if (isNew) request.onupgradeneeded?.();
      request.onsuccess?.();
    }, 0);
    return request;
  }

  transaction(data, names) {
    const list = Array.isArray(names) ? names : [names];
    const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
    let pending = 1;
    let settled = false;
    let aborted = false;
    // Real IndexedDB rolls the whole transaction back on a failed request. A
    // stand-in that keeps partial writes would hide exactly the bug this module
    // guards against (metadata claiming a chunk that never landed).
    const journal = [];

    const settle = () => {
      if (settled || pending > 0) return;
      settled = true;
      if (aborted) {
        for (let i = journal.length - 1; i >= 0; i -= 1) {
          const entry = journal[i];
          if (entry.previous === undefined) entry.map.delete(entry.key);
          else entry.map.set(entry.key, entry.previous);
        }
        setTimeout(() => tx.onerror?.(), 0);
        return;
      }
      setTimeout(() => tx.oncomplete?.(), 0);
    };

    const run = (fn) => {
      const request = { result: null, error: null, onsuccess: null, onerror: null };
      pending += 1;
      setTimeout(() => {
        if (aborted) {
          pending -= 1;
          request.error = new Error('transaction aborted');
          request.onerror?.();
          settle();
          return;
        }
        try {
          request.result = fn(request);
          pending -= 1;
          request.onsuccess?.();
        } catch (error) {
          pending -= 1;
          aborted = true;
          request.error = error;
          request.onerror?.();
        }
        settle();
      }, 0);
      return request;
    };

    tx.objectStore = (name) => {
      const map = data[name];
      const keyFor = (record) => (name === 'chunks' ? keyOf([record.assetId, record.index]) : keyOf(record.id));
      return {
        put: (record) => run(() => {
          const failure = this.failure;
          if (failure && failure.store === name && String(record[failure.field] ?? '').includes(failure.fragment)) {
            this.failure = null;
            throw new Error('simulated write failure');
          }
          const key = keyFor(record);
          journal.push({ map, key, previous: map.get(key) });
          map.set(key, cloneRecord(record));
          return key;
        }),
        get: (key) => run(() => {
          const value = map.get(keyOf(key));
          return value ? cloneRecord(value) : undefined;
        }),
        getAll: () => run(() => [...map.values()].map(cloneRecord)),
        delete: (key) => run(() => {
          const k = keyOf(key);
          journal.push({ map, key: k, previous: map.get(k) });
          map.delete(k);
          return true;
        }),
      };
    };
    setTimeout(() => {
      pending -= 1;
      settle();
    }, 0);
    return tx;
  }
}

const newStore = (options = {}) => new AssetStore({
  indexedDB: new FakeIDB(),
  dbName: 'test-assets',
  chunkSize: 8,
  now: () => 1_000,
  ...options,
});

test('an asset round-trips through chunks with a verified hash', async () => {
  const store = newStore();
  const bytes = new Uint8Array(20).map((_, index) => index + 1);
  const written = await store.put('clip-1', bytes.buffer, { mime: 'video/mp4', name: 'clip.mp4' });
  assert.equal(written.size, 20);
  assert.equal(written.chunks, 3, '20 bytes at 8 bytes per chunk');
  assert.equal(written.hash, await sha256(bytes.buffer));

  const read = await store.get('clip-1');
  assert.equal(read.ok, true);
  assert.equal(read.size, 20);
  assert.equal(read.hashMatches, true);
  assert.equal(read.mime, 'video/mp4');
  const roundTripped = new Uint8Array(await read.blob.arrayBuffer());
  assert.deepEqual([...roundTripped], [...bytes], 'bytes changed in storage');
});

test('an interrupted write resumes from the next missing chunk', async () => {
  const idb = new FakeIDB();
  const store = newStore({ indexedDB: idb });
  const bytes = new Uint8Array(24).map((_, index) => index);
  // Fail while writing chunk 2 (index 1 in the chunks store).
  idb.failure = { store: 'chunks', field: 'index', fragment: '1' };
  let failed = null;
  try {
    await store.put('clip-2', bytes.buffer);
  } catch (error) {
    failed = error;
  }
  assert.ok(failed, 'the interrupted write should surface');

  const point = await store.resumePoint('clip-2');
  assert.equal(point.exists, true);
  assert.equal(point.complete, false);
  assert.ok(point.nextChunk >= 1, `nextChunk ${point.nextChunk}`);

  const resumed = await store.put('clip-2', bytes.buffer);
  assert.ok(resumed.resumedFrom >= 1, `resumedFrom ${resumed.resumedFrom}`);
  assert.ok(store.stats.resumes >= 1);

  const read = await store.get('clip-2');
  assert.equal(read.ok, true);
  assert.equal(read.hashMatches, true);
});

test('a corrupted chunk is detected, reported, and marked, never served', async () => {
  const idb = new FakeIDB();
  const store = newStore({ indexedDB: idb });
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  await store.put('clip-3', bytes.buffer);

  // Flip a byte in the first chunk behind the store's back.
  const chunks = idb.database('test-assets').chunks;
  const first = chunks.get(JSON.stringify(['clip-3', 0]));
  // The stored chunk is an ArrayBuffer, so mutate through a view - indexing the
  // buffer directly does nothing and would make this test pass vacuously.
  new Uint8Array(first.data)[0] = 99;

  const read = await store.get('clip-3');
  assert.equal(read.ok, false);
  assert.equal(read.reason, 'hash_mismatch');
  assert.notEqual(read.actual, read.expected);
  assert.equal(store.stats.corruptions, 1);

  const metadata = await store.getMetadata('clip-3');
  assert.equal(metadata.corrupt, true, 'the record must be marked corrupt');
  assert.equal(metadata.complete, false, 'a corrupt record must not look complete');
});

test('an incomplete asset is refused by get with its progress', async () => {
  const idb = new FakeIDB();
  const store = newStore({ indexedDB: idb });
  const bytes = new Uint8Array(24);
  idb.failure = { store: 'chunks', field: 'index', fragment: '2' };
  await store.put('clip-4', bytes.buffer).catch(() => {});

  const read = await store.get('clip-4');
  assert.equal(read.ok, false);
  assert.ok(['incomplete', 'missing_chunk'].includes(read.reason), `reason ${read.reason}`);
});

test('list, remove and sweep keep the store honest', async () => {
  const idb = new FakeIDB();
  const store = newStore({ indexedDB: idb });
  await store.put('a', new Uint8Array(10).buffer, { mime: 'image/png' });
  await store.put('b', new Uint8Array(16).buffer, { mime: 'video/webm' });

  const listed = await store.list();
  assert.deepEqual(listed.map((record) => record.id).sort(), ['a', 'b']);
  assert.ok(listed.every((record) => record.complete));

  const usage = await store.usage();
  assert.equal(usage.assets, 2);
  assert.equal(usage.bytes, 26);
  assert.equal(usage.overBudget, false);

  await store.remove('a');
  assert.deepEqual((await store.list()).map((record) => record.id), ['b']);

  // A stale incomplete record is swept; a complete one is kept.
  await store.put('c', new Uint8Array(8).buffer);
  // Reach into the stand-in's raw record map and age the record.
  const raw = idb.database('test-assets').assets;
  const record = raw.get('c');
  raw.set('c', { ...record, complete: false, updatedAt: 0 });
  const removed = await store.sweep({ maxAgeMs: 500 });
  assert.deepEqual(removed.sort(), ['c']);
  assert.deepEqual((await store.list()).map((item) => item.id), ['b']);
});

test('budget accounting reports an over-quota store', async () => {
  const store = newStore({ quotaBudget: 16 });
  await store.put('big', new Uint8Array(32).buffer);
  const usage = await store.usage();
  assert.equal(usage.bytes, 32);
  assert.equal(usage.overBudget, true);
});

test('a missing IndexedDB implementation fails loudly at open', async () => {
  const store = new AssetStore({ indexedDB: null });
  assert.equal(store.available, false);
  await assert.rejects(() => store.open(), /indexeddb unavailable/);
});

test('sha256 returns null when WebCrypto is absent instead of a fake hash', async () => {
  const result = await sha256(new Uint8Array([1, 2, 3]).buffer, { subtle: null });
  assert.equal(result, null);
  const real = await sha256(new Uint8Array([1, 2, 3]).buffer);
  assert.equal(real.length, 64);
  assert.match(real, /^[0-9a-f]{64}$/);
});
