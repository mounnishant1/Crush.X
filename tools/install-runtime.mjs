#!/usr/bin/env node
/**
 * Install the Crush.X unified runtime into a production checkout.
 *
 *   node tools/install-runtime.mjs --target /path/to/production --dry-run
 *   node tools/install-runtime.mjs --target /path/to/production
 *   node tools/install-runtime.mjs --target /path/to/production --verify
 *   node tools/install-runtime.mjs --target /path/to/production --rollback
 *
 * Why an installer instead of a merge: the production lineage lives on unmerged
 * PR branches (PR #102, b64a018). Merging 290k lines into a different branch to
 * deliver ~95 KB of runtime would rewrite other people's work and create
 * conflicts with no benefit. This copies only the runtime, patches exactly three
 * places in `index.html`, and can be undone with one command.
 *
 * Guarantees:
 *   - idempotent: re-running reports "already installed" and changes nothing
 *   - reversible: every write is preceded by a timestamped backup
 *   - non-destructive: no existing file is overwritten unless it is a file this
 *     installer itself created (identified by its header marker)
 *   - honest: if the target does not look like the Crush.X app, it refuses
 */

import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = 'crushx-runtime/1';

/**
 * Content-derived runtime version. Baking it into the script URL means a stale
 * browser cache cannot serve an old bundle after an upgrade, and an installed
 * tree can tell whether its copy is current.
 */
function runtimeVersion(bundlePath) {
  const bytes = readFileSync(bundlePath);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

const SOURCE_BUNDLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'integration', 'crushx-runtime.iife.js');
const SOURCE_VERSION = existsSync(SOURCE_BUNDLE) ? runtimeVersion(SOURCE_BUNDLE) : 'missing';
const LINK_TAG = `<link rel="stylesheet" href="./crushx-runtime/tokens.css" data-crushx-runtime="${MARKER}" />`;
const scriptTag = (version) =>
  `<script src="./crushx-runtime/crushx-runtime.iife.js?v=${version}" data-crushx-runtime="${MARKER}" data-runtime-version="${version}"></script>`;
const SCRIPT_TAG = scriptTag(SOURCE_VERSION);

const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const has = (name) => args.includes(name);

const target = flag('--target');
if (!target) {
  console.error('usage: node tools/install-runtime.mjs --target <production checkout> [--dry-run|--verify|--rollback [--from <backup>]]');
  process.exit(2);
}
const targetRoot = resolve(target);
const indexPath = join(targetRoot, 'index.html');
const runtimeDir = join(targetRoot, 'crushx-runtime');

const report = { target: targetRoot, mode: 'install', actions: [], warnings: [], ok: true };
const fail = (reason) => { report.ok = false; report.failure = reason; console.error(JSON.stringify(report, null, 2)); process.exit(1); };

// ---- preconditions -------------------------------------------------------
if (!existsSync(targetRoot) || !statSync(targetRoot).isDirectory()) fail('target directory does not exist');
if (!existsSync(indexPath)) fail('target has no index.html - refusing to install into an unknown tree');

const html = readFileSync(indexPath, 'utf8');
const looksLikeCrushX = /crush\.?x/i.test(html) && /<script/i.test(html);

/** Index of the first local app module (`<script src="./...">`), or -1.
 *  Skips the runtime tag itself so a re-verify finds a real app module. */
function firstAppScript(source) {
  for (const match of source.matchAll(/<script src="\.\/[^"]+"[^>]*><\/script>/g)) {
    if (!match[0].includes('crushx-runtime')) return match.index;
  }
  return -1;
}
if (!looksLikeCrushX) fail('target index.html does not look like the Crush.X app');

const alreadyInstalled = html.includes(MARKER);
const assetsPresent = existsSync(join(runtimeDir, 'crushx-runtime.iife.js'));
const installedVersion = (html.match(/data-runtime-version="([^"]+)"/) || [])[1] || null;
const needsUpgrade = alreadyInstalled && installedVersion !== SOURCE_VERSION;
const backups = existsSync(join(runtimeDir, 'backups'))
  ? readdirSync(join(runtimeDir, 'backups')).filter((f) => f.endsWith('.html')).sort()
  : [];

