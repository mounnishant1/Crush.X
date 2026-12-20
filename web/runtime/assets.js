/**
 * Asset storage on IndexedDB.
 *
 * Media does not belong in localStorage: a single 4 MB video would blow the 5 MB
 * string quota, and every write would be a synchronous JSON serialisation of the
 * whole app state. This module stores media as chunked blobs in IndexedDB with a
 * SHA-256 per asset, so a transfer can resume, and a corrupted record is detected
 * instead of being handed back to the player as a broken file.
 *
 * Design rules:
 *   - nothing here trusts the browser: a read is verified against its hash
 *   - an interrupted write leaves resumable metadata, not a half-file that looks
 *     complete
 *   - storage failures are reported as results, never thrown into a render loop
 *   - the adapter is injectable, so the same code runs against real IndexedDB in
 *     a browser and an in-memory stand-in in Node tests
 */

const DEFAULT_DB = 'crushx-assets';
const DEFAULT_CHUNK = 256 * 1024;

/** Hex SHA-256 of an ArrayBuffer, via WebCrypto (available in browsers and Node 20+). */
export async function sha256(buffer, cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle) return null;
  const digest = await cryptoImpl.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const requestToPromise = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('indexeddb request failed'));
});

const transactionDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve(true);
  tx.onerror = () => reject(tx.error || new Error('indexeddb transaction failed'));
  tx.onabort = () => reject(tx.error || new Error('indexeddb transaction aborted'));
});

export class AssetStore {
  /**
   * @param {{ indexedDB?: object, dbName?: string, chunkSize?: number,
   *           crypto?: object, now?: () => number, quotaBudget?: number }} options
   */
  constructor({
    indexedDB: idb = globalThis.indexedDB,
    dbName = DEFAULT_DB,
    chunkSize = DEFAULT_CHUNK,
    crypto: cryptoImpl = globalThis.crypto,
    now = () => Date.now(),
    quotaBudget = 256 * 1024 * 1024,
  } = {}) {
    this.indexedDB = idb;
    this.dbName = dbName;
    this.chunkSize = chunkSize;
    this.crypto = cryptoImpl;
    this.now = now;
    this.quotaBudget = quotaBudget;
    this.db = null;
    this.stats = { writes: 0, reads: 0, resumes: 0, corruptions: 0, evictions: 0, bytesWritten: 0 };
  }

  get available() {
    return Boolean(this.indexedDB);
  }

