# Production checkpoint R4 — branch reconciliation, visibility adoption, refreshed ledger

Date: 2026-12-20 (UTC) · Branch `arena/7270e3f7-crush-x` · base PR #102 tree + shared runtime
Continues `dbcdda0`, `e661fd5`, `88c74f7`, `b261221`, `f318a16`, `01b8803`, `930ae32`.

This round did two things and refused a third:

1. **Reconciled the named branches with measurements** instead of merging them
   (`reports/INTEGRATION_CANDIDATE.md`).
2. **Adopted one more shared primitive** — visibility-aware timers — and proved it
   in Chromium (`reports/RUNTIME_ADOPTION.md`).
3. **Refused** to move four feature-specific `localStorage` keys onto `AdoptStorage`
   because doing it correctly needs per-module data conversion and the current
   envelope format cannot read legacy bare values. Recorded as deliberate remaining
   work, not as done.

## Ledger at this checkpoint

| Gate | Result | Artifact |
|---|---|---|
| Unit + DOM (`npm test`) | **176/176** (10 files) | — |
| Browser (`npm run test:browser`) | **42/42** — real-browser 20, graphics-media 20, visual 2 | `tests/browser/*` |
| Production browser suites (their own, real Chromium 158) | **14/14** | `artifacts/browser/browser-suites.json` |
| Production app DOM (jsdom) | **13/13** | `npm run test:production` |
| Production regression (their 237 tests, 30 suites) | **236 pass / 0 fail / 1 skip** | `artifacts/production/regression-export-runner.json` |
| Python (AURA-X) | **116 pass** | `.venv/bin/python -m pytest` |
| Installer lifecycle | **9/9 stages** | `artifacts/production/install-evidence.json` |
| Migration rules | **12** rules, 12 migrated, 0 failed, rollback-on-gate | `artifacts/migration/migration-report.json` |

Bundle: 16 modules, 87 top-level names, **259,574 B**, `--verify` ok, 44 app modules
after the runtime script tag.

## Branch reconciliation (0 merges)

| Named branch | Reality |
|---|---|
| `arena/2ae4757b` (PR #102) | Our integration base. |
| `arena/1c02b365` (Camera/Lens) | 300 commits ahead of `main`; **603 files, but only one web file**. Rest is Unity lens engine + `operating-system/` backend. |
| `arena/c3f3d5fa` (Avatar) | **Does not exist on the remote** — the Avatar ecosystem is inside PR #102. |
| `arena/6aa2b27f` (AURA R169) | 0 commits ahead of `main` — already merged (#100). No unmerged R169 work. |

Two candidates were built and run rather than merged:

- **A** (all 45 files of PR #99): 13/14 suites. Failure traced to PR #99 shipping an
  older `horizontal-swipe-navigation.js` **and its own stale**
  `horizontal-nav-browser.cjs` asserting `[data-advanced-comments]`, an attribute
  PR #102 replaced with `[data-rq-comments]`.
- **B** (42 orthogonal files, no web module, PR #102's own tests): **14/14 suites,
  20/20 real-browser + visual**.

No lens catalogue entry changed, no qualification gate moved.

## Export is now wired end to end (P3, partial)

`web/runtime/export-runner.js` connects Editor X's `planExport()` to the verified
encoder and decoder. A real browser test plans a `chat` export through the app's
own `CrushXEditor` session, encodes 12 frames of a 720×1280 canvas, decodes the
file back and checks dimensions, frame count, MP4 container and no substitution.
Nine unit tests pin the honesty branches (refuse instead of downgrade, HDR
blocked, `substituted` reported, `audio.measured` never faked). Details:
`docs/EXPORT-PIPELINE.md`.

What is *still* missing is the user-visible surface: `editor/*.cjs` has no screen,
so Editor X's 20 entry points remain unbuilt UI. Export from an app button is not
done, and is not claimed.

## Still not done — do not claim otherwise

- P4 HDR / Display-P3 — remains **explicitly blocked**; no end-to-end verification.
- P5 lens-by-lens upgrades on top of candidate B's Unity/OS subset.
- P6 52-blendshape rigged glTF avatar productionisation.
- P7 Windows GPU training package (no Windows machine here).
- P11 native verification: **no Unity, no Gradle, no ADB, no OnePlus 9 Pro** in this
  environment. Nothing about an APK, device thermal behaviour, or 90/120 Hz is claimed.
- WebGPU execution, hardware MediaCodec encode, AAC export: unverified.

Gates: `production_qualified=false`, `execution_authorized=false`,
`auto_promote=false`. 0 protected merges performed; 82 open PRs untouched.
