#!/usr/bin/env node
/**
 * Run a production tree's browser suites in real Chromium and record evidence.
 *
 *   node tools/browser/run-suites.mjs --target /tmp/prod4 \
 *        --out artifacts/browser/browser-suites.json
 *
 * Each suite is an independent Node script (the production repo's convention),
 * so success is "exit code 0 and no FAIL line". The server is started once on
 * the port the suites expect (8000) and stopped afterwards; a suite that needs a
 * differently-shaped origin fails loudly instead of silently passing.
 *
 * Environment required for this sandbox: a Chromium binary plus the NSS libs.
 * The runner sets them for its children so results are reproducible from one
 * command.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const target = resolve(opt('target', '.'));
const out = resolve(opt('out', 'artifacts/browser/browser-suites.json'));
const port = Number(opt('port', '8000'));
const timeoutMs = Number(opt('timeout', '240000'));
const only = opt('only', null);

const chromium = process.env.CRUSHX_CHROMIUM || '/tmp/chromium';
const libs = process.env.CRUSHX_CHROMIUM_LIBS || '/tmp/chromium-libs/lib';
const shim = resolve('tools/browser/pw-shim.cjs');
const serveScript = resolve('tools/browser/serve.mjs');

const testsDir = join(target, 'tests');
const suites = readdirSync(testsDir)
  .filter((f) => f.endsWith('-browser.cjs'))
  .filter((f) => !only || f.includes(only))
  .sort();

const evidence = {
  generatedAt: new Date().toISOString(),
  target,
  browser: null,
  suites: [],
  summary: { total: suites.length, passed: 0, failed: 0 },
  environment: {
    chromium: existsSync(chromium) ? chromium : null,
    libs: existsSync(libs) ? libs : null,
    shim,
    note: 'Headless Chromium in a container: no GPU, no camera, CDN assets unreachable.',
  },
};

function startServer() {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [serveScript, '--root', target, '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    child.stdout.on('data', (buffer) => {
      const text = buffer.toString();
      if (!settled && text.includes('listening')) {
        settled = true;
        resolvePromise(child);
      }
    });
    child.on('exit', (code) => {
      if (!settled) reject(new Error(`server exited early (${code})`));
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolvePromise(child);
      }
    }, 2000);
  });
}

// Confirm the browser identity once, so the evidence names what actually ran.
const browserProbe = spawnSync(process.execPath, ['-e', `
  const { chromium } = require(${JSON.stringify(shim)});
  (async () => {
    const b = await chromium.launch({ headless: true });
    console.log(JSON.stringify({ version: b.version() }));
    await b.close();
  })().catch((e) => { console.error(e.message); process.exit(1); });
`], { env: { ...process.env, PLAYWRIGHT_MODULE: shim, LD_LIBRARY_PATH: libs, CRUSHX_CHROMIUM: chromium }, encoding: 'utf8' });
try {
  evidence.browser = JSON.parse(browserProbe.stdout.trim().split('\n').pop());
} catch {
  evidence.browser = { version: null, error: browserProbe.stderr.trim().slice(0, 300) };
}

const server = await startServer();
try {
  for (const suite of suites) {
    const started = Date.now();
    const run = spawnSync(process.execPath, [join('tests', suite)], {
      cwd: target,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { ...process.env, PLAYWRIGHT_MODULE: shim, LD_LIBRARY_PATH: libs, CRUSHX_CHROMIUM: chromium },
    });
    const stdout = `${run.stdout || ''}`.trim();
    const stderr = `${run.stderr || ''}`.trim();
    const failLines = stdout.split('\n').filter((line) => /(^FAIL|^✖|Error:)/.test(line.trim()));
    const passLines = stdout.split('\n').filter((line) => line.trim().startsWith('PASS'));
    const passed = run.status === 0 && failLines.length === 0;
    evidence.suites.push({
      file: suite,
      passed,
      exitCode: run.status,
      durationMs: Date.now() - started,
      assertions: passLines.length,
      output: stdout.split('\n').slice(0, 12),
      failure: passed ? null : (failLines.length ? failLines.slice(0, 5) : stderr.slice(0, 600) || 'non-zero exit'),
    });
    if (passed) evidence.summary.passed += 1;
    else evidence.summary.failed += 1;
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${suite}  ${Date.now() - started}ms`);
  }
} finally {
  server.kill();
}

evidence.summary.allPassed = evidence.summary.failed === 0 && evidence.summary.total > 0;
evidence.blocked = evidence.browser?.version ? [] : ['browser did not start'];
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`\n${evidence.summary.passed}/${evidence.summary.total} browser suites passed (${evidence.browser?.version || 'no browser'})`);
console.log(`-> ${out}`);
process.exit(evidence.summary.allPassed ? 0 : 1);