  async open() {
    if (this.db) return this.db;
    if (!this.available) throw new Error('indexeddb unavailable');
    const db = await new Promise((resolve, reject) => {
      const request = this.indexedDB.open(this.dbName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('assets')) {
          database.createObjectStore('assets', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('chunks')) {
          // Compound key keeps every chunk of an asset addressable and resumable.
          database.createObjectStore('chunks', { keyPath: ['assetId', 'index'] });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('indexeddb open failed'));
    });
    this.db = db;
    return db;
  }

  /**
   * Store a blob/ArrayBuffer in chunks. `resume: true` keeps the partial record so
   * a later call continues from the next missing chunk instead of restarting.
   */
  async put(id, source, { mime = 'application/octet-stream', name = null, resume = true, onProgress = null } = {}) {
    if (!id) throw new Error('asset id required');
    const buffer = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
    const total = Math.ceil(buffer.byteLength / this.chunkSize) || 1;
    const db = await this.open();

    const existing = await this.getMetadata(id);
    const startingChunk = resume && existing?.complete === false && existing.totalChunks === total
      ? existing.writtenChunks
      : 0;
    if (startingChunk > 0) this.stats.resumes += 1;

    const chunkHashes = startingChunk > 0 ? [...(existing.chunkHashes || [])] : [];
    for (let index = startingChunk; index < total; index += 1) {
      const start = index * this.chunkSize;
      const slice = buffer.slice(start, Math.min(buffer.byteLength, start + this.chunkSize));
      const hash = await sha256(slice, this.crypto);
      const tx = db.transaction(['chunks', 'assets'], 'readwrite');
      tx.objectStore('chunks').put({ assetId: id, index, data: slice, hash });
      // Metadata is written in the same transaction as the chunk, so a crash can
      // never leave a chunk that the metadata does not know about.
      tx.objectStore('assets').put({
        id,
        name,
        mime,
        size: buffer.byteLength,
        chunkSize: this.chunkSize,
        totalChunks: total,
        writtenChunks: index + 1,
        chunkHashes: [...chunkHashes, hash],
        complete: index + 1 === total,
        hash: null,
        createdAt: existing?.createdAt ?? this.now(),
        updatedAt: this.now(),
      });
      await transactionDone(tx);
      chunkHashes.push(hash);
      this.stats.bytesWritten += slice.byteLength;
      onProgress?.({ written: index + 1, total, bytes: start + slice.byteLength });
    }

    const fullHash = await sha256(buffer, this.crypto);
    // Read the metadata *before* opening the write transaction. Awaiting a
    // request inside an IndexedDB transaction lets the transaction auto-commit,
    // after which the follow-up put is silently ignored - which left records with
    // `complete: true` but no hash, so verification was skipped.
    const metadata = await this.getMetadata(id);
    const tx = (await this.open()).transaction('assets', 'readwrite');
    tx.objectStore('assets').put({ ...metadata, hash: fullHash, complete: true, updatedAt: this.now() });
    await transactionDone(tx);
    this.stats.writes += 1;
    return { id, size: buffer.byteLength, chunks: total, hash: fullHash, resumedFrom: startingChunk };
  }

  async getMetadata(id) {
    const db = await this.open();
    const tx = db.transaction('assets', 'readonly');
    return requestToPromise(tx.objectStore('assets').get(id));
  }

  async list() {
    const db = await this.open();
    const tx = db.transaction('assets', 'readonly');
    const all = await requestToPromise(tx.objectStore('assets').getAll());
    return all
      .map((record) => ({
        id: record.id,
        name: record.name,
        mime: record.mime,
        size: record.size,
        chunks: record.totalChunks,
        writtenChunks: record.writtenChunks,
        complete: Boolean(record.complete),
        hash: record.hash,
        updatedAt: record.updatedAt,
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  /**
   * Read an asset back and verify it against the stored hash. A mismatch is
   * reported and the record is marked corrupt - a player must never be handed
   * bytes that do not match what was written.
   */
  async get(id, { verify = true } = {}) {
    const db = await this.open();
    const metadata = await this.getMetadata(id);
    if (!metadata) return { ok: false, reason: 'not_found', id };
    if (!metadata.complete) return { ok: false, reason: 'incomplete', id, writtenChunks: metadata.writtenChunks, totalChunks: metadata.totalChunks };

    const tx = db.transaction('chunks', 'readonly');
    const store = tx.objectStore('chunks');
    const chunks = [];
    for (let index = 0; index < metadata.totalChunks; index += 1) {
      const record = await requestToPromise(store.get([id, index]));
      if (!record) return { ok: false, reason: 'missing_chunk', id, index };
      chunks.push(record);
    }

    const parts = chunks.map((chunk) => new Uint8Array(chunk.data));
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    parts.forEach((part) => {
      merged.set(part, offset);
      offset += part.byteLength;
    });

    this.stats.reads += 1;
    let hashMatches = null;
    if (verify && metadata.hash) {
      const actual = await sha256(merged.buffer, this.crypto);
      hashMatches = actual === metadata.hash;
      if (!hashMatches) {
        this.stats.corruptions += 1;
        await this.markCorrupt(id);
        return { ok: false, reason: 'hash_mismatch', id, expected: metadata.hash, actual };
      }
    }

    return {
      ok: true,
      id,
      mime: metadata.mime,
      name: metadata.name,
      size: merged.byteLength,
      hash: metadata.hash,
      hashMatches,
      blob: new globalThis.Blob([merged], { type: metadata.mime || 'application/octet-stream' }),
    };
  }

  /** Next byte offset a resumed transfer should start from. */
  async resumePoint(id) {
    const metadata = await this.getMetadata(id);
    if (!metadata) return { exists: false, nextChunk: 0, nextByte: 0 };
    if (metadata.complete) return { exists: true, complete: true, nextChunk: metadata.totalChunks, nextByte: metadata.size };
    return {
      exists: true,
      complete: false,
      nextChunk: metadata.writtenChunks,
      nextByte: Math.min(metadata.size, metadata.writtenChunks * metadata.chunkSize),
      totalChunks: metadata.totalChunks,
    };
  }

  async markCorrupt(id) {
    const db = await this.open();
    const metadata = await this.getMetadata(id);
    if (!metadata) return false;
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put({ ...metadata, corrupt: true, corruptAt: this.now(), complete: false });
    await transactionDone(tx);
    return true;
  }

  async remove(id) {
    const db = await this.open();
    const metadata = await this.getMetadata(id);
    const tx = db.transaction(['assets', 'chunks'], 'readwrite');
    tx.objectStore('assets').delete(id);
    if (metadata) {
      for (let index = 0; index < metadata.totalChunks; index += 1) {
        tx.objectStore('chunks').delete([id, index]);
      }
    }
    await transactionDone(tx);
    this.stats.evictions += 1;
    return true;
  }

  /** Drop incomplete or corrupt records older than `maxAgeMs`. Returns ids removed. */
  async sweep({ maxAgeMs = 86_400_000 } = {}) {
    const records = await this.list();
    const cutoff = this.now() - maxAgeMs;
    const removed = [];
    for (const record of records) {
      const stale = !record.complete && (record.updatedAt || 0) < cutoff;
      const corrupt = record.corrupt;
      if (stale || corrupt) {
        await this.remove(record.id);
        removed.push(record.id);
      }
    }
    return removed;
  }

  /** Quota estimate when the platform provides one, plus what this store accounts for. */
  async usage() {
    const records = await this.list();
    const bytes = records.reduce((sum, record) => sum + (record.size || 0), 0);
    let estimate = null;
    try {
      estimate = await globalThis.navigator?.storage?.estimate?.();
    } catch {
      estimate = null;
    }
    return {
      assets: records.length,
      complete: records.filter((record) => record.complete).length,
      incomplete: records.filter((record) => !record.complete).length,
      bytes,
      budget: this.quotaBudget,
      overBudget: bytes > this.quotaBudget,
      estimate,
    };
  }

  diagnostics() {
    return { available: this.available, dbName: this.dbName, chunkSize: this.chunkSize, ...this.stats };
  }

  close() {
    this.db?.close?.();
    this.db = null;
    return true;
  }
}
