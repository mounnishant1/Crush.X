/**
 * Integrity of `artifacts/SHA256SUMS.txt`.
 *
 * The manifest is only worth something if it is current, and it is easy to break:
 * regenerating it before the last artifact change leaves a file that looks official
 * and verifies nothing. This test recomputes every hash and also checks that the
 * manifest covers the runtime modules, so a new module cannot ship unlisted.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'artifacts/SHA256SUMS.txt');
const lines = readFileSync(manifestPath, 'utf8').split('\n');
const entries = lines
  .filter((line) => line.trim() && !line.startsWith('#'))
  .map((line) => {
    const [hash, ...rest] = line.trim().split(/\s+/);
    return { hash, path: rest.join(' ') };
  });

const sha256 = (path) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex');

test('the manifest lists files with hashes', () => {
  assert.ok(entries.length > 40, `expected a populated manifest, got ${entries.length} entries`);
  for (const entry of entries) {
    assert.match(entry.hash, /^[a-f0-9]{64}$/, entry.path);
    assert.ok(entry.path.length > 0, 'empty path');
  }
});

test('every listed file exists and matches its hash', () => {
  const stale = [];
  for (const entry of entries) {
    if (!existsSync(join(root, entry.path))) {
      stale.push(`${entry.path}: missing`);
      continue;
    }
    const actual = sha256(entry.path);
    if (actual !== entry.hash) stale.push(`${entry.path}: hash mismatch`);
  }
  assert.deepEqual(stale, [], `artifacts/SHA256SUMS.txt is stale — regenerate it after the last change:\n${stale.join('\n')}`);
});

test('every web runtime module is listed', () => {
  const listed = new Set(entries.map((entry) => entry.path));
  const modules = readdirSync(join(root, 'web/runtime')).filter((file) => file.endsWith('.js'));
  const missing = modules.map((file) => `web/runtime/${file}`).filter((path) => !listed.has(path));
  assert.deepEqual(missing, [], 'runtime modules missing from the checksum manifest');
});

test('the lens artifacts are listed', () => {
  const listed = new Set(entries.map((entry) => entry.path));
  for (const path of ['web/lenses/manifest.json', 'artifacts/lens/inventory.json',
    'artifacts/lens/perf.json', 'reports/LENS_INVENTORY.md']) {
    assert.ok(listed.has(path), `${path} is not covered by the checksum manifest`);
  }
});
