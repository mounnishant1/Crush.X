'use strict';
/* Combined-tree browser regression driver.
 *
 * Runs every production browser suite against THIS checkout (never reuses a
 * branch's previous results), records per-suite exit codes, and writes
 * evidence/final-master/browser-regression.json.
 *
 * Environment:
 *   PLAYWRIGHT_MODULE      path to the playwright package (CI isolates it)
 *   CHROMIUM_EXECUTABLE    chromium/chrome binary (CI + sandbox override)
 *   CRUSHX_BROWSER_PORT    static server port (default 8123)
 *
 * Exits non-zero if any suite fails. Highlights (separate demo server on
 * 4173) runs only with --with-highlights. */
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.CRUSHX_BROWSER_PORT || 8000); // tests/frontend.cjs pins 127.0.0.1:8000
const OUT_DIR = path.join(ROOT, 'evidence', 'final-master');

const SUITES = [
  'tests/frontend.cjs',
  'tests/monochrome-player-icons-browser.cjs',
  'tests/navigation-touch-step254-browser.cjs',
  'tests/story-studio-navigation-step255-browser.cjs',
  'tests/search-reference-step261-browser.cjs',
  'tests/aura-ui-browser.cjs',
  'tests/content-ui-browser.cjs',
  'tests/content-connected-ui-browser.cjs',
  'tests/aura-remote-browser.cjs',
  'tests/os-feature-browser.cjs',
  'tests/story-motion-x-browser.cjs',
  'tests/story-motion-x-highlights-browser.cjs',
  'tests/whole-app-mock-smoke-browser.cjs',
  'tests/horizontal-nav-browser.cjs',
  'tests/reel-options-auto-hide-browser.cjs',
  'tests/auth-android-inputs-browser.cjs',
  'tests/dp-photo-viewer-browser.cjs'
];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.cjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2'
};

function startServer(port) {
  const server = http.createServer((req, res) => {
    try {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = path.normalize(url).replace(/^([/\\])+/, '');
      let file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
        res.writeHead(404); res.end('not found'); return;
      }
      if (fs.statSync(file).isDirectory()) {
        file = path.join(file, 'index.html');
        if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch { res.writeHead(500); res.end(); }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function runSuite(rel) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(ROOT, rel)], {
      cwd: ROOT,
      env: { ...process.env, CRUSHX_TEST_URL: `http://127.0.0.1:${PORT}/` },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let tail = '';
    child.stdout.on('data', d => { tail = (tail + d).slice(-4000); });
    child.stderr.on('data', d => { tail = (tail + d).slice(-4000); });
    child.on('close', code => resolve({ suite: rel, exitCode: code, ms: Date.now() - started, tail: code === 0 ? undefined : tail }));
  });
}

(async () => {
  const withHighlights = process.argv.includes('--with-highlights');
  const server = await startServer(PORT);
  const results = [];
  let failed = 0;
  try {
    for (const suite of SUITES) {
      const r = await runSuite(suite);
      results.push(r);
      console.log(`${r.exitCode === 0 ? 'PASS' : 'FAIL'} ${suite} (${r.ms}ms)`);
      if (r.exitCode !== 0) failed++;
    }
    if (withHighlights) {
      const demo = spawn(process.execPath, [path.join(ROOT, 'highlights-r2/demo/server.mjs')], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']
      });
      try {
        for (let i = 0; i < 30; i++) {
          const up = await new Promise(res => {
            const req = http.get('http://127.0.0.1:4173/', r => { r.resume(); res(r.statusCode === 200); });
            req.on('error', () => res(false));
            req.setTimeout(500, () => { req.destroy(); res(false); });
          });
          if (up) break;
          await new Promise(r => setTimeout(r, 500));
        }
        const r = await new Promise(resolve => {
          const started = Date.now();
          const child = spawn(process.execPath, [path.join(ROOT, 'highlights-r2/tests/browser.test.mjs')], {
            cwd: ROOT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe']
          });
          let tail = '';
          child.stdout.on('data', d => { tail = (tail + d).slice(-4000); });
          child.stderr.on('data', d => { tail = (tail + d).slice(-4000); });
          child.on('close', code => resolve({ suite: 'highlights-r2/tests/browser.test.mjs', exitCode: code, ms: Date.now() - started, tail: code === 0 ? undefined : tail }));
        });
        results.push(r);
        console.log(`${r.exitCode === 0 ? 'PASS' : 'FAIL'} ${r.suite} (${r.ms}ms)`);
        if (r.exitCode !== 0) failed++;
      } finally { demo.kill(); }
    }
  } finally { server.close(); }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    tree: 'combined production master (arena/2ae4757b-crush-x)',
    note: 'Fresh runs against this checkout; previous branch-specific results are not reused.',
    node: process.version,
    playwrightModule: process.env.PLAYWRIGHT_MODULE || 'playwright (default resolve)',
    chromiumExecutable: process.env.CHROMIUM_EXECUTABLE || 'playwright-managed',
    baseUrl: `http://127.0.0.1:${PORT}/`,
    total: results.length,
    passed: results.filter(r => r.exitCode === 0).length,
    failed,
    suites: results
  };
  fs.writeFileSync(path.join(OUT_DIR, 'browser-regression.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${report.passed}/${report.total} suites passed — evidence/final-master/browser-regression.json`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
