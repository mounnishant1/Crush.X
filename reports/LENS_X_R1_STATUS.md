# Lens X R1 — cycle status

Branch `arena/7270e3f7-crush-x`. This document records what changed, what is
**proven**, and what is only **written**, because this environment has no Unity
editor, no C# compiler, no GPU and no phone. No device, APK or Unity-run result is
claimed anywhere below.

---

## 1. Diff audit — what the +106 505 lines actually are

`git diff --stat e5c8953..HEAD` (base = `main`) reports **351 files, +107 376 /
−39**. Almost none of it is this cycle's Lens X work:

| Area | Branch vs base | This session's commits | What it is |
|---|---:|---:|---|
| `artifacts/` | 38 961 | 332 | AURA-X eval/router/GPU evidence, reconciliation matrices, browser + production run records |
| `datasets/` | 18 025 | 0 | v1/v2/v3 JSONL corpora + manifests (previous cycles, immutable by policy) |
| `aurax/` | 13 801 | 0 | Python packages: registry, data, gpu, eval, router |
| `web/` | 8 072 | 1 061 | Runtime modules (15 pre-existing), app shell, lens module + manifest |
| `tests/` | 7 807 | 1 129 | node/browser suites; 5 new files are mine |
| `integration/` | 7 625 | 589 | IIFE bundle (generated, committed as a deliverable) + build script |
| `reports/` | 3 998 | 346 | Prior reports + the two lens reports |
| `tools/` | 3 784 | 736 | Prior tooling + lens audit, C# sanity, lens bench |
| `registry/` | 2 330 | 0 | AURA-X capability registry |
| `UnityProjects/` | 1 587 | 1 587 | **All of it mine** (Lens X runtime + EditMode tests) |
| `docs/` | 872 | 0 | Prior docs |
| root | 514 | 19 | `package.json`, `.gitignore` |

**This session = 40 files, +5 799 / −63 (5.4 % of the diff).** The remaining
101 577 lines / 311 files are pre-existing branch content from earlier cycles.

### Trimmed in this pass

| Item | Action | Why |
|---|---|---|
| `artifacts/production/regression--tmp-prod4.json` | removed from git + deleted, dropped from `SHA256SUMS.txt` | My own artifact; its *name* encodes a local path (`/tmp/prod4`) and every suite run rewrites it. The result is recorded in this report instead |
| `.gitignore` | added `artifacts/production/regression-*tmp*.json`, `artifacts/browser/browser-suites-*tmp*.json`, `artifacts/lens/perf-local.json`, `.ruff_cache/`, `.mypy_cache/`, `*.log`, `*.orig`, `*.rej` | Machine-local run outputs and tool caches must not be committable |

### Deliberately **not** trimmed

