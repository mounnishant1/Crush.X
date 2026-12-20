#!/usr/bin/env node
/**
 * Installer lifecycle harness.
 *
 * Drives tools/install-runtime.mjs through every mode it advertises - source
 * integrity, dry run, install, verify, module ordering, idempotency, "the app's
 * own files are untouched", and rollback - against a throwaway copy of a
 * production tree, and records the evidence.
 *
 * The point is not that install "works" once. It is that a second run is a
 * no-op, a rollback restores the exact original bytes, and a dry run writes
 * nothing at all - the three properties that make a patcher safe to ship.
 *
 *   node tools/installer-lifecycle.mjs --target /tmp/prod4 [--out artifact.json]
 *
 * A missing target is a skipped stage with a reason, never a pass.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
};

const target = flag('--target');
const out = flag('--out') || resolve(ROOT, 'artifacts/production/install-evidence.json');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const read = (path) => readFileSync(path);

function run(mode) {
  const argv = ['tools/install-runtime.mjs', '--target', work];
  // Accept a string or an array: `--rollback --from <file>` must reach the
  // installer as separate argv entries, not as one string with a space in it.
  if (Array.isArray(mode)) argv.push(...mode);
  else if (mode) argv.push(mode);
  try {
    const stdout = execFileSync(process.execPath, argv, { cwd: ROOT, encoding: 'utf8' });
    return { ok: true, output: stdout.trim().split('\n').slice(-3).join(' | ') };
  } catch (error) {
    return {
      ok: false,
      output: `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | '),
    };
  }
}

/** Hash every app JS file, excluding the generated runtime bundle and install log. */
function hashAppSources(dir) {
  const files = readdirSync(dir).filter((name) => name.endsWith('.js') && !name.startsWith('crushx-runtime'));
  const hashes = {};
  files.sort().forEach((name) => {
    hashes[name] = sha256(read(join(dir, name)));
  });
  return hashes;
}