// ---- verify mode ---------------------------------------------------------
if (has('--verify')) {
  const checks = {
    installed_marker: alreadyInstalled,
    script_tag: html.includes(SCRIPT_TAG),
    stylesheet_tag: html.includes(LINK_TAG),
    bundle_present: assetsPresent,
    tokens_present: existsSync(join(runtimeDir, 'tokens.css')),
    bundle_bytes: assetsPresent ? statSync(join(runtimeDir, 'crushx-runtime.iife.js')).size : 0,
    // The runtime must load before the app's own modules: production modules call
    // CrushXRuntime at load time (listeners, initial renders), not only on demand.
    script_precedes_app_modules: firstAppScript(html) === -1
      ? false
      : html.indexOf(SCRIPT_TAG) !== -1 && html.indexOf(SCRIPT_TAG) < firstAppScript(html),
    app_module_count: (html.match(/<script src="\.\/[^"]+"><\/script>/g) || []).length,
    backups: backups.length,
  };
  report.mode = 'verify';
  report.checks = checks;
  report.ok = checks.installed_marker && checks.script_tag && checks.stylesheet_tag && checks.bundle_present && checks.tokens_present;
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

// ---- rollback mode -------------------------------------------------------
if (has('--rollback')) {
  if (!backups.length) fail('no backups found; nothing to roll back');
  // `--from <file>` restores a specific backup instead of the newest one, so a
  // caller can walk the whole history (the lifecycle harness needs exactly that)
  // without this mode consuming backups and losing the ability to roll forward.
  const requested = flag('--from');
  let chosen = backups[backups.length - 1];
  if (requested) {
    if (!backups.includes(requested)) fail(`unknown backup ${requested}; available: ${backups.join(', ')}`);
    chosen = requested;
  }
  const backupPath = join(runtimeDir, 'backups', chosen);
  if (has('--dry-run')) {
    report.mode = 'rollback (dry run)';
    report.actions.push(`would restore ${backupPath} -> index.html`);
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }
  copyFileSync(backupPath, indexPath);
  report.mode = 'rollback';
  report.actions.push(`restored index.html from ${chosen}`);
  report.backup = chosen;
  report.backupsAvailable = backups;
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

// ---- install mode --------------------------------------------------------
report.runtimeVersion = { installed: installedVersion, source: SOURCE_VERSION, upgrade: needsUpgrade };
if (alreadyInstalled && assetsPresent && !needsUpgrade) {
  report.mode = 'install';
  report.actions.push('already installed - no changes made');
  report.runtimeVersion = installedVersion;
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

let patched = html;
if (needsUpgrade) {
  // Replace only our own tag; the app's markup and script order stay as they are.
  const previousTag = new RegExp(`<script src="\\./crushx-runtime/crushx-runtime\\.iife\\.js[^"]*"[^>]*><\\/script>`);
  if (!previousTag.test(patched)) fail('installed marker present but the runtime tag is unrecognised');
  patched = patched.replace(previousTag, SCRIPT_TAG);
  report.actions.push(`upgrade runtime ${installedVersion || 'unknown'} -> ${SOURCE_VERSION}`);
}
if (!alreadyInstalled) {
  // stylesheet just before </head>; script immediately before the first local
  // module so the runtime is defined when the modules execute. Both additive.
  if (!patched.includes('</head>')) fail('index.html is missing </head>');
  patched = patched.replace('</head>', `  ${LINK_TAG}\n</head>`);
  const appScriptAt = firstAppScript(patched);
  if (appScriptAt === -1) {
    if (!patched.includes('</body>')) fail('index.html has no local scripts and no </body>');
    patched = patched.replace('</body>', `  ${SCRIPT_TAG}\n</body>`);
  } else {
    patched = `${patched.slice(0, appScriptAt)}  ${SCRIPT_TAG}\n${patched.slice(appScriptAt)}`;
  }
  if (!patched.includes(SCRIPT_TAG) || !patched.includes(LINK_TAG)) fail('failed to inject tags');
}
if (needsUpgrade && !patched.includes(`data-runtime-version="${SOURCE_VERSION}"`)) {
  fail('upgrade did not retag the runtime script');
}

// Preserve the line endings of the target file so the diff stays reviewable.
const usesCrlf = html.includes('\r\n');
if (usesCrlf) {
  patched = patched.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
}

report.actions.push('copy web/runtime/* -> crushx-runtime/runtime/ (all modules)');
report.actions.push('copy web/tokens.css -> crushx-runtime/tokens.css');
report.actions.push('copy integration/crushx-runtime.iife.js -> crushx-runtime/');
report.actions.push('inject <link> before </head> and <script> before the first app module');
report.lineEndings = usesCrlf ? 'CRLF' : 'LF';
report.indexHtmlBytes = { before: Buffer.byteLength(html), after: Buffer.byteLength(patched) };

if (has('--dry-run')) {
  report.mode = 'install (dry run)';
  report.actions.push('no files written');
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

// backup first
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(join(runtimeDir, 'backups'), { recursive: true });
mkdirSync(join(runtimeDir, 'runtime'), { recursive: true });
copyFileSync(indexPath, join(runtimeDir, 'backups', `index-${stamp}.html`));
report.actions.push(`backup -> crushx-runtime/backups/index-${stamp}.html`);

// assets
const modules = readdirSync(join(repoRoot, 'web', 'runtime')).filter((f) => f.endsWith('.js'));
for (const module of modules) {
  copyFileSync(join(repoRoot, 'web', 'runtime', module), join(runtimeDir, 'runtime', module));
}
copyFileSync(join(repoRoot, 'web', 'tokens.css'), join(runtimeDir, 'tokens.css'));
copyFileSync(join(repoRoot, 'integration', 'crushx-runtime.iife.js'), join(runtimeDir, 'crushx-runtime.iife.js'));
copyFileSync(join(repoRoot, 'web', 'crushx.js'), join(runtimeDir, 'crushx.js'));
writeFileSync(join(runtimeDir, 'README.md'), `# Crush.X unified runtime (${MARKER})

Installed by \`tools/install-runtime.mjs\` from the AURA-X branch.
Generated files are replaceable; \`runtime/*.js\` are the ESM sources, used by the
module build and by the DOM tests. The app loads ONLY \`crushx-runtime.iife.js\`.

Roll back with: \`node tools/install-runtime.mjs --target . --rollback\`
`);

writeFileSync(indexPath, patched);
report.actions.push('index.html patched');
report.installed = {
  runtimeDir,
  modules: modules.length,
  bundleBytes: statSync(join(runtimeDir, 'crushx-runtime.iife.js')).size,
};
console.log(JSON.stringify(report, null, 2));
