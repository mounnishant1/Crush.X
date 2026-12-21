# Final Build Report

Generated 2026-12-19 · Branch `arena/2ae4757b-crush-x` · PR #102 (draft)

## Build gates status

| Gate | Result | Notes |
|---|---|---|
| Source integrity (SHA preservation manifest) | PASS | `docs/PRESERVATION-SHA256-ae1f9ae.txt` from Phase 1; no destructive git operations performed |
| Frontend Node suites (54) | PASS | local, this session |
| Source-unit (whole-app-mock, node step) | PASS | 687 ms, exit 0 |
| Python source tests | PASS | OK, 12 environment skips reported as skips |
| `test_unity_source` pins | PASS | 26 tests, 1 skip |
| Highlights R2 (7 suites) | PASS | 97/97 local |
| API/backend social (content-api, postgres) | PASS | CI |
| Mounted browser suites (frontend, preview-mock, browser, mobile-chromium) | PASS | CI only (no local browsers) |
| OS contracts / node-tests / source×2 / source-integration | PASS | CI |
| Crush.X lens source policy QA | PASS | preflight passes; release gate **fails closed by design** |
| Unity compilation + runtime fixtures | BLOCKED | no Unity license in sandbox/CI (external) |
| Production Vite build | N/A | repository contains no Vite/package.json build |
| Capacitor Android sync / native asset verification / Android JVM tests / APK assembly | BLOCKED | no JDK/Android SDK (external) |
| Physical device verification | BLOCKED | no authorized device (external) |

**CI on PR head `8859185`: 13/13 checks PASS.**

## Artifacts

- **Final APK: withheld.** Mission policy allows an APK only when mandatory gates pass;
  Unity/JVM/Android gates are externally blocked, so no APK is produced or claimed.
- Reconciliation deliverables: `docs/SOURCE-RECONCILIATION.json`,
  `docs/ALL-SYSTEM-MATRIX.csv`, `docs/IMPLEMENTATION-REPORT.md`,
  `docs/REMAINING-BLOCKERS.md`, `docs/FULL-REGRESSION-RESULTS.json`,
  `docs/PERFORMANCE-REPORT.json`, this report, `SHA256SUMS.txt` (repo root).

## Integrity

- Single working branch for this session: `arena/2ae4757b-crush-x` (only branch pushed).
- No unrelated user changes overwritten; no git history rewrites; no stashes/branch
  deletions performed.
- Unity pinned at 6000.0.30f1 (verified in prior session; unchanged).

## Verdict

**ONE unified production master branch with all locally resolvable integration work
addressed and every runnable gate green.** Remaining items are explicitly external
(devices, Unity entitlements, JDK/SDK, live IdP credentials, approved model training
data) or recorded as pending feature scope in `REMAINING-BLOCKERS.md`.
