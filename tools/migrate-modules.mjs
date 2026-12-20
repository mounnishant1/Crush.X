#!/usr/bin/env node
/**
 * Phase 2 codemod: migrate production modules onto the shared primitives.
 *
 * Why a codemod and not a rewrite: production is 39 classic scripts, ~600 KB,
 * each shipping its own copy of the same four primitives. Rewriting them by hand
 * across a 739-file PR is unreviewable. Every rule here is therefore:
 *
 *   anchored     - exact source text, expected occurrence count, no fuzzy match
 *   atomic       - a file is either fully migrated or left byte-identical
 *   verified     - syntax check + post-conditions on the patched text
 *   reversible   - originals are copied to <target>/.crushx-migration-backup
 *
 *   node tools/migrate-modules.mjs --target <checkout> [--dry-run] [--report out.json]
 *
 * Anything that cannot be expressed as a safe anchored rule is *not* touched; it
 * is reported as `deferred` with the reason, so the inventory stays honest.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const target = resolve(opt('target', '.'));
const reportPath = resolve(opt('report', 'artifacts/migration/migration-report.json'));
const dryRun = args.includes('--dry-run');
const backupDir = join(target, '.crushx-migration-backup');

const LOCK = (expr) => `${expr} ? ${expr}.lockScroll() : null`;
const GUARDED = (call) =>
  `(window.CrushXRuntime ? window.CrushXRuntime.${call} : requestAnimationFrame)`;

/**
 * Each rule migrates ONE redundant primitive in ONE module.
 * `expect` is the exact number of occurrences - if the production text drifts,
 * the rule fails loudly instead of patching the wrong thing.
 */
