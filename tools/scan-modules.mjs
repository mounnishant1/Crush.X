#!/usr/bin/env node
/**
 * Phase 2 inventory: classify every production module against the shared
 * primitives, and say - per module - whether it was migrated or why not.
 *
 *   node tools/scan-modules.mjs --target <checkout> [--report artifacts/migration/module-inventory.json]
 *
 * The scan is pattern based on purpose: the point is coverage evidence, not
 * guessing at intent. A module with `requestAnimationFrame` is not automatically
 * wrong; the inventory records *which* primitive it owns so a reviewer can check
 * the decision instead of trusting a claim that "everything was migrated".
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const target = resolve(opt('target', '.'));
const reportPath = resolve(opt('report', 'artifacts/migration/module-inventory.json'));

const PATTERNS = {
  scrollLock: { re: /body\.style\.overflow\s*=/g, label: 'manual body scroll lock' },
  raf: { re: /requestAnimationFrame\s*\(/g, label: 'requestAnimationFrame chain' },
  touch: { re: /addEventListener\(\s*['"]touch(start|move|end|cancel)['"]/g, label: 'raw touch handlers' },
  pointer: { re: /addEventListener\(\s*['"]pointer(down|move|up)['"]/g, label: 'raw pointer handlers' },
  storage: { re: /localStorage\.(setItem|getItem|removeItem)\(/g, label: 'ad-hoc localStorage envelope' },
  dialog: { re: /aria-modal|role['"],\s*['"]dialog/g, label: 'self-managed modal dialog' },
  timers: { re: /setTimeout\s*\(/g, label: 'setTimeout scheduling' },
  popstate: { re: /addEventListener\(\s*['"]popstate['"]/g, label: 'popstate handling' },
};

/** Primitive -> the shared API that supersedes it, if one exists. */
const SUPERSEDED_BY = {
  scrollLock: 'CrushXRuntime.lockScroll() (token ledger)',
  raf: 'CrushXRuntime.frame() / CrushXRuntime.loop()',
  touch: 'CrushXRuntime.drag() (axis lock + velocity)',
  pointer: 'CrushXRuntime.drag() (axis lock + velocity)',
  storage: 'CrushXRuntime.moduleStorage() / StateStore drafts',
  dialog: 'OverlayCoordinator (registered via CrushXRuntime.overlay)',
};

/** Modules already patched by tools/migrate-modules.mjs (from its report). */
function migratedFiles() {
  const path = resolve('artifacts/migration/migration-report.json');
  if (!existsSync(path)) return new Map();
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'));
    const map = new Map();
    for (const rule of report.rules) {
      if (rule.status !== 'migrated' && rule.status !== 'already-migrated') continue;
      if (!map.has(rule.file)) map.set(rule.file, []);
      map.get(rule.file).push(rule.primitive);
    }
    return map;
  } catch {
    return new Map();
  }
}

/**
 * Decisions for primitives that are detected but deliberately left alone.
 * Every entry must explain *why*, because "deferred" without a reason is how
 * coverage claims rot.
 */
const DEFERRAL = {
  raf: 'one-shot or layout-coupled frame; the shared pump adds scheduling but not correctness, and rewriting per-callsite is a review risk',
  touch: 'gesture semantics are feature-specific (tab paging, camera shutter); arbitration needs a per-gesture contract, tracked as follow-up',
  pointer: 'same as touch: needs a per-gesture arbitration contract',
  storage: 'migrating the key changes the on-disk format; requires a version-migration path per module before it can move',
  dialog: 'dialog is created imperatively; moving it to the coordinator needs the module to own a lifecycle hook, tracked as follow-up',
  timers: 'feature logic (auto-dismiss, debounce), not a shared primitive',
  popstate: 'router ownership; the app must own Back semantics until the router itself is migrated',
};

const files = [];
for (const entry of readdirSync(target)) {
  if (entry.endsWith('.js') && statSync(join(target, entry)).isFile()) files.push(entry);
}
for (const dir of ['editor', 'operating-system']) {
  const base = join(target, dir);
  if (!existsSync(base)) continue;
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${entry}/`);
      else if (/\.(cjs|js)$/.test(entry)) files.push(`${prefix}${entry}`);
    }
  };
  walk(base, `${dir}/`);
}
files.sort();

const migrated = migratedFiles();
const modules = [];

for (const file of files) {
  let source = '';
  try {
    source = readFileSync(join(target, file), 'utf8');
  } catch {
    continue;
  }
  const primitives = {};
  for (const [key, { re, label }] of Object.entries(PATTERNS)) {
    const count = (source.match(re) || []).length;
    if (!count) continue;
    primitives[key] = {
      occurrences: count,
      label,
      supersededBy: SUPERSEDED_BY[key] || null,
      status: migrated.has(file) && key === 'scrollLock'
        ? 'migrated'
        : SUPERSEDED_BY[key]
          ? 'deferred'
          : 'not-applicable',
      reason: migrated.has(file) && key === 'scrollLock' ? null : DEFERRAL[key] || null,
    };
  }
  const owned = Object.entries(primitives);
  // A file patched by the codemod is 'migrated' even when the scanned pattern is
  // gone (that is the point of the patch), so the file list drives the status.
  const status = migrated.has(file)
    ? 'migrated'
    : owned.some(([, p]) => p.status === 'deferred')
      ? 'candidates-remaining'
      : 'no-shared-primitive';
  modules.push({
    file,
    bytes: Buffer.byteLength(source),
    status,
    migratedPrimitives: migrated.get(file) || [],
    primitives,
  });
}

const summary = {
  modulesScanned: modules.length,
  filesMigrated: modules.filter((m) => m.status === 'migrated').length,
  candidatesRemaining: modules.filter((m) => m.status === 'candidates-remaining').length,
  noSharedPrimitive: modules.filter((m) => m.status === 'no-shared-primitive').length,
  byPrimitive: Object.fromEntries(
    Object.keys(PATTERNS).map((key) => [
      key,
      {
        modules: modules.filter((m) => m.primitives[key]).length,
        migrated: modules.filter((m) => m.primitives[key]?.status === 'migrated').length,
        deferred: modules.filter((m) => m.primitives[key]?.status === 'deferred').length,
      },
    ]),
  ),
};

const report = {
  generatedAt: new Date().toISOString(),
  target,
  summary,
  modules,
};
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);

console.log(`modules scanned: ${summary.modulesScanned}`);
console.log(`  migrated:            ${summary.filesMigrated}`);
console.log(`  candidates remaining:${summary.candidatesRemaining}`);
console.log(`  no shared primitive: ${summary.noSharedPrimitive}`);
for (const [key, value] of Object.entries(summary.byPrimitive)) {
  if (!value.modules) continue;
  console.log(`  ${key.padEnd(11)} ${value.modules} modules (${value.migrated} migrated, ${value.deferred} deferred)`);
}
console.log(`-> ${reportPath}`);
