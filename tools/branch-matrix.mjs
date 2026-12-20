#!/usr/bin/env node
/**
 * Cross-branch reconciliation matrix (Phase 9).
 *
 * Reads pull-request metadata - never the branch contents - and produces a
 * traceable matrix: which domain each open PR belongs to, which files it touches,
 * which of those files the shared runtime already owns or has migrated, and which
 * PRs collide with each other. The output exists so that integration decisions are
 * made per-file with evidence instead of by a blind merge.
 *
 * Deliberately does not merge, cherry-pick or push anything.
 *
 *   node tools/branch-matrix.mjs                      # uses cached gh output if present
 *   node tools/branch-matrix.mjs --fetch               # refresh from GitHub first
 *   node tools/branch-matrix.mjs --prs a.json --merged b.json --tree /tmp/prod4
 *
 * Missing metadata is recorded as "unknown", never guessed.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const flag = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};

/** Domain classifier: ordered, first match wins. */
const DOMAINS = [
  { id: 'unity', test: /^(Assets|ProjectSettings|Packages)\/|\.unity$|\.asmdef$|\.cs$|\.shader$|\.meta$/ },
  { id: 'android', test: /^(android|platforms)\/|AndroidManifest|build\.gradle/i },
  { id: 'camera', test: /camera|lens|beauty|funny|filter|shutter|capture/i },
  { id: 'avatar', test: /avatar|blendshape|rig|morph|gltf/i },
  { id: 'editor', test: /editor|story-|reel|timeline|clip|keyframe|typography|sticker/i },
  { id: 'aura', test: /aura|inference|model|engine|policy|consent/i },
  { id: 'sync', test: /sync|storage|sync-outbox|account|auth|cognito/i },
  { id: 'runtime', test: /runtime|crushx\.js|tokens\.css|bundle|iife/i },
  { id: 'docs', test: /^(docs|reports)\/|\.md$|^README/i },
  { id: 'tests', test: /^(tests|tools)\/|\.test\.|\.spec\./ },
];

const classify = (path) => DOMAINS.find((domain) => domain.test.test(path))?.id ?? 'other';

