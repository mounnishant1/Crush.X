const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createVault, DraftVaultError } = require('../editor/drafts.cjs');
const { freshProject, serializeProject } = require('../editor/schema.cjs');

function memStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    _map: map
  };
}

function sampleProject(accountId = 'alice') {
  const p = freshProject({ accountId });
  p.tracks.push({ id: 't1', kind: 'video', name: 'V', order: 0, locked: false, hidden: false, muted: false, solo: false, clips: [] });
  return serializeProject(p);
}

test('save/load round-trips a valid draft', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice' });
  const json = sampleProject();
  const saved = vault.save('d1', json, { label: 'autosave' });
  assert.ok(saved.bytes > 0);
  const loaded = vault.load('d1');
  assert.equal(loaded.status, 'ok');
  assert.equal(JSON.parse(loaded.projectJson).accountId, 'alice');
});

test('account isolation: other accounts cannot load drafts', () => {
  const storage = memStorage();
  const alice = createVault({ storage, accountId: 'alice' });
  alice.save('d1', sampleProject('alice'));
  const mallory = createVault({ storage, accountId: 'mallory' });
  const loaded = mallory.load('d1');
  assert.equal(loaded.status, 'forbidden');
  // mallory's index never lists alice's drafts
  assert.equal(mallory.list().length, 0);
  assert.equal(alice.list().length, 1);
});

test('corrupt payload is quarantined, not silently discarded', () => {
  const storage = memStorage();
  const vault = createVault({ storage, accountId: 'alice' });
  storage.setItem('cx-draft:v1:d1', '{broken json');
  const loaded = vault.load('d1');
  assert.equal(loaded.status, 'quarantined');
  const q = vault.quarantined('d1');
  assert.equal(q.length, 1);
  assert.match(q[0].reason, /parse|validate/);
  assert.equal(q[0].payload, '{broken json', 'original bytes retained for recovery');
  // payload removed from primary slot after quarantine
  assert.equal(storage.getItem('cx-draft:v1:d1'), null);
});

test('valid JSON that fails schema validation is also quarantined', () => {
  const storage = memStorage();
  const vault = createVault({ storage, accountId: 'alice' });
  storage.setItem('cx-draft:v1:d1', JSON.stringify({ schemaVersion: 999 }));
  const loaded = vault.load('d1');
  assert.equal(loaded.status, 'quarantined');
  assert.ok(vault.quarantined('d1').length === 1);
});

test('interrupted save (pending journal) recovers when payload is complete', () => {
  const storage = memStorage();
  const vault = createVault({ storage, accountId: 'alice' });
  const json = sampleProject();
  // simulate crash: journal pending + payload written, finalize never ran
  storage.setItem('cx-draft-journal:v1:d1', JSON.stringify({ status: 'pending', at: 1 }));
  storage.setItem('cx-draft:v1:d1', json);
  const loaded = vault.load('d1');
  assert.equal(loaded.status, 'recovered');
  assert.equal(storage.getItem('cx-draft-journal:v1:d1'), null, 'journal cleared after recovery');
  assert.ok(loaded.project, 'project intact');
});

test('crash before payload write leaves missing state — no fake data', () => {
  const storage = memStorage();
  const vault = createVault({ storage, accountId: 'alice' });
  storage.setItem('cx-draft-journal:v1:d1', JSON.stringify({ status: 'pending', at: 1 }));
  const loaded = vault.load('d1');
  assert.equal(loaded.status, 'missing');
});

test('version history rings with bounded depth', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice', maxVersions: 3 });
  for (let i = 0; i < 6; i += 1) {
    const p = freshProject({ accountId: 'alice' });
    p.revision = i;
    vault.save('d1', serializeProject(p), { label: `v${i}` });
  }
  const versions = vault.versions('d1');
  assert.equal(versions.length, 3, 'ring bounded');
  assert.equal(versions[2].label, 'v5', 'keeps newest');
});

test('quota accounting reflects stored drafts', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice', maxBytes: 100000 });
  vault.save('d1', sampleProject());
  const q = vault.quota();
  assert.equal(q.draftCount, 1);
  assert.ok(q.usedBytes > 0 && q.remaining === q.maxBytes - q.usedBytes);
  assert.throws(() => vault.save('big', JSON.stringify({ ...JSON.parse(sampleProject()), junk: 'x'.repeat(200000) })),
    DraftVaultError);
});

test('drafts with mismatched accountId are rejected at save time', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice' });
  assert.throws(() => vault.save('d1', sampleProject('bob')), /another account/);
});

test('list sorts by recency and remove cleans all keys', () => {
  const storage = memStorage();
  let t = 1000;
  const vault = createVault({ storage, accountId: 'alice', now: () => t++ });
  vault.save('a', sampleProject());
  vault.save('b', sampleProject());
  const ids = vault.list().map(d => d.id);
  assert.deepEqual([...ids].sort(), ['a', 'b']);
  assert.equal(vault.list()[0].id, 'b', 'most recent first');
  vault.remove('b');
  assert.deepEqual(vault.list().map(d => d.id), ['a']);
  assert.equal(storage.getItem('cx-draft:v1:b'), null);
  assert.equal(storage.getItem('cx-draft-history:v1:b'), null);
});

test('checkpoint + restoreVersion keeps a backup of the pre-restore state', () => {
  const storage = memStorage();
  const vault = createVault({ storage, accountId: 'alice' });
  const p1 = freshProject({ accountId: 'alice' });
  p1.name = 'Version One';
  vault.checkpoint('d1', serializeProject(p1), 'checkpoint1');
  const p2 = freshProject({ accountId: 'alice' });
  p2.name = 'Version Two';
  p2.revision = 5;
  vault.save('d1', serializeProject(p2));
  const restored = vault.restoreVersion('d1', 0);
  assert.equal(restored.status, 'restored');
  const loaded = vault.load('d1');
  assert.equal(JSON.parse(loaded.projectJson).name, 'Version One');
  const backup = storage.getItem(restored.backupKey);
  assert.ok(backup, 'pre-restore backup kept');
  assert.equal(JSON.parse(backup).name, 'Version Two');
});

test('export history records and lists jobs for interrupted-job review', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice' });
  vault.exportHistory('d1', { destination: 'reel', bytes: 1234, verified: true });
  vault.exportHistory('d1', { destination: 'story', bytes: 555, verified: false });
  const list = vault.exportHistoryList('d1');
  assert.equal(list.length, 2);
  assert.equal(list[0].destination, 'reel');
  assert.deepEqual(vault.exportHistoryList('missing'), []);
});

test('save rejects invalid project JSON honestly', () => {
  const vault = createVault({ storage: memStorage(), accountId: 'alice' });
  assert.throws(() => vault.save('d1', 'not json'), /invalid project JSON/);
  assert.throws(() => vault.save('d1', JSON.stringify({ schemaVersion: 1 })), DraftVaultError);
});
