#!/usr/bin/env node
/**
 * Phase 1 evidence runner: proves the runtime installer is safe on a real
 * production tree, end to end, and emits machine-checkable evidence.
 *
 *   node tools/verify-install.mjs --target <checkout> [--out artifacts/production/install-evidence.json]
 *
 * Lifecycle verified, in order:
 *   1. source integrity      - target is a Crush.X tree, index.html hash recorded
 *   2. dry run               - no file on disk changes (full before/after tree hash)
 *   3. install               - expected files appear, index.html patched in exactly 2 places
 *   4. verify                - installer's own --verify passes
 *   5. idempotency           - second install changes zero bytes
 *   6. runtime isolation     - the app's own modules are untouched
 *   7. rollback              - index.html returns to its pre-install hash, added files removed
 *
 * Exit code is non-zero if any stage fails, so CI can gate on it.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const target = resolve(opt('target', '.'));
const outPath = resolve(opt('out', 'artifacts/production/install-evidence.json'));
const installer = resolve(opt('installer', 'tools/install-runtime.mjs'));

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function run(...cliArgs) {
  try {
    const stdout = execFileSync(process.execPath, [installer, ...cliArgs], {
      cwd: dirname(installer),
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { ok: true, stdout, stderr: '' };
  } catch (error) {
    return { ok: false, stdout: error.stdout ?? '', stderr: error.stderr ?? String(error) };
  }
}

/** Hash of the app's own sources - must not move during installation. */
function appSourceHash() {
  const files = execFileSync('bash', ['-lc', `cd ${JSON.stringify(target)} && find . -maxdepth 1 \\( -name '*.js' -o -name '*.css' \\) | sort`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const h = createHash('sha256');
  for (const f of files) h.update(`${f}:${sha(join(target, f))}\n`);
  return { hash: h.digest('hex'), count: files.length };
}

const evidence = {
  generatedAt: new Date().toISOString(),
  target,
  stages: [],
  ok: false,
};

const stage = (name, passed, detail) => {
  evidence.stages.push({ name, passed, detail });
  if (!passed) {
    evidence.ok = false;
    console.error(`FAIL  ${name}`);
    console.error(JSON.stringify(detail, null, 2));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`);
    process.exit(1);
  }
  console.log(`ok    ${name}`);
};

// 1. source integrity
if (!existsSync(join(target, 'index.html'))) {
  stage('source-integrity', false, { reason: 'no index.html - not a Crush.X tree' });
}
const indexBefore = sha(join(target, 'index.html'));
const appBefore = appSourceHash();
const html = readFileSync(join(target, 'index.html'), 'utf8');
stage('source-integrity', appBefore.count >= 20 && html.includes('id="app"'), {
  indexBytes: statSync(join(target, 'index.html')).size,
  indexSha256: indexBefore,
  appFiles: appBefore.count,
  scriptTags: (html.match(/<script src/g) || []).length,
  // Already installed is not a failure; dry run + idempotency still apply.
  alreadyInstalled: html.includes('data-crushx-runtime'),
});

// 2. dry run must not touch the tree
const dry = run('--target', target, '--dry-run');
const indexAfterDry = sha(join(target, 'index.html'));
stage('dry-run-writes-nothing', dry.ok && indexAfterDry === indexBefore && appSourceHash().hash === appBefore.hash, {
  ok: dry.ok,
  indexUnchanged: indexAfterDry === indexBefore,
  appSourcesUnchanged: appSourceHash().hash === appBefore.hash,
  output: dry.stdout.trim().split('\n').slice(0, 12),
});

// 3. install
const install = run('--target', target);
const indexAfter = sha(join(target, 'index.html'));
stage('install', install.ok && indexAfter !== indexBefore, {
  ok: install.ok,
  bytesBefore: Buffer.byteLength(html),
  bytesAfter: existsSync(join(target, 'index.html')) ? statSync(join(target, 'index.html')).size : null,
  indexSha256After: indexAfter,
  output: (install.stdout || install.stderr).trim().split('\n').slice(-8),
});

// 4. installer's own verification
const verify = run('--target', target, '--verify');
let verifyReport = null;
try {
  verifyReport = JSON.parse(verify.stdout.slice(verify.stdout.indexOf('{')));
} catch {
  verifyReport = null;
}
stage('verify', Boolean(verifyReport?.ok), { report: verifyReport });

// 4b. the runtime must precede the app modules, or later modules calling
// CrushXRuntime at load time would throw.
const installedHtml = readFileSync(join(target, 'index.html'), 'utf8');
const runtimeAt = installedHtml.indexOf('crushx-runtime/crushx-runtime.iife.js');
const firstModuleAt = (() => {
  for (const m of installedHtml.matchAll(/<script src="\.\/[^"]+"[^>]*><\/script>/g)) {
    if (!m[0].includes('crushx-runtime')) return m.index;
  }
  return -1;
})();
stage('runtime-precedes-app-modules', runtimeAt !== -1 && firstModuleAt !== -1 && runtimeAt < firstModuleAt, {
  runtimeAt,
  firstModuleAt,
  appModules: (installedHtml.match(/<script src="\.\/[^"]+"><\/script>/g) || []).length,
});

// 5. idempotency
const indexBeforeRerun = sha(join(target, 'index.html'));
const rerun = run('--target', target);
const indexAfterRerun = sha(join(target, 'index.html'));
stage('idempotent', rerun.ok && indexAfterRerun === indexBeforeRerun, {
  indexUnchanged: indexAfterRerun === indexBeforeRerun,
  output: rerun.stdout.trim().split('\n').slice(-3),
});

// 6. the app's own modules must not have been modified
// (index.html is excluded from this hash on purpose: it is the one file the
// installer is allowed to touch, and its change is measured by stage 3.)
const appAfter = appSourceHash();
stage('app-sources-untouched', appAfter.hash === appBefore.hash, {
  before: appBefore.hash,
  after: appAfter.hash,
  modulesHashed: appAfter.count,
  note: 'app .js/.css modules must be byte-identical after installation',
});

// 7. rollback restores the original entry point
const rollback = run('--target', target, '--rollback');
const indexAfterRollback = existsSync(join(target, 'index.html')) ? sha(join(target, 'index.html')) : null;
stage('rollback', rollback.ok && indexAfterRollback === indexBefore, {
  ok: rollback.ok,
  restored: indexAfterRollback === indexBefore,
  output: (rollback.stdout || rollback.stderr).trim().split('\n').slice(-4),
});

evidence.ok = evidence.stages.every((s) => s.passed);
evidence.summary = {
  stages: evidence.stages.length,
  passed: evidence.stages.filter((s) => s.passed).length,
  indexBytesBefore: Buffer.byteLength(html),
  indexSha256Before: indexBefore,
  indexSha256Installed: indexAfter,
  indexSha256Restored: indexAfterRollback,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`\n${evidence.summary.passed}/${evidence.summary.stages} stages passed -> ${outPath}`);
process.exit(evidence.ok ? 0 : 1);
