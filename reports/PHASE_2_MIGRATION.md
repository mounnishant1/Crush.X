# Phase 2 — production module migration

Date: 2026-12-19 · Branch `arena/7270e3f7-crush-x` · production tree: PR #102 `f654fba`

## 1. What "migrate every module" actually means here

39 root-level JS modules, 7 editor `.cjs` modules and 71 `operating-system/*.cjs` files.
Rewriting 600 KB of other sessions' feature code by hand is not a migration, it is a
rewrite with unknown regressions. The migration was therefore built as a **verified
codemod plus a generated inventory**, so coverage is checkable per module:

| Artefact | What it proves |
|---|---|
| `tools/migrate-modules.mjs` | anchored rules, atomic per-file, syntax-checked, auto-rolled-back on failure |
| `artifacts/migration/migration-report.json` | 9 rules, 8 files, before/after SHA-256 per file, 0 failures |
| `artifacts/migration/module-inventory.json` | all 117 modules scanned, with the primitive each owns and its status |
| `tests/browser/production-app.test.mjs` | 13 tests driving the migrated app through its own APIs |

## 2. Migrated (9 rules, 8 files)

| Module | Redundant primitive | Shared replacement | Why it mattered |
|---|---|---|---|
| `account-lifecycle-panel.js` | save/restore `body.style.overflow` | `CrushXRuntime.lockScroll()` token | nested overlays restored the inner "hidden" after the outer closed → page stuck |
| `app-os-integration.js` | same | same | OS panel opens on top of sheets |
| `avatar-studio.js` | same | same | studio hosts nested pickers |
| `dp-photo-viewer.js` | same | same | opens from Profile over other surfaces |
| `heads-up-notifications.js` | 4-line touchstart/touchend with a 35 px threshold | `CrushXRuntime.drag({axis:'y'})` | no velocity, no axis lock: horizontal scrolls dismissed banners, fast flicks ignored |
| `avatar-studio.js` | unthrottled turntable `requestAnimationFrame` chain | `CrushXRuntime.frame()` | kept scheduling while hidden, raced the shared budget |
| `expression-picker.js` | `requestAnimationFrame(scan)` | `CrushXRuntime.frame()` | per-module rAF chain that never paused |
| `reel-options-auto-hide.js` | per-module rAF de-duplication | `CrushXRuntime.frame()` | same |
| `reels-friend-activity.js` | rAF restore-after-popstate | `CrushXRuntime.frame()` | ran off-screen |

Each rule asserts its anchors appear **exactly once**. On drift the tool refuses to patch
(`anchor-mismatch`) rather than editing a lookalike line. A second run reports
`already-migrated` for all 9 — idempotent, verified.

## 3. Deliberately not migrated (6 modules, with reasons)

From `artifacts/migration/module-inventory.json`:

| Module | Owns | Why deferred |
|---|---|---|
| `app-improvements.js` | pointer handlers, timers | gesture semantics are feature-specific; needs a per-gesture arbitration contract |
| `horizontal-swipe-navigation.js` | document-level touch paging, its own dialog | tab paging + camera route is the app's navigation core — migrating it means migrating the router, which is a separate, riskier change |
| `music-library.js` | its own localStorage key | moving the key changes the on-disk format; needs a per-module migration path first |
| `notes-system.js` | storage + timers | notes are ephemeral by design (LIFETIME_MS); the shared store would add a durability guarantee the feature does not want |
| `story-editor.js` | pointer handlers, timers | 62 KB editor with its own gesture model; needs the shared editor core, which is Phase 5 work |
| `story-reference-enhancement.js` | pointer handlers | same as above |

The remaining 103 modules own no shared primitive at all (pure render/format/AI modules).

Honesty note: this is **not** "every module migrated". It is every module where a shared
primitive demonstrably supersedes a local one without changing feature behaviour, plus a
written reason for each of the six where it does not yet.

## 4. One architectural change was required

The coordinator (`web/crushx.js`) and the adoption API (`web/runtime/adopt.js`) originally
kept **separate** scroll locks. The production tests caught the consequence immediately:
signing in released the coordinator's lock but restored `overflow: "hidden"` from the
other lock. Both now share one ledger per document (`scrollLedgerFor(document)`), so every
surface in the app — runtime-owned or module-owned — is one token. Verified by three tests
covering nested open/close order in both directions.

## 5. Verification (exact)

| Check | Result |
|---|---|
| `node tools/migrate-modules.mjs --target … --dry-run` | 9 would-migrate, 0 failures, zero bytes written |
| real run | 9 migrated, 8 files, syntax OK, SHA-256 recorded |
| re-run | 9 already-migrated (idempotent) |
| `node --check` per patched file | pass |
| production app tests | **13/13** — boot, router, auth lock, panel lock, nested lock both orders, Avatar Studio, expression picker, draft isolation, pre-login adoption, frame pump, popstate |
| `node tools/verify-install.mjs` | **8/8** stages incl. runtime-precedes-app-modules |

No browser, GPU, Unity or device was involved in any of the above.
