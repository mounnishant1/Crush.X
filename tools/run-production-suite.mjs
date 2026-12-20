#!/usr/bin/env node
/**
 * Run the production repository's own regression suite against a target tree and
 * record the result as evidence.
 *
 *   node tools/run-production-suite.mjs --target /tmp/prod4 \
 *        --label migrated+installed --out artifacts/production/regression-migrated.json
 *
 * The production tree ships ~58 `node:test` suites (237 tests) covering the app's
 * modules. Running them before and after a migration is the only way to show the
 * migration is behaviour-neutral rather than merely "syntax-valid".
 *
 * Browser suites (`*-browser.cjs`) are excluded: they need a Chromium binary that
 * this environment does not have. They are reported as not-run, not as passed.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const target = resolve(opt('target', '.'));
const label = opt('label', target);
const out = resolve(opt('out', `artifacts/production/regression-${label.replace(/[^a-z0-9]+/gi, '-')}.json`));
const testsDir = join(target, 'tests');
const timeoutMs = Number(opt('timeout', '600000'));

if (!existsSync(testsDir)) {
  console.error(`no tests/ directory in ${target}`);
  process.exit(2);
}

const files = readdirSync(testsDir).filter((f) => f.endsWith('.test.cjs')).sort();
const browserSuites = readdirSync(testsDir).filter((f) => f.endsWith('-browser.cjs')).sort();

let stdout = '';
let status = 0;
try {
  stdout = execFileSync(
    process.execPath,
    ['--test', '--test-force-exit', ...files.map((f) => join('tests', f))],
    { cwd: target, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
  );
} catch (error) {
  stdout = `${error.stdout || ''}`;
  status = error.status ?? 1;
}

const summary = {};
for (const key of ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'todo']) {
  const match = stdout.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  summary[key] = match ? Number(match[1]) : null;
}
const failures = [...stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);

const evidence = {
  generatedAt: new Date().toISOString(),
  label,
  target,
  node: process.version,
  suites: files.length,
  summary,
  failures,
  notRun: {
    browserSuites: browserSuites.length,
    reason: 'no Chromium/Puppeteer in this environment',
    files: browserSuites.slice(0, 10),
  },
  ok: summary.fail === 0 && summary.tests > 0 && status === 0,
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(
  `${label}: ${summary.pass}/${summary.tests} passed, ${summary.fail} failed, ` +
  `${summary.skipped} skipped (${files.length} suites)${failures.length ? `\n  failures: ${failures.join('; ')}` : ''}`,
);
console.log(`-> ${out}`);
process.exit(evidence.ok ? 0 : 1);