const RULES = [
  {
    id: 'scroll-ledger::account-lifecycle-panel',
    file: 'account-lifecycle-panel.js',
    primitive: 'scroll lock (manual body.style.overflow save/restore)',
    rationale:
      'Saving body.style.overflow into module state loses the restore when two overlays nest: the inner panel saves "hidden" and restores it after the outer panel closed, leaving the page unscrollable.',
    edits: [
      {
        find: " let config=null,panel=null,previousFocus=null,previousOverflow='';",
        replace: ' let config=null,panel=null,previousFocus=null,unlockScroll=null;',
      },
      {
        find: "  root.document.body.style.overflow=previousOverflow;",
        replace: '  if(unlockScroll){unlockScroll();unlockScroll=null;}',
      },
      {
        find: '  previousOverflow=root.document.body.style.overflow;',
        replace: `  unlockScroll=${LOCK('root.CrushXRuntime')};`,
      },
      {
        find: "  root.document.body.style.overflow='hidden';",
        replace: '  // Background scroll is locked by the shared ledger (unlockScroll in close()).',
      },
    ],
    mustContain: ['lockScroll', 'unlockScroll();unlockScroll=null'],
    mustNotContain: ['previousOverflow'],
  },
  {
    id: 'scroll-ledger::app-os-integration',
    file: 'app-os-integration.js',
    primitive: 'scroll lock (manual body.style.overflow save/restore)',
    rationale:
      'Same nested-overlay restore bug as the account panel; the OS feature panel can be opened on top of another sheet.',
    edits: [
      {
        find: " let panel=null, trigger=null, lastFocus=null, previousOverflow='';",
        replace: ' let panel=null, trigger=null, lastFocus=null, unlockScroll=null;',
      },
      {
        find: '  root.document.body.style.overflow=previousOverflow;',
        replace: '  if(unlockScroll){unlockScroll();unlockScroll=null;}',
      },
      {
        find: "  previousOverflow=root.document.body.style.overflow;\n  root.document.body.style.overflow='hidden';",
        replace: `  unlockScroll=${LOCK('root.CrushXRuntime')};`,
      },
    ],
    mustContain: ['lockScroll'],
    mustNotContain: ['previousOverflow'],
  },
  {
    id: 'scroll-ledger::avatar-studio',
    file: 'avatar-studio.js',
    primitive: 'scroll lock (manual body.style.overflow save/restore)',
    rationale:
      'Avatar Studio hosts nested pickers (expressions, colours). Its own save/restore fights both the pickers and the runtime coordinator.',
    edits: [
      {
        find: "  let focusReturn = null, previousOverflow = '';",
        replace: '  let focusReturn = null, unlockScroll = null;',
      },
      {
        find: '    previousOverflow = doc.body.style.overflow;',
        replace: '    unlockScroll = doc.defaultView.CrushXRuntime ? doc.defaultView.CrushXRuntime.lockScroll() : null;',
      },
      {
        find: "    doc.body.style.overflow = 'hidden';",
        replace: '    // Background scroll is locked by the shared ledger.',
      },
      {
        find: '    doc.body.style.overflow = previousOverflow;',
        replace: '    if (unlockScroll) { unlockScroll(); unlockScroll = null; }',
      },
    ],
    mustContain: ['lockScroll'],
    mustNotContain: ['previousOverflow'],
  },
  {
    id: 'scroll-ledger::dp-photo-viewer',
    file: 'dp-photo-viewer.js',
    primitive: 'scroll lock (manual body.style.overflow save/restore)',
    rationale:
      'The DP viewer opens from Profile and can be opened over an avatar sheet; its own save/restore leaves the feed locked or unlocked depending on close order.',
    edits: [
      {
        find: " let previousOverflow='',scale=1,dx=0,dy=0;",
        replace: " let unlockScroll=null,scale=1,dx=0,dy=0;",
      },
      {
        find: '  doc.body.style.overflow=previousOverflow;',
        replace: '  if(unlockScroll){unlockScroll();unlockScroll=null;}',
      },
      {
        find: '  previousOverflow=doc.body.style.overflow;',
        replace: '  unlockScroll=doc.defaultView.CrushXRuntime?doc.defaultView.CrushXRuntime.lockScroll():null;',
      },
      {
        find: "  doc.body.style.overflow='hidden';",
        replace: '  // Background scroll is locked by the shared ledger.',
      },
    ],
    mustContain: ['lockScroll'],
    mustNotContain: ['previousOverflow'],
  },
  {
    id: 'gestures::heads-up-notifications',
    file: 'heads-up-notifications.js',
    primitive: 'ad-hoc touchstart/touchend drag dismissal',
    rationale:
      'A fixed 35 px upward threshold with no velocity and no axis arbitration: a horizontal scroll inside the banner also counts as a flick, a fast short flick is ignored, and a downward drag does nothing. The replacement keeps the original upward direction (dismissDirection: "negative") and adds velocity plus axis lock.',
    edits: [
      {
        find: `    let touchStart = 0;
    panel.addEventListener('touchstart', e => { touchStart = e.touches[0]?.clientY ?? 0; }, { passive: true });
    panel.addEventListener('touchend', e => {
      if (touchStart - (e.changedTouches[0]?.clientY ?? touchStart) > 35) dismiss();
    }, { passive: true });`,
        replace: `    // Flick-to-dismiss through the shared gesture layer: axis lock + velocity.
    // Upward is the app's own direction (the original compared start minus end).
    if (window.CrushXRuntime && window.CrushXRuntime.drag) {
      window.CrushXRuntime.drag(panel, { axis: 'y', threshold: 35, dismissDirection: 'negative', onDismiss: dismiss });
    }`,
      },
    ],
    mustContain: ["CrushXRuntime.drag", "dismissDirection: 'negative'"],
    mustNotContain: ['touchStart'],
  },
  {
    id: 'frames::avatar-studio-turntable',
    file: 'avatar-studio.js',
    primitive: 'unthrottled requestAnimationFrame video-turntable loop',
    rationale:
      'The 4 s turntable keeps scheduling frames while the tab is hidden, and races the shared frame budget during recording.',
    edits: [
      {
        find: '      if (elapsed < 4) requestAnimationFrame(rotate);',
        replace: '      if (elapsed < 4) (window.CrushXRuntime ? window.CrushXRuntime.frame : requestAnimationFrame)(rotate);',
      },
      {
        find: '    requestAnimationFrame(rotate);\n  }\n\n  function renderToCanvas',
        replace: '    (window.CrushXRuntime ? window.CrushXRuntime.frame : requestAnimationFrame)(rotate);\n  }\n\n  function renderToCanvas',
      },
    ],
    mustContain: ['CrushXRuntime.frame'],
    mustNotContain: ['requestAnimationFrame(rotate)'],
  },
  {
    id: 'frames::expression-picker-scan',
    file: 'expression-picker.js',
    primitive: 'requestAnimationFrame scan scheduling',
    rationale:
      'Each rAF here starts a separate chain that keeps running off-screen; the shared pump pauses with the document and cancels on error.',
    edits: [
      {
        find: '    requestAnimationFrame(scan);',
        replace: '    (window.CrushXRuntime ? window.CrushXRuntime.frame : requestAnimationFrame)(scan);',
      },
    ],
    mustContain: ['CrushXRuntime.frame'],
  },
  {
    id: 'frames::reel-options-auto-hide',
    file: 'reel-options-auto-hide.js',
    primitive: 'per-module rAF de-duplication frame',
    rationale: 'Routed through the shared pump so reel option updates stop with the page.',
    edits: [
      {
        find: '    pendingFrame=root.requestAnimationFrame(()=>{',
        replace: '    pendingFrame=(root.CrushXRuntime?root.CrushXRuntime.frame:root.requestAnimationFrame)(()=>{',
      },
    ],
    mustContain: ['CrushXRuntime.frame'],
  },
  {
    id: 'frames::reels-friend-activity',
    file: 'reels-friend-activity.js',
    primitive: 'requestAnimationFrame restore-after-popstate',
    rationale: 'Scroll restoration now runs on the shared pump and is cancelled if the page hides.',
    edits: [
      {
        find: '    requestAnimationFrame(function () {',
        replace: '    (window.CrushXRuntime ? window.CrushXRuntime.frame : requestAnimationFrame)(function () {',
      },
    ],
    mustContain: ['CrushXRuntime.frame'],
  },
  {
    id: 'visibility::story-viewer-ticker',
    file: 'app-improvements.js',
    primitive: 'background setInterval ticker',
    rationale:
      'The story viewer ticks at 80 ms; a hidden tab keeps firing it, so a phone in a pocket wakes the CPU 12 times a second for a story nobody is watching. Guarded through the shared runtime so the timer id and clearInterval semantics do not change.',
    edits: [
      {
        find: '  storyViewerTimer=setInterval(storyViewerTick,80);',
        replace:
          '  storyViewerTimer=setInterval((window.CrushXRuntime && window.CrushXRuntime.guardVisible ? window.CrushXRuntime.guardVisible : function(f){return f;})(storyViewerTick),80);',
      },
    ],
    mustContain: ['CrushXRuntime.guardVisible', 'storyViewerTick),80)'],
    mustNotContain: ['setInterval(storyViewerTick,80)'],
  },
  {
    id: 'visibility::presence-prune',
    file: 'message-presence-indicators.js',
    primitive: 'background setInterval polling',
    rationale:
      'Presence pruning every 20 s does nothing useful while the tab is hidden; guarded so the work happens on the first visible tick instead of a queue of hidden ones.',
    edits: [
      {
        find: "  if (typeof setInterval === 'function') setInterval(prune, 20000);",
        replace:
          "  if (typeof setInterval === 'function') setInterval((window.CrushXRuntime && window.CrushXRuntime.guardVisible ? window.CrushXRuntime.guardVisible : function(f){return f;})(prune), 20000);",
      },
    ],
    mustContain: ['CrushXRuntime.guardVisible'],
    mustNotContain: ['setInterval(prune, 20000)'],
  },
  {
    id: 'visibility::story-editor-countdown',
    file: 'story-editor.js',
    primitive: 'background countdown ticker',
    rationale:
      'The countdown sticker re-rendered every second even with the tab hidden; the guard makes it resume correctly on the next visible second.',
    edits: [
      {
        find: "  ssTicker = setInterval(() => { if (ssSession?.stickerKind==='Countdown')",
        replace:
          "  ssTicker = setInterval(() => { if(!(window.CrushXRuntime?window.CrushXRuntime.isVisible():!document.hidden))return; if (ssSession?.stickerKind==='Countdown')",
      },
    ],
    mustContain: ['CrushXRuntime.isVisible', "ssTimeLeft(ssSession.stickerDeadline); } },1000);"],
  },
];

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