- **`datasets/v1` is byte-identical to `datasets/v2`** for `rows/train/validation/test`
  (≈1.29 MB of duplicated bytes; full duplicate scan: 1.37 MB). Removing v1 would
  delete historical dataset evidence, which the standing directive forbids
  ("preserve the base model, adapters, datasets, evaluation reports, historical
  checkpoints"). Reported, not deleted — say the word and it can go.
- `artifacts/gpu/cpu-validation-1/*` contains identical adapter/checkpoint copies
  (same reason: checkpoint evidence).
- `artifacts/browser/browser-suites-candidate{,2}.json` look redundant but are
  cited by `reports/INTEGRATION_CANDIDATE.md` and `reports/reconciliation.json`.
- `integration/crushx-runtime.iife.js` is generated but is the shipped bundle.

No `.gitignore`d caches were ever committed: `.venv/`, `__pycache__/`,
`.pytest_cache/` show only as ignored.

---

## 2. `MaxLayers` is now enforced on both surfaces

Before this pass the tier cap was *decided and reported*, never applied. "Layer"
now has the same meaning on both sides: one base effect plus optional detail
parts, capped by the same tier number.

### Unity (`LensEffects.cs`, `LensEngineBootstrap.cs`, `LensQualityGovernor.cs`)

- `LensEffect.Optional(part)` registers a detail part (whiskers, crystals, beads,
  antennae, cheek bars, scales, muzzle halves);
- `LensEffect.SetLayerBudget(n)` clamps to ≥0 and applies immediately:
  `enabled optional = clamp(n − 1, 0, count)` — the base effect always renders,
  and parts are switched off **from the end**, so the silhouette a lens author
  listed first survives a downgrade;
- `LensEngineBootstrap` sets the budget **before** `Build()` (so registration
  already knows the cap), re-applies it on every lens switch, and re-applies it in
  `Update` when the governor's tier moves — a thermal downgrade thins the lens the
  user is already wearing;
- runtime detail counts: cat-ears 6, puppy 0, cyber-visor 2, fox 2, holo-crown 8,
  butterfly 0, robo-helmet 2, celestial-halo 7, neon-mask 2, dragon 2.

### Web (`web/runtime/lens.js`)

- `layerBudget()` — tier cap, `0` before the first `enter` (an un-entered session
  renders nothing rather than "everything");
- `enabledEffects()` / `disabledEffects()` — manifest order, `reason:
  'layer_budget:<n>'` per suppressed effect;
- `applyLayerBudget()` — idempotent, emits `layers` events only on change;
- `enter()` reports `layers`, `suppressedLayers`, `layerBudget`; `applyFace()`
  drives **only** the enabled chain and reports what it suppressed;
- `diagnostics()` carries `layerBudget / layers / suppressedLayers`.

### Contract between the two

`tests/web/lens-quality-parity.test.mjs` now also parses the Unity sources and
asserts the manifest's `details.registrations` equals the `Optional()` sites in
`LensEffects.cs`, so the numbers cannot drift. The audit records those sites
statically and states in `reports/LENS_INVENTORY.md` that loops register several
parts per site — the runtime counts are pinned by `LensLayerBudgetTests`.

### Tests

- `LensLayerBudgetTests` (9): no budget → everything on; **exactly at the limit →
  nothing dropped**; one over → last detail only; below the limit → base effect
  plus first N; budget 0 → base only; raising re-enables in build order; negative
  clamped; real-catalog runtime counts; minimal tier never blanks a lens.
- `tests/web/lens.test.mjs` (+8): at-budget, over-budget truncation from the end,
  rig drives only enabled effects, tier-dependent caps (cool > hot), idempotency,
  single-effect lens never blank, catalog entry not mutated, zero budget before
  entry.

---

## 3. The "1 failing" production test is a skip, and it is not ours

`npm run test:production-suite` → `/tmp/prod4: 236/237 passed, 0 failed, 1 skipped
(30 suites)`, `"failures": []`, `ok: true`. The suite's own summary says nothing
failed; the odd number is one **skip**.

Evidence, run directly:

```
$ node --test tests/aura-video-asset-pipeline.test.cjs
ok 8 - FFmpeg extracts four real frames from a generated local 2-second video # SKIP ffmpeg not installed
# tests 8  # pass 7  # fail 0  # skipped 1
```

- It is `tests/aura-video-asset-pipeline.test.cjs` ("FFmpeg extracts four real
  frames…"), guarded by `catch (error) { if (error.code === 'ENOENT') t.skip('ffmpeg not installed') }`.
- `which ffmpeg` → **not installed** in this sandbox, which is why it skips.
- The file **does not exist in this repository**: `git cat-file -e e5c8953:tests/aura-video-asset-pipeline.test.cjs`
  → not in base, and the path is absent from the working tree. It lives only in
  the `/tmp/prod4` integration tree.
- This branch's commits touch nothing that file imports; Lens X has no video
  pipeline.

**Extra finding:** the guard is incomplete. With a real ffmpeg on `PATH`
(`ffmpeg 9.0.2`, installed into `/tmp` only) but no `ffprobe`, the test does not
skip — it **fails** with `spawn ffprobe ENOENT`. So on a machine with ffmpeg and
without ffprobe the suite would report a real failure. That defect is in the
prod4 tree, cannot be fixed from this repository, and is unrelated to Lens X.

**Verdict:** pre-existing, environmental, not introduced by this branch. Nothing
to fix here.

---

## 4. Static compile-safety pass (no compiler available)

`npm run check:csharp` covers **29 files** and now checks, beyond brace/paren/
bracket and `#if` balance and unterminated literals: **missing `using`
directives** for the types this repository actually uses (`List`/`Dictionary` →
`System.Collections.Generic`, `IEnumerator` → `System.Collections`, `Path`/`File`
→ `System.IO`, `DateTime`/`Exception` → `System`, Unity types → `UnityEngine`,
`ARFace*` → `UnityEngine.XR.ARFoundation`, `TrackingState` →
`UnityEngine.XR.ARSubsystems`, `Assert`/`Test` → `NUnit.Framework`). Ambiguous
names (`IEnumerable`, `Queue`, `Stack`, `Object`, `String`) are deliberately
excluded — a checker that guesses gets ignored. Fully qualified uses pass;
declaring a type of the same name does not trigger.

Review of every new/modified file:

| File | Uses | Lifecycle / correctness notes |
|---|---|---|
| `LensQualityGovernor.cs` | `System`, `System.Collections.Generic`, `UnityEngine` | pure policy + governor; no coroutines; `(LensQualityTier)(-1)` sentinel never compared to a valid tier before assignment |
| `LensEffectPool.cs` | `System`, `System.Collections.Generic`, `UnityEngine` | **factory exceptions now caught** (`Failures` counter, partial object not cached, pool stays usable — tested); Unity fake-null handled by `next == null`; `Clear()` idempotent |
| `LensEngineBootstrap.cs` | `System`, `System.Collections`, `System.Collections.Generic`, `System.IO`, `UnityEngine` | **capture lifecycle fixed**: `OnDisable` stops a running capture and clears `Capturing`; `CapturePhoto` refuses when `!isActiveAndEnabled`; `OnDestroy` clears the flag and the pool. `IEnumerator` needs `System.Collections` — present (and the checker now catches it if it ever goes missing) |
| `LensEffects.cs` | `System.Collections.Generic`, `UnityEngine` | `Optional()` returns the part so call sites stay single-expression; `ApplyLayerBudget` tolerates destroyed parts (`part == null`) |
| `FaceMeshExpressionEstimator.cs` | `System.Collections.Generic`, `UnityEngine` | takes `IList<Vector3>` (no per-frame `ToArray`); refuses short/degenerate meshes |
| `FaceSmoothing.cs` (new) | `UnityEngine` | pure function, NaN-safe, dt-clamped |
| `FaceTrackingManager.cs` | `UnityEngine` | expressions now go through `FaceSmoothing.Step` using the existing `dt` |
| `ARFoundationFaceProvider.cs` | `UnityEngine`, ARFoundation, ARSubsystems | estimator only runs behind `MeshExpressions`, inside the tracking loop |
| `NativeLensUI.cs` | `UnityEngine` | intensity strip; drag no longer leaks into the carousel gesture |
| `UnityLensReceiver.cs` | `UnityEngine` | `SetIntensity`/`SetThermal`/`SetBattery` ignore unparseable payloads |
| `CaptureManager.cs` | `System`, `System.IO`, `UnityEngine` | path only; capture moved to the bootstrap coroutine |
| 62 EditMode tests (8 files) | `NUnit.Framework`, `UnityEngine`, `System.Collections.Generic` | `[SetUp]`/`[TearDown]` destroy created objects with `DestroyImmediate`; tests never rely on `Update` timing |

### `MeshExpressions = false` preserves existing behaviour

- Provider: `MouthOpen = MeshExpressions ? mouthOpen : 0` and `Blink = 0` — the
  same values the old hardcoded code returned; the estimator is never called
  (guarded by `MeshExpressions &&`), so no cost and no new failure path.
- `ProviderName` with the flag off is unchanged (`"AR Foundation face pose"`).
- Expressions pass through `FaceSmoothing.Step(0, 0, dt, halfLife) === 0`
  exactly — pinned by `FaceSmoothingTests.ZeroTargetFromZero_StaysExactlyZero`.
- Lens animations at zero expressions are unchanged (`perk = 0`, tongue height
  `0.025`, dragon `Mathf.Max(.1f, 0) = .1`).

**One intentional, non-flag behaviour change to review:** robo-helmet's optics
now close deeper with intensity (`closed = .065 − (.02 + Intensity·.035)`), so at
the default 0.5 the slit is 0.0275 instead of the old fixed 0.01. At intensity 0
it is 0.045 — the first version made it exactly 0.065 and the new test caught that
the lens stopped reacting. It is a visual change, verified by reasoning only.

---

## 5. Verification (run in this order, artifacts before checksums)

| Step | Result |
|---|---|
| `npm run audit:lens` | 10 lenses, 10 qualified, 0 weak, 0 broken; `changed: []` on re-run |
| `npm run bench:lens` | `artifacts/lens/perf.json` refreshed |
| `npm test` | **248/248** (was 176 at cycle start) |
| `npm run check:csharp` | **29 files, 0 problems** |
| `npm run test:production-suite` | `/tmp/prod4: 236/237 passed, 0 failed, 1 skipped` (see §3) |
| `npm run test:browser:production` | **14/14** suites (Chromium 158.0.8127.0) |
| `artifacts/SHA256SUMS.txt` | regenerated **last**, 74 files; `tests/checksums.test.mjs` re-verifies every hash |

Measured (Node only, `artifacts/lens/perf.json`; **not** device frame timing):

| Measurement | Result |
|---|---|
| Catalog build, 10 real lenses | 0.036 ms |
| Catalog build, 500 lenses | 1.57 ms |
| `active()` read, 500 lenses | 0.0013 ms |
| 10 lenses: 10 loads + 10 replays | 0.67 ms, 10 fetches, 10 hits |
| 500 enter/switch/face/dispose cycles | 0.0055 ms per switch |

---

## 6. What is verified vs. what is still unrun

**Verified here (executed, reproducible):** every Node test above, the C#
structural/using checks, the lens audit and its drift guards, the cross-language
quality parity, checksum integrity, the production and browser suites against
`/tmp/prod4`.

**Written but never executed:** all 62 EditMode tests, every `.cs` change in this
cycle (C# cannot be compiled here), the Unity scene/build, the APK, and every
device behaviour — including `MeshExpressions` (off by default), the layer budget
on real geometry, the capture-without-overlay path, sway/hysteresis timing, and
the OnePlus 9 Pro results.

**Open items not addressed by this pass:** GPU segmentation/matting/occlusion,
beautification, physics accessories, Lens Creator Studio / Graph Studio / Auto
Lens Maker / Marketplace, Unity-side video recording and preview↔export parity
(web planning side only), and `Assets/CrushXNativeAR.unity` is absent from this
tree (build scene list contains only `Assets/CrushXStartup.unity`).

---

## 7. Windows: apply, compile, run, device test

```powershell
# 1. Bring the branch into the Unity working copy
git -C C:\CrushX-Migration\UNIFIED-PRODUCTION-MASTER fetch origin arena/7270e3f7-crush-x
git -C C:\CrushX-Migration\UNIFIED-PRODUCTION-MASTER checkout arena/7270e3f7-crush-x
git -C C:\CrushX-Migration\UNIFIED-PRODUCTION-MASTER status --short   # expect clean

# 2. Compile check (this is the first real C# verification in the cycle)
#    Unity 6000.0.30f1 -> open the project, let it import, then:
#    Window > General > Test Runner > EditMode > Run All
#    Expect 62 tests green. Any red is a real compile/logic failure - report it,
#    do not "fix" it by loosening the test.

# 3. Android build (only if step 2 is fully green)
#    File > Build Settings > Android > Build (Development build for step 4)
#    Record the APK SHA-256 only after a successful build:
#    Get-FileHash .\CrushXLensEngine.apk -Algorithm SHA256

# 4. OnePlus 9 Pro: what to look at, in order
#   a. Carousel: swipe through all 10 lenses twice. The second pass must not
#      rebuild (no hitch, no restart of the animation phase).
#   b. Expressions: set MeshExpressions = true on ARFoundationFaceProvider,
#      rebuild, then check puppy (tongue), dragon (flame) and cat-ears (perk)
#      against an open vs closed mouth - including while walking closer, where
#      the estimate must not change.
#   c. Layer budget: set thermal to "critical" via UnityLensReceiver.SetThermal
#      (`adb shell am broadcast` from your host, or the debug HUD). Confirm the
#      detail parts drop on the lens already worn, base geometry stays, and
#      raising the tier brings them back in the original order.
#   d. Intensity: vertical drag in the right 18% of the screen must change the
#      expression amplitude and must not scroll the carousel.
#   e. Capture: press Photo - the saved PNG must not contain the debug overlay,
#      and the overlay must return afterwards. Repeat with the app backgrounded
#      mid-capture (the overlay must still come back).
#   f. Thermal: run 10 minutes, watch the tier drop via diagnostics; confirm the
#      frame rate follows `targetFrameRate` rather than thrashing.
```

Until steps 2–4 have been run on the Windows machine and the device, the Unity
half of this work is **source and tests, not evidence**.
