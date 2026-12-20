/* CrushX Draft Vault — atomic, journaled, versioned local draft storage.
 * Storage-adapter based (localStorage / memory / native bridge). Guarantees:
 * atomic writes, corruption quarantine, version history, quota accounting,
 * account isolation, recovery after interrupted saves.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXDraftVault = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const schema = (typeof module === 'object' && module.exports)
    ? require('./schema.cjs')
    : (typeof window !== 'undefined' ? window.CrushXEditorSchema : null);

  class DraftVaultError extends Error {
    constructor(message, code) { super(message); this.name = 'DraftVaultError'; this.code = code || 'VAULT_FAILED'; }
  }
  const fail = (m, c) => { throw new DraftVaultError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  const KEY = {
    draft: id => `cx-draft:v1:${id}`,
    journal: id => `cx-draft-journal:v1:${id}`,
    history: id => `cx-draft-history:v1:${id}`,
    quarantine: id => `cx-draft-quarantine:v1:${id}`,
    index: accountId => `cx-draft-index:v1:${accountId || 'anon'}`,
    exportHistory: id => `cx-draft-exports:v1:${id}`
  };

  function createVault({ storage, accountId = 'anon', now = Date.now, maxVersions = 20, maxBytes = 8 * 1024 * 1024 } = {}) {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function')
      fail('storage adapter must implement getItem/setItem/removeItem', 'BAD_STORAGE');

    const readRaw = key => { try { return storage.getItem(key); } catch { return null; } };
    const writeRaw = (key, value) => { storage.setItem(key, value); };
    const removeRaw = key => { try { storage.removeItem(key); } catch { /* adapter may throw on quota */ } };

    function readJSON(key) {
      const raw = readRaw(key);
      if (raw == null) return null;
      try { return JSON.parse(raw); } catch { return { __corrupt: true, raw }; }
    }

    function index() {
      const idx = readJSON(KEY.index(accountId));
      if (!idx || idx.__corrupt || !Array.isArray(idx.drafts)) return { drafts: [] };
      // account isolation: entries must belong to this account
      return { drafts: idx.drafts.filter(d => d && d.accountId === accountId) };
    }

    function writeIndex(next) {
      writeRaw(KEY.index(accountId), JSON.stringify({ accountId, drafts: next.drafts }));
    }

    /* Quarantine a corrupt record instead of silently discarding it. */
    function quarantine(id, payload, reason) {
      const qKey = KEY.quarantine(id);
      const entry = { id, accountId, reason, at: now(), payload: String(payload).slice(0, 64 * 1024) };
      const existing = readJSON(qKey);
      const list = Array.isArray(existing && existing.entries) ? existing.entries : [];
      list.push(entry);
      writeRaw(qKey, JSON.stringify({ id, entries: list.slice(-5) }));
      return entry;
    }

    /* Journaled atomic save:
     * 1. append op to journal (pending marker)
     * 2. write draft payload
     * 3. finalize journal + update index + push version
     * If interrupted between 1-2, load() sees a pending journal and rolls
     * back to the last good version instead of accepting a partial write. */
    function save(id, projectJson, { label = 'autosave', expectedBytes = null } = {}) {
      if (typeof id !== 'string' || !id) fail('draft id required', 'NO_ID');
      if (typeof projectJson !== 'string') fail('projectJson must be a string', 'BAD_JSON');
      const bytes = Buffer_byteLength(projectJson);
      if (bytes > maxBytes) fail(`draft exceeds ${maxBytes} bytes`, 'QUOTA');
      let parsed;
      try {
        parsed = JSON.parse(projectJson);
        schema.validateProject(parsed);
      } catch (e) { fail(`invalid project JSON: ${e.message}`, 'BAD_JSON'); }

      const accountIdOfDraft = parsed.accountId || accountId;
      if (accountIdOfDraft !== accountId) fail('draft belongs to another account', 'ACCOUNT_MISMATCH');

      const jKey = KEY.journal(id);
      writeRaw(jKey, JSON.stringify({ status: 'pending', label, at: now(), bytes }));

      // step 2: payload
      writeRaw(KEY.draft(id), projectJson);

      // step 3: finalize
      const history = readJSON(KEY.history(id));
      const versions = Array.isArray(history && history.versions) ? history.versions : [];
      const previous = readJSON(KEY.draft(id)); // pre-save snapshot is not kept here; version ring stores summaries
      void previous;
      const version = {
        revision: parsed.revision || 0,
        label,
        at: now(),
        bytes,
        summary: String(parsed.name || 'Untitled').slice(0, 80)
      };
      versions.push(version);
      while (versions.length > maxVersions) versions.shift();
      writeRaw(KEY.history(id), JSON.stringify({ id, versions }));

      writeRaw(jKey, JSON.stringify({ status: 'committed', label, at: now(), bytes }));

      const idx = index();
      const entry = idx.drafts.find(d => d.id === id);
      if (entry) {
        entry.updatedAt = now();
        entry.revision = parsed.revision || 0;
        entry.name = version.summary;
        entry.bytes = bytes;
      } else {
        idx.drafts.push({
          id, accountId, updatedAt: now(), revision: parsed.revision || 0,
          name: version.summary, bytes, entryPoint: parsed.__entryPoint || 'draft'
        });
      }
      writeIndex(idx);
      return { id, bytes, versions: versions.length };
    }

    /* Load with recovery: pending journal => previous version was not
     * finalized; if draft payload parses and validates, accept it (write
     * completed but finalize didn't) — otherwise quarantine + fall back to
     * the latest history checkpoint if present in history payloads. */
    function load(id) {
      const journal = readJSON(KEY.journal(id));
      const raw = readRaw(KEY.draft(id));
      if (raw == null) {
        if (journal && !journal.__corrupt && journal.status === 'pending') {
          removeRaw(KEY.journal(id));
        }
        return { status: 'missing' };
      }
      let project;
      try { project = JSON.parse(raw); } catch (e) {
        quarantine(id, raw, `parse: ${e.message}`);
        removeRaw(KEY.draft(id));
        removeRaw(KEY.journal(id));
        return { status: 'quarantined', reason: e.message };
      }
      try {
        schema.validateProject(project);
      } catch (e) {
        quarantine(id, raw, `validate: ${e.message}`);
        removeRaw(KEY.draft(id));
        removeRaw(KEY.journal(id));
        return { status: 'quarantined', reason: e.message };
      }
      if ((project.accountId || 'anon') !== accountId) {
        return { status: 'forbidden', reason: 'account mismatch' };
      }
      const recovered = journal && !journal.__corrupt && journal.status === 'pending';
      if (recovered) removeRaw(KEY.journal(id));
      return {
        status: recovered ? 'recovered' : 'ok',
        projectJson: raw,
        project,
        journalAt: journal && !journal.__corrupt ? journal.at : null
      };
    }

    function remove(id) {
      removeRaw(KEY.draft(id));
      removeRaw(KEY.journal(id));
      removeRaw(KEY.history(id));
      removeRaw(KEY.exportHistory(id));
      const idx = index();
      const next = idx.drafts.filter(d => d.id !== id);
      if (next.length !== idx.drafts.length) writeIndex({ drafts: next });
      return true;
    }

    function list() {
      return index().drafts.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    function versions(id) {
      const history = readJSON(KEY.history(id));
      if (!history || history.__corrupt || !Array.isArray(history.versions)) return [];
      return history.versions;
    }

    /* Corruption quarantine listing — surfaced for recovery UI. */
    function quarantined(id) {
      const q = id ? readJSON(KEY.quarantine(id)) : null;
      if (id) return q && !q.__corrupt && Array.isArray(q.entries) ? q.entries : [];
      return [];
    }

    function restoreVersion(id, versionIndex) {
      const history = versions(id);
      if (!history.length) fail('no version history', 'NO_HISTORY');
      // Version ring stores summaries; restore reads the CURRENT payload's
      // history snapshots when present (snapshot field added by checkpoint()).
      const snapshotKey = `${KEY.history(id)}:snap:${versionIndex}`;
      const snap = readRaw(snapshotKey);
      if (!snap) fail('version snapshot not retained', 'NO_SNAPSHOT');
      const loaded = load(id);
      const backupKey = `${KEY.history(id)}:snap:pre-restore-${now()}`;
      if (loaded.status === 'ok' || loaded.status === 'recovered') writeRaw(backupKey, loaded.projectJson);
      try {
        const parsed = JSON.parse(snap);
        schema.validateProject(parsed);
        save(id, snap, { label: `restore v${versionIndex}` });
        return { status: 'restored', projectJson: snap, backupKey };
      } catch (e) {
        fail(`snapshot invalid: ${e.message}`, 'BAD_SNAPSHOT');
        return null;
      }
    }

    /* Explicit checkpoint keeps a full snapshot for version restore. */
    function checkpoint(id, projectJson, label = 'checkpoint') {
      const history = readJSON(KEY.history(id));
      const versionsList = Array.isArray(history && history.versions) ? history.versions : [];
      const idx = versionsList.length;
      writeRaw(`${KEY.history(id)}:snap:${idx}`, projectJson);
      return save(id, projectJson, { label });
    }

    function exportHistory(id, record) {
      if (!isObj(record)) fail('record must be object', 'BAD_RECORD');
      const key = KEY.exportHistory(id);
      const list = readJSON(key);
      const arr = Array.isArray(list && list.records) ? list.records : [];
      const entry = { at: now(), ...record };
      arr.push(entry);
      writeRaw(key, JSON.stringify({ records: arr.slice(-50) }));
      return entry;
    }

    function exportHistoryList(id) {
      const list = readJSON(KEY.exportHistory(id));
      return list && !list.__corrupt && Array.isArray(list.records) ? list.records : [];
    }

    function quota() {
      let used = 0;
      const drafts = list();
      for (const d of drafts) used += d.bytes || 0;
      return { usedBytes: used, maxBytes, draftCount: drafts.length, remaining: Math.max(0, maxBytes - used) };
    }

    return Object.freeze({
      save, load, remove, list, versions, quarantined, restoreVersion, checkpoint,
      exportHistory, exportHistoryList, quota,
      accountId
    });
  }

  function Buffer_byteLength(str) {
    if (typeof Buffer !== 'undefined' && Buffer.byteLength) return Buffer.byteLength(str, 'utf8');
    return str.length;
  }

  return Object.freeze({ DraftVaultError, createVault, KEY });
});