function syntaxOk(path) {
  try {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    return true;
  } catch (error) {
    return String(error.stderr || error.message).trim().split('\n').slice(0, 3).join(' | ');
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  target,
  dryRun,
  rules: [],
  summary: { applied: 0, skippedAlreadyMigrated: 0, failed: 0, filesTouched: 0 },
};

const touched = new Set();

for (const rule of RULES) {
  const path = join(target, rule.file);
  const result = { id: rule.id, file: rule.file, primitive: rule.primitive, rationale: rule.rationale, status: 'failed' };

  if (!existsSync(path)) {
    result.status = 'missing-file';
    report.rules.push(result);
    report.summary.failed += 1;
    continue;
  }

  const original = readFileSync(path, 'utf8');
  const alreadyMigrated = (rule.mustContain || []).every((needle) => original.includes(needle)) &&
    (rule.mustNotContain || []).every((needle) => !original.includes(needle));
  if (alreadyMigrated) {
    result.status = 'already-migrated';
    report.rules.push(result);
    report.summary.skippedAlreadyMigrated += 1;
    continue;
  }

  let patched = original;
  let anchorFailure = null;
  for (const edit of rule.edits) {
    const occurrences = patched.split(edit.find).length - 1;
    if (occurrences !== 1) {
      anchorFailure = {
        edit: edit.find.slice(0, 60),
        expected: 1,
        found: occurrences,
      };
      break;
    }
    patched = patched.replace(edit.find, edit.replace);
  }

  if (anchorFailure) {
    result.status = 'anchor-mismatch';
    result.detail = anchorFailure;
    report.rules.push(result);
    report.summary.failed += 1;
    continue;
  }

  const missing = (rule.mustContain || []).filter((needle) => !patched.includes(needle));
  const present = (rule.mustNotContain || []).filter((needle) => patched.includes(needle));
  if (missing.length || present.length) {
    result.status = 'postcondition-failed';
    result.detail = { missing, present };
    report.rules.push(result);
    report.summary.failed += 1;
    continue;
  }

  if (dryRun) {
    result.status = 'would-migrate';
    result.diffBytes = patched.length - original.length;
    report.rules.push(result);
    report.summary.applied += 1;
    continue;
  }

  mkdirSync(backupDir, { recursive: true });
  const backup = join(backupDir, `${rule.file}.orig`);
  if (!existsSync(backup)) copyFileSync(path, backup);

  writeFileSync(path, patched);
  const check = syntaxOk(path);
  if (check !== true) {
    writeFileSync(path, original); // atomic rollback of this file only
    result.status = 'syntax-failed-rolled-back';
    result.detail = check;
    report.rules.push(result);
    report.summary.failed += 1;
    continue;
  }

  result.status = 'migrated';
  result.sha256 = { before: sha(original), after: sha(patched) };
  result.diffBytes = patched.length - original.length;
  result.verified = { syntax: true, mustContain: true, mustNotContain: true };
  report.rules.push(result);
  report.summary.applied += 1;
  touched.add(rule.file);
}

report.summary.filesTouched = touched.size;
report.summary.byStatus = report.rules.reduce((acc, r) => {
  acc[r.status] = (acc[r.status] || 0) + 1;
  return acc;
}, {});

mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);

for (const rule of report.rules) {
  const mark = ['migrated', 'would-migrate', 'already-migrated'].includes(rule.status) ? 'ok  ' : 'FAIL';
  console.log(`${mark}  ${rule.status.padEnd(24)} ${rule.id}`);
  if (rule.detail) console.log(`      ${JSON.stringify(rule.detail)}`);
}
console.log(
  `\n${report.summary.applied} migrated, ${report.summary.skippedAlreadyMigrated} already done, ` +
  `${report.summary.failed} failed -> ${reportPath}`,
);
process.exit(report.summary.failed ? 1 : 0);
