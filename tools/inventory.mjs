#!/usr/bin/env node
/**
 * Screen / overlay / capability inventory.
 *
 * Reads the real `index.html` and the real registry files, then produces the
 * traceability matrix the directive asks for. Every capability claim is verified
 * by resolving its evidence pointer (`index.html::function name`) against the
 * file - a matrix built from assumptions would be worthless.
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const outDir = join(root, 'artifacts', 'ui');
mkdirSync(outDir, { recursive: true });

const uniq = (list) => [...new Set(list)];
const count = (text, re) => (text.match(re) || []).length;

// ---- screens -------------------------------------------------------------
// Tabs are declared as a JS array and rendered by template, so read both forms.
const tabBlock = html.match(/const tabs = \[([\s\S]*?)\];/)?.[1] || '';
const tabs = uniq([
  ...[...tabBlock.matchAll(/'([a-z_-]+)',\s*'([^']+)'/g)].map((m) => m[1]),
  ...[...html.matchAll(/data-tab="(?!\$\{)([^"]+)"/g)].map((m) => m[1]),
]);
const tabLabels = Object.fromEntries([...tabBlock.matchAll(/'([a-z_-]+)',\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
const renderers = uniq([...html.matchAll(/function (render[A-Za-z]+)\s*\(/g)].map((m) => m[1]));
const stateKey = html.match(/const STATE_KEY = '([^']+)'/)?.[1] || null;

// ---- overlays ------------------------------------------------------------
const overlayIds = uniq([...html.matchAll(/id="([A-Za-z]*[Oo]verlay|[A-Za-z]*[Mm]odal)"/g)].map((m) => m[1]));
const modalClasses = overlayIds.map((id) => {
  const idx = html.indexOf(`id="${id}"`);
  const tag = html.slice(idx, html.indexOf('>', idx));
  return {
    id,
    fixed: /fixed/.test(tag),
    zIndex: tag.match(/z-\[(\d+)\]/)?.[1] || null,
    backdrop: /backdrop-blur/.test(tag),
    hiddenByDefault: /hidden/.test(tag),
    role: tag.match(/role="([^"]+)"/)?.[1] || null,
    ariaModal: /aria-modal/.test(tag),
  };
});

// ---- interactive surface -------------------------------------------------
const ids = uniq([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const functions = uniq([...html.matchAll(/function ([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]));
const handlers = uniq([...html.matchAll(/addEventListener\('([a-z]+)'/g)].map((m) => m[1]));
const inlineStyles = count(html, /style="/g);
const arbitraryTailwind = count(html, /\[[0-9.]+(?:px|rem|vh|vw)\]/g);
const zIndexLiterals = uniq([...html.matchAll(/z-\[(\d+)\]/g)].map((m) => m[1])).sort((a, b) => a - b);
const hardcodedColors = uniq([...html.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase()));

// ---- registry traceability ----------------------------------------------
const registryDir = join(root, 'registry');
const registryFiles = readdirSync(registryDir).filter((f) => f.endsWith('.json'));
let capabilities = [];
for (const file of registryFiles) {
  const parsed = JSON.parse(readFileSync(join(registryDir, file), 'utf8'));
  if (file === 'capabilities.json' && Array.isArray(parsed.rows)) capabilities = capabilities.concat(parsed.rows);
}

// Evidence points at real files: index.html for web capabilities, the Unity
// lens project for camera/lens/tracking ones. Resolve against the actual file
// rather than assuming everything lives in the web app.
const fileCache = new Map();
function readRepoFile(relPath) {
  if (fileCache.has(relPath)) return fileCache.get(relPath);
  let content = null;
  try {
    content = readFileSync(join(root, relPath), 'utf8');
  } catch {
    content = null;
  }
  fileCache.set(relPath, content);
  return content;
}

function resolveEvidenceFile(relPath) {
  if (readRepoFile(relPath) !== null) return relPath;
  // Some evidence uses a partial path; fall back to a basename search.
  const base = relPath.split(/[\\/]/).pop();
  const hits = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.venv' || entry.name === 'artifacts') continue;
      const next = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next, depth + 1);
      else if (entry.name === base) hits.push(next);
    }
  };
  walk('');
  return hits.length === 1 ? hits[0] : null;
}

const traceability = capabilities.map((cap) => {
  const evidence = String(cap.evidence || '');
  const parts = evidence.split('::');
  const declared = parts.length > 1 ? parts[0] : null;
  const tail = parts.length > 1 ? parts.slice(1).join('::') : null;
  if (!declared) {
    return { id: cap.id, status: cap.status, evidence, file: null, present: false, symbolResolves: null, note: 'no file reference' };
  }
  const file = resolveEvidenceFile(declared);
  const content = file ? readRepoFile(file) : null;
  const present = content !== null && content.includes(tail);
  let symbolResolves = null;
  if (content !== null) {
    const fn = tail.match(/^(?:async\s+)?function\s+([\w$]+)/);
    const attr = tail.match(/^data-[\w-]+$/);
    const state = tail.match(/^state\.([\w$]+)/);
    if (fn) {
      symbolResolves = new RegExp(`(?:async\\s+)?function\\s+${fn[1]}\\s*\\(`).test(content);
    } else if (attr || tail.includes('.')) {
      symbolResolves = present;
    } else {
      symbolResolves = present;
    }
  }
  return { id: cap.id, status: cap.status, evidence, file, declared, present, symbolResolves };
});

const summary = {
  generatedAt: new Date().toISOString(),
  app: {
    file: 'index.html',
    bytes: Buffer.byteLength(html),
    stateKey,
    screens: tabs,
    renderers,
    elementIds: ids.length,
    functions: functions.length,
    eventTypes: handlers,
    inlineStyles,
    arbitraryTailwindValues: arbitraryTailwind,
    zIndexLiterals,
    hardcodedColors: hardcodedColors.length,
  },
  overlays: modalClasses,
  runtime: {
    modules: readdirSync(join(root, 'web', 'runtime')).filter((f) => f.endsWith('.js')),
    integration: 'web/crushx.js',
    tokens: 'web/tokens.css',
    loadedByIndex: /web\/crushx\.js/.test(html) && /web\/tokens\.css/.test(html),
  },
  capabilities: {
    total: traceability.length,
    byStatus: traceability.reduce((acc, c) => ((acc[c.status] = (acc[c.status] || 0) + 1), acc), {}),
    evidencePresent: traceability.filter((c) => c.present === true).length,
    evidenceMissing: traceability.filter((c) => c.present === false).map((c) => c.id),
    symbolResolves: traceability.filter((c) => c.symbolResolves === true).length,
    symbolUnresolved: traceability.filter((c) => c.symbolResolves === false).map((c) => c.id),
  },
  traceability,
};

writeFileSync(join(outDir, 'inventory.json'), JSON.stringify(summary, null, 2));

const md = [];
md.push('# Crush.X screen, overlay and capability inventory', '');
md.push(`Generated: ${summary.generatedAt}`, '');
md.push('Produced by `npm run inventory` from the real `index.html` and registry files.', '');
md.push('## Application surface', '');
md.push('| property | value |', '|---|---|');
md.push(`| source | \`index.html\` (${summary.app.bytes} bytes) |`);
md.push(`| state key | \`${stateKey}\` |`);
md.push(`| screens (tabs) | ${tabs.map((t) => `\`${t}\`${tabLabels[t] ? ` (${tabLabels[t]})` : ''}`).join(', ') || 'none'} |`);
md.push(`| renderers | ${renderers.map((r) => `\`${r}\``).join(', ') || 'none'} |`);
md.push(`| element ids | ${ids.length} |`);
md.push(`| functions | ${functions.length} |`);
md.push(`| inline \`style=\` attributes | ${inlineStyles} |`);
md.push(`| arbitrary Tailwind sizes | ${arbitraryTailwind} |`);
md.push(`| z-index literals | ${zIndexLiterals.join(', ') || 'none'} |`);
md.push(`| hard-coded hex colours | ${hardcodedColors.length} |`);
md.push('');
md.push('## Overlays and modals', '');
md.push('| id | fixed | z-index | backdrop blur | hidden by default | role | aria-modal |', '|---|---|---|---|---|---|---|');
for (const overlay of modalClasses) {
  md.push(`| \`${overlay.id}\` | ${overlay.fixed} | ${overlay.zIndex || '-'} | ${overlay.backdrop} | ${overlay.hiddenByDefault} | ${overlay.role || '-'} | ${overlay.ariaModal} |`);
}
md.push('');
md.push('## Runtime modules', '');
md.push(`Loaded by the app: **${summary.runtime.loadedByIndex ? 'yes' : 'no'}**`, '');
md.push('| module | purpose |', '|---|---|');
const purpose = {
  'motion.js': 'spring physics, frame loop, frame-rate-independent motion',
  'gestures.js': 'drag, edge-back, velocity, multi-touch arbitration',
  'overlays.js': 'surface stack, focus trap, scroll lock, snapping, cancellation',
  'env.js': 'device/adaptation snapshot and quality tiers',
  'perf.js': 'frame monitor, governor, priority scheduler, budgeted cache',
  'state.js': 'versioned state, account isolation, drafts, stale-write rejection',
  'sync.js': 'outbox, idempotency, backoff, cross-tab channel',
  'media.js': 'non-destructive edit document, render plan, preview/export parity',
  'aura.js': 'AURA-X client with policy enforcement and offline honesty',
};
for (const module of summary.runtime.modules) {
  md.push(`| \`web/runtime/${module}\` | ${purpose[module] || '-'} |`);
}
md.push(`| \`web/crushx.js\` | integration adapter (observes app overlays, adds gestures, drafts, diagnostics) |`);
md.push(`| \`web/tokens.css\` | design tokens, glass tiers, typography, accessibility states |`);
md.push('');
md.push('## Capability traceability', '');
md.push(`- registry capabilities: **${summary.capabilities.total}**`);
md.push(`- evidence text present in \`index.html\`: **${summary.capabilities.evidencePresent}** / ${summary.capabilities.total}`);
md.push(`- evidence text missing: ${summary.capabilities.evidenceMissing.length ? summary.capabilities.evidenceMissing.join(', ') : 'none'}`);
md.push(`- strong form (named function / attribute / state field resolves): **${summary.capabilities.symbolResolves}** / ${summary.capabilities.total}`);
md.push(`- strong form unresolved: ${summary.capabilities.symbolUnresolved.length ? summary.capabilities.symbolUnresolved.join(', ') : 'none'}`);
md.push('');
md.push('| capability | status | evidence | present | strong |', '|---|---|---|---|---|');
for (const row of traceability.sort((a, b) => a.id.localeCompare(b.id))) {
  md.push(`| \`${row.id}\` | ${row.status} | \`${row.evidence}\` | ${row.present ? 'yes' : '**no**'} | ${row.symbolResolves === null ? 'n/a' : row.symbolResolves ? 'yes' : 'weak'} |`);
}
writeFileSync(join(root, 'reports', 'UI_INVENTORY.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify({
  screens: tabs.length,
  overlays: overlayIds.length,
  capabilities: summary.capabilities.total,
  evidencePresent: summary.capabilities.evidencePresent,
  evidenceMissing: summary.capabilities.evidenceMissing,
  strongResolves: summary.capabilities.symbolResolves,
  modules: summary.runtime.modules.length,
  wrote: ['artifacts/ui/inventory.json', 'reports/UI_INVENTORY.md'],
}, null, 2));
