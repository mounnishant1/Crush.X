# Production checkpoint R2 — migration, Avatar X, verification

Date: 2026-12-19 (UTC) · Branch `arena/7270e3f7-crush-x` · production candidate: PR #102 `f654fba`

This checkpoint separates **what was implemented**, **what was verified**, and **what
requires hardware**. It does not claim browser, GPU, Unity, APK or device evidence.

## Identities

| Thing | Value |
|---|---|
| Integrated tree (PR #102 + 9 migrations + runtime) | 824 files, `index.html` 88,835 B, tree SHA-256 `a8286f4f…c15cf8` |
| Pristine PR #102 `index.html` | 88,628 B, SHA-256 `febc6f86…4ae797843` |
| Runtime bundle | `integration/crushx-runtime.iife.js`, 152,927 B, 12 modules, 62 top-level names |
| Deliverable hashes | `artifacts/SHA256SUMS.txt` |

## Phase status

| Phase | Status | Evidence |
|---|---|---|
| 1. Runtime integration | **done + verified, with upgrades** | `tools/verify-install.mjs`: 8/8 stages (integrity, dry-run writes nothing, install, verify, runtime-before-modules, idempotency, app sources untouched, rollback); the tag carries a content-derived `?v=` so an installed tree upgrades in place instead of being frozen |
| 2. Per-module migration | **9 rules / 8 files migrated, 6 deferred with reasons, 117 scanned** | `reports/PHASE_2_MIGRATION.md`, `artifacts/migration/*.json` |
| 3. Avatar X | **implemented + unit-verified (27 tests); GPU/neural items deferred** | `docs/AVATAR-X.md`, `web/runtime/avatarx.js` |
| 4. Premium UI migration | **partial** — shared overlay/motion/scroll primitives adopted by the migrated modules; per-screen restyle not done | Phase 2 report §3 |
| 5. Creative/media | **not done** — `editor/*.cjs` and `story-editor.js` untouched (see deferrals) | Phase 2 report §3 |
| 6. Unity integration | **inspected, commands documented, nothing run** | `docs/UNITY-BUILD.md` |
| 7. Real browser verification | **jsdom only** — 13 tests run the real production app; no browser binary exists here | `tests/browser/production-app.test.mjs` |
| 8. Security/reliability | **done + attacked** — 15 tests: stale write, version migration, corrupt envelope, one-shot adoption, interrupted adoption, out-of-order teardown, storage unavailable | `tests/web/adopt.test.mjs` |
| 9. Full regression | **JS 125/125 + production app 13/13 + production suite 236/237 + pytest 116/116**; Unity suites not run | below |
| 10. Delivery | this document + hashes + Windows commands; **no APK** | — |

## Verification ledger (exact)

```
npm test                  125/125 (62 runtime + 8 DOM + 15 adoption/security
                                   + 27 Avatar X + 13 creative core)
npm run test:production   13/13   (real production app, all 44 scripts, in jsdom)
production regression     236/237 pass, 0 fail, 1 skipped  (30 suites)
  - pristine PR #102      236/237  -> artifacts/production/regression-pristine.json
  - migrated + installed  236/237  -> artifacts/production/regression-migrated.json
pytest                    116     passed
node tools/check.mjs      ok      (13 modules parse, imports resolve, wiring present)
tools/verify-install      8/8     stages on a fresh PR #102 extraction
tools/migrate-modules     9       rules, 0 failures, idempotent
tools/scan-modules        117     modules classified
```

The production regression pair is the strongest signal in this round: **the same 237
tests pass, identically, before and after the migration and the runtime install.** 14
browser suites in that tree still need a Chromium binary and are reported as not-run.

Not run, and therefore not claimed: any browser engine, Vite/Capacitor/Gradle (they do not
exist in this repo), Unity EditMode/PlayMode, APK assembly, emulator, OnePlus 9 Pro,
GPU/graphics pipeline, frame-timing or thermal measurement.

## Bugs found and fixed this round

1. **Nested scroll-lock corruption** in four production modules — saving
   `body.style.overflow` and restoring it restores the *inner* value, leaving the page
   stuck. Replaced with a token ledger; three tests cover both close orders.
2. **Two independent scroll locks** (coordinator vs adoption API) — caught by the
   production tests, unified into one ledger per document.
3. **Runtime script order** — the installer injected the bundle before `</body>`, i.e.
   *after* 44 app modules that call `CrushXRuntime` at load. Now inserted before the first
   local module, with its own verification stage.
4. **Avatar X export used `Buffer`** — fine in Node, fatal in a browser. Replaced with
   `Uint8Array` + `btoa`, verified inside a jsdom window.
5. **Lip-sync boundary bug** — the sampler picked the last *ended* cue instead of the cue
   containing `t`, so vowels played 0.75 jaw only by accident and gaps snapped.
6. **Finger curl** bent in X (sideways) and lost monotonicity; now bends in +Z with exact
   bone lengths.
7. **Installer self-match** — `firstAppScript` matched the runtime's own tag, so the
   ordering check compared the script to itself and passed vacuously.
8. **Installed trees could not be upgraded** — the installer treated "installed" as
   immutable, so a stale 12-module bundle in a production checkout stayed stale. The
   script tag now embeds a content-derived version; a re-run refreshes assets and retags
   in place (verified: `upgrade runtime deadbeef -> cc62543c`, then `--verify` passes).
9. **Production project snapshots are time-stamped** — the same edit sequence produces
   byte-different projects across a millisecond boundary (`createdAt`/`updatedAt`). A
   test that compared raw fingerprints was flaky until `stripVolatile` existed; the
   export *plan* is genuinely deterministic (it stamps `createdAt: 0` and asserts
   `deterministic: true`), and both facts are now tested rather than assumed.

## Creative core (Phase 5) — what was added, and the honest boundary

`web/runtime/editing.js` adds the two guarantees the production editor lacks: a
determinism harness (`verifyDeterminism`, `fingerprint`, `canonical`, `stripVolatile`)
and a preview/export parity checker (`comparePlans`) that separates *allowed*
approximations (resolution, bitrate, container) from structural lies (fps, kind,
duration). `auditProject` runs schema validation, plan determinism across destinations,
serialisation determinism and history construction against the real modules.

Verified against the real editor: plans are byte-identical across 5 runs for story, reel,
feed and chat; over-long exports are refused; timeline ops are pure (inputs unmutated);
split is deterministic. **Not** done: migrating the editor UI, `story-editor.js` and
`unified-player.js` onto the shared document model — that changes user-visible editing
behaviour and needs a browser.

## What remains, in priority order

1. **Browser + device verification** (needs Chromium and the phone): Playwright smoke over
   the integrated tree; screen-by-screen visual pass; gesture and keyboard behaviour.
2. **Creative core migration** (Phase 5): `story-editor.js` (62 KB), `editor/*.cjs`,
   `unified-player.js` onto a shared non-destructive edit model. This is the largest
   remaining engineering item and the one most likely to change user-visible behaviour.
3. **Premium UI pass** (Phase 4): tokens are installed; screens still use the original
   tailwind classes. Requires visual review to avoid regressions.
4. **Unity**: import the Avatar X glTF, rig it Humanoid, build the development APK with the
   existing guarded script, run EditMode/PlayMode, verify on LE2121.
5. **AURA-X gates stay false** — nothing in this round touched model qualification.

## Continuation commands

```bash
# rebuild the integrated tree from scratch (any machine with the repo)
git fetch origin arena/2ae4757b-crush-x:refs/remotes/origin/pr102
rm -rf /tmp/prod4 && mkdir -p /tmp/prod4
git archive refs/remotes/origin/pr102 | tar -x -C /tmp/prod4
node tools/migrate-modules.mjs --target /tmp/prod4
node tools/install-runtime.mjs --target /tmp/prod4
node tools/verify-install.mjs  --target /tmp/prod4          # must be 8/8
npm run test:production                                     # must be 13/13

# rollback one production tree
node tools/install-runtime.mjs --target /tmp/prod4 --rollback
cp /tmp/prod4/.crushx-migration-backup/<file>.orig /tmp/prod4/<file>   # per-file module revert
```

Windows/Unity: `docs/UNITY-BUILD.md` §2 (nothing there has been executed yet).