/** Files the integrated tree already rewrote or installed. Touching them risks a conflict. */
const OWNED_PATTERNS = [
  { pattern: /^index\.html$/, label: 'installed index.html (runtime script/stylesheet tags)' },
  { pattern: /^crushx-runtime\//, label: 'installed runtime bundle' },
  { pattern: /^web\/runtime\//, label: 'shared runtime module' },
  { pattern: /^web\/crushx\.js$/, label: 'runtime DOM adapter' },
  { pattern: /^web\/tokens\.css$/, label: 'shared design tokens' },
];

function fetchJson(command, fallbackPath) {
  try {
    const stdout = execFileSync('gh', command, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    writeFileSync(fallbackPath, stdout);
    return JSON.parse(stdout);
  } catch (error) {
    if (existsSync(fallbackPath)) {
      console.log(`# gh failed (${String(error.message).split('\n')[0]}); using cached ${fallbackPath}`);
      return JSON.parse(readFileSync(fallbackPath, 'utf8'));
    }
    throw error;
  }
}

const openPath = resolve(ROOT, 'artifacts/reconciliation/prs-open.json');
const mergedPath = resolve(ROOT, 'artifacts/reconciliation/prs-merged.json');
mkdirSync(dirname(openPath), { recursive: true });

let open = null;
let merged = null;
const prsArg = flag('--prs');
const mergedArg = flag('--merged');

if (prsArg) open = JSON.parse(readFileSync(prsArg, 'utf8'));
else if (has('--fetch')) {
  open = fetchJson(['pr', 'list', '--state', 'open', '--limit', '100', '--json',
    'number,title,headRefName,baseRefName,isDraft,updatedAt,additions,deletions,headRefOid,files'], openPath);
} else if (existsSync(openPath)) open = JSON.parse(readFileSync(openPath, 'utf8'));

if (mergedArg) merged = JSON.parse(readFileSync(mergedArg, 'utf8'));
else if (has('--fetch')) {
  merged = fetchJson(['pr', 'list', '--state', 'merged', '--limit', '60', '--json',
    'number,title,headRefName,mergedAt,files'], mergedPath);
} else if (existsSync(mergedPath)) merged = JSON.parse(readFileSync(mergedPath, 'utf8'));

if (!open) {
  console.error('no PR metadata: run with --fetch, or pass --prs <file>');
  process.exit(1);
}

// ---- per-PR analysis -------------------------------------------------------
const prs = open.map((pr) => {
  const files = (pr.files ?? []).map((file) => file.path);
  const domains = {};
  files.forEach((path) => {
    const domain = classify(path);
    domains[domain] = (domains[domain] ?? 0) + 1;
  });
  const collisions = files.flatMap((path) => OWNED_PATTERNS
    .filter((owned) => owned.pattern.test(path))
    .map((owned) => ({ path, because: owned.label })));
  const primary = Object.entries(domains).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'empty';
  // A PR that touches only docs/tests cannot break a runtime; one that touches
  // index.html or the runtime can, and must be reviewed by hand.
  const risk = collisions.length > 0 ? 'collides-with-runtime'
    : primary === 'docs' || primary === 'tests' ? 'additive'
      : files.length > 40 ? 'large-surface'
        : 'review';
  return {
    number: pr.number,
    title: pr.title,
    head: pr.headRefName,
    base: pr.baseRefName ?? null,
    draft: Boolean(pr.isDraft),
    headOid: pr.headRefOid ?? null,
    updatedAt: pr.updatedAt ?? null,
    size: { files: files.length, additions: pr.additions ?? null, deletions: pr.deletions ?? null },
    primary,
    domains,
    risk,
    collisions,
    files,
  };
});

// ---- pair collisions: PRs that touch the same files ------------------------
const byFile = new Map();
prs.forEach((pr) => pr.files.forEach((path) => {
  if (!byFile.has(path)) byFile.set(path, []);
  byFile.get(path).push(pr.number);
}));
const pairs = new Map();
byFile.forEach((numbers, path) => {
  if (numbers.length < 2) return;
  const unique = [...new Set(numbers)].sort((a, b) => a - b);
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const key = `${unique[i]}:${unique[j]}`;
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(path);
    }
  }
});
const collisions = [...pairs.entries()]
  .map(([key, files]) => {
    const [a, b] = key.split(':').map(Number);
    return { a, b, files: files.length, sample: files.slice(0, 4) };
  })
  .sort((x, y) => y.files - x.files);

// ---- already-merged domains: what is actually left ------------------------
const mergedDomains = {};
(merged ?? []).forEach((pr) => {
  (pr.files ?? []).forEach((file) => {
    const domain = classify(file.path);
    mergedDomains[domain] = (mergedDomains[domain] ?? 0) + 1;
  });
});

const domainTotals = {};
prs.forEach((pr) => Object.entries(pr.domains).forEach(([domain, count]) => {
  domainTotals[domain] = domainTotals[domain] ?? { files: 0, prs: 0 };
  domainTotals[domain].files += count;
  domainTotals[domain].prs += 1;
}));

const artifact = {
  generatedAt: new Date().toISOString(),
  source: has('--fetch') ? 'gh (fetched)' : (prsArg ? 'file' : 'cache'),
  policy: {
    mergesPerformed: 0,
    note: 'Read-only analysis. No branch was merged, cherry-picked or pushed by this tool.',
  },
  summary: {
    openPrs: prs.length,
    mergedPrsAnalysed: (merged ?? []).length,
    openFiles: new Set(prs.flatMap((pr) => pr.files)).size,
    risk: prs.reduce((totals, pr) => {
      totals[pr.risk] = (totals[pr.risk] ?? 0) + 1;
      return totals;
    }, {}),
    domains: domainTotals,
    alreadyMergedDomains: mergedDomains,
    collidingPairs: collisions.length,
  },
  domains: domainTotals,
  prs,
  collisions,
};

const outJson = resolve(ROOT, 'artifacts/reconciliation/branch-matrix.json');
writeFileSync(outJson, `${JSON.stringify(artifact, null, 1)}\n`);

// ---- readable report ------------------------------------------------------
const lines = [];
lines.push('# Cross-branch reconciliation matrix');
lines.push('');
lines.push(`Generated ${artifact.generatedAt} from ${artifact.source} metadata. **${artifact.policy.mergesPerformed} merges performed.**`);
lines.push('');
lines.push('## Where the open work is');
lines.push('');
lines.push('| Domain | Open PRs touching it | Changed files |');
lines.push('|---|---|---|');
Object.entries(domainTotals).sort((a, b) => b[1].files - a[1].files).forEach(([domain, totals]) => {
  lines.push(`| ${domain} | ${totals.prs} | ${totals.files} |`);
});
lines.push('');
lines.push('## Risk classification');
lines.push('');
lines.push('| Class | Meaning | PRs |');
lines.push('|---|---|---|');
lines.push(`| collides-with-runtime | touches index.html, the installed bundle, a shared runtime module or tokens | ${artifact.summary.risk['collides-with-runtime'] ?? 0} |`);
lines.push(`| large-surface | more than 40 changed files | ${artifact.summary.risk['large-surface'] ?? 0} |`);
lines.push(`| review | normal review before integration | ${artifact.summary.risk.review ?? 0} |`);
lines.push(`| additive | docs/tests only | ${artifact.summary.risk.additive ?? 0} |`);
lines.push('');
if (collisions.length) {
  lines.push('## PRs that share files (integrate one, rebase the other)');
  lines.push('');
  lines.push('| Pair | Shared files | Examples |');
  lines.push('|---|---|---|');
  collisions.slice(0, 15).forEach((pair) => {
    lines.push(`| #${pair.a} + #${pair.b} | ${pair.files} | ${pair.sample.map((f) => `\`${f}\``).join(', ')} |`);
  });
  lines.push('');
}
const colliding = prs.filter((pr) => pr.risk === 'collides-with-runtime');
if (colliding.length) {
  lines.push('## PRs that touch runtime-owned files (manual integration required)');
  lines.push('');
  colliding.forEach((pr) => {
    lines.push(`### #${pr.number} — ${pr.title}`);
    lines.push('');
    lines.push(`Head \`${pr.head}\`, ${pr.size.files} files, updated ${pr.updatedAt ?? 'unknown'}.`);
    pr.collisions.slice(0, 6).forEach((hit) => lines.push(`- \`${hit.path}\` — ${hit.because}`));
    if (pr.collisions.length > 6) lines.push(`- …and ${pr.collisions.length - 6} more`);
    lines.push('');
  });
}
lines.push('## What this matrix does not say');
lines.push('');
lines.push('- It does not read branch contents, so it cannot tell you whether a change is good.');
lines.push('- `mergeable` is not consulted: GitHub reports it stale for long-lived drafts.');
lines.push('- Protected merges (camera, lens, avatar, AURA, identity) still need the authorisation the task requires.');
lines.push('');

const outMd = resolve(ROOT, 'reports/CROSS_BRANCH_MATRIX.md');
writeFileSync(outMd, `${lines.join('\n')}\n`);

console.log(`open PRs: ${prs.length}, shared-file pairs: ${collisions.length}, colliding-with-runtime: ${colliding.length}`);
console.log(`-> ${outJson}`);
console.log(`-> ${outMd}`);