const stages = [];
const stage = (name, passed, detail) => {
  stages.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}`);
};

if (!target || !existsSync(join(target, 'index.html'))) {
  const artifact = {
    generatedAt: new Date().toISOString(),
    target: target ?? '(none)',
    ok: false,
    stages: [{ name: 'target-present', passed: false, detail: { reason: 'no production tree with index.html at --target' } }],
    summary: { stages: 1, passed: 0, note: 'Nothing was installed or verified. This is a skip, not a pass.' },
  };
  writeFileSync(out, `${JSON.stringify(artifact, null, 1)}\n`);
  console.log(`-> ${out} (skipped: no target)`);
  process.exit(1);
}

// Work on a copy: the harness must never be the thing that breaks a real tree.
const scratch = mkdtempSync(join(tmpdir(), 'crushx-lifecycle-'));
const work = join(scratch, 'tree');
cpSync(target, work, { recursive: true, filter: (src) => !src.includes(`${join(target, '.git')}`) });
// The lifecycle has to start from an uninstalled tree. If the target was
// already installed, unwind it through the installer's own backups - a chain of
// rollbacks that also proves the backup stack is deep enough to undo history,
// not just the last install.
// Rollback restores the newest backup by default, which may itself already be an
// installed tree, so walk the whole stack with `--from` and pick the oldest
// backup that has no runtime marker. Nothing is consumed: roll-forward survives.
const backupDir = join(work, 'crushx-runtime', 'backups');
const available = existsSync(backupDir)
  ? readdirSync(backupDir).filter((name) => name.endsWith('.html')).sort()
  : [];
let bootstrapFrom = null;
for (const name of available) {
  const candidate = read(join(backupDir, name)).toString('utf8');
  if (!candidate.includes('crushx-runtime.iife.js')) {
    bootstrapFrom = name;
    break;
  }
}
let bootstrapNote;
if (bootstrapFrom) {
  const step = run(['--rollback', '--from', bootstrapFrom]);
  bootstrapNote = step.ok
    ? `restored pre-install backup ${bootstrapFrom}`
    : `restoring ${bootstrapFrom} failed: ${step.output}`;
} else {
  bootstrapNote = available.length
    ? `no backup predates the install (${available.length} retained); starting from an installed baseline`
    : 'no backups present; the target was already installed';
}
const bootstrapClean = !read(join(work, 'index.html')).toString('utf8').includes('crushx-runtime.iife.js');
stage('bootstrap-uninstalled', bootstrapClean, {
  backups: available.length,
  restoredFrom: bootstrapFrom,
  note: bootstrapNote,
});

const originalIndex = read(join(work, 'index.html'));
const originalHash = sha256(originalIndex);
const appSourcesBefore = hashAppSources(work);
const scriptTags = (originalIndex.toString('utf8').match(/<script\b/g) || []).length;

stage('source-integrity', originalIndex.length > 0 && scriptTags > 0, {
  indexBytes: originalIndex.length,
  indexSha256: originalHash,
  appFiles: Object.keys(appSourcesBefore).length,
  scriptTags,
  alreadyInstalled: existsSync(join(work, 'crushx-runtime.iife.js')),
});

const dry = run('--dry-run');
const dryUnchanged = sha256(read(join(work, 'index.html'))) === originalHash &&
  JSON.stringify(hashAppSources(work)) === JSON.stringify(appSourcesBefore);
stage('dry-run-writes-nothing', dry.ok && dryUnchanged, { ...dry, indexUnchanged: dryUnchanged });

const install = run();
const installedIndex = read(join(work, 'index.html'));
const installedHash = sha256(installedIndex);
stage('install', install.ok && installedHash !== originalHash, {
  ...install,
  bytesBefore: originalIndex.length,
  bytesAfter: installedIndex.length,
  indexSha256After: installedHash,
});

const verify = run('--verify');
stage('verify', verify.ok, { report: verify.output });

// The runtime must be defined before any app module that reads it at parse time.
// Only relative module tags count: CDN scripts (tailwind, cognito, lucide) are
// not app modules and legitimately load first.
const installedText = installedIndex.toString('utf8');
const runtimeAt = installedText.indexOf('crushx-runtime.iife.js');
const appTagPositions = [...installedText.matchAll(/<script[^>]+src="\.\/[^"]+\.(?:js|cjs)"/g)]
  .filter((match) => !match[0].includes('crushx-runtime.iife.js'))
  .map((match) => match.index);
const firstModuleAt = appTagPositions.length ? Math.min(...appTagPositions) : -1;
stage('runtime-precedes-app-modules', runtimeAt >= 0 && (firstModuleAt < 0 || runtimeAt < firstModuleAt), {
  runtimeAt,
  firstModuleAt,
  appModules: appTagPositions.length,
});

const second = run();
const idempotent = sha256(read(join(work, 'index.html'))) === installedHash;
stage('idempotent', second.ok && idempotent, { ...second, indexUnchanged: idempotent });

const appSourcesAfter = hashAppSources(work);
const untouched = JSON.stringify(appSourcesAfter) === JSON.stringify(appSourcesBefore);
stage('app-sources-untouched', untouched, {
  modulesHashed: Object.keys(appSourcesAfter).length,
  note: 'The installer patches index.html and adds the bundle; it must not rewrite the app.',
});

const rollback = run('--rollback');
const restoredHash = sha256(read(join(work, 'index.html')));
stage('rollback', rollback.ok && restoredHash === originalHash, {
  ...rollback,
  restored: restoredHash === originalHash,
});

rmSync(scratch, { recursive: true, force: true });

const passed = stages.filter((item) => item.passed).length;
const artifact = {
  generatedAt: new Date().toISOString(),
  target,
  ok: passed === stages.length,
  stages,
  summary: {
    stages: stages.length,
    passed,
    indexBytesBefore: originalIndex.length,
    indexSha256Before: originalHash,
    indexSha256Installed: installedHash,
    indexSha256Restored: restoredHash,
  },
};

writeFileSync(out, `${JSON.stringify(artifact, null, 1)}\n`);
console.log(`\n${passed}/${stages.length} stages passed -> ${out}`);
process.exit(artifact.ok ? 0 : 1);
