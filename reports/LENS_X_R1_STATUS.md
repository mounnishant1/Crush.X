# Lens X R1 — cycle status

Scope of this document: the Lens X work landed on branch
`arena/7270e3f7-crush-x`. It records what changed, what is *proven* and what is
only written, because this environment has **no Unity editor, no C# compiler, no
GPU and no phone**. Nothing below claims a device result.

## 1. What was in the repository before this cycle

| Area | State found |
|---|---|
| Unity lenses | 10 procedural lenses, `LensCatalog.cs` with a hardcoded manifest list + `ResolveType` switch, `LensEffects.cs` / `LensGeometry.cs` |
| Unity tracking | `ARFoundationFaceProvider` (pose only, `MouthOpen`/`Blink` hardcoded 0), `MockTrackingProvider` (editor), `FaceTrackingManager` (pose smoothing only) |
| Unity capture | `CaptureManager.SavePhoto` → `ScreenCapture.CaptureScreenshot` |
| Unity EditMode tests | 4 tests: catalog size/uniqueness, geometry exists, favourites ranking, unknown id rejected |
| Web runtime | 16 modules; no lens module at all — discovery had no data source |
| Web manifest | none |

## 2. What this cycle changed

### 2.1 Audit tool — `tools/lens-audit.mjs` (new)

Reads the Unity sources as text and reports, per lens: missing `ResolveType`
case, `ResolveType` → class that does not exist, catalog-id/`LensId` mismatch,
no `Build()`, no geometry, declared-expressions-but-ignores-face,
reads-face-but-not-declared, no `Animate()`, duplicate output, build scene
missing from the tree. Writes three artifacts and exits non-zero when any lens is
`broken`.

The tool is a function (`auditUnitySources`) so its rules are testable, and those
tests feed it synthetic catalogs that contain each mistake in turn.

### 2.2 Real defect found and fixed

`cat-ears` declared `UsesExpressions = true` while its `Animate()` never read the
face — the flag and the animation live in different files, so nothing caught it.
Fixed by driving the ear perk from face input, and guarded by a new EditMode test
that compares the rendered pose with and without expression input at the *same*
elapsed time, in both directions (declared → must react; not declared → must not).

After the fix: **10 qualified, 0 weak, 0 broken** (see
`reports/LENS_INVENTORY.md`, machine-readable in `artifacts/lens/inventory.json`).

### 2.3 Expression tracking on device — the largest functional hole

`ARFoundationFaceProvider` hardcoded expressions to 0, so on device every
expression-driven lens (puppy tongue, robo-helmet optics, dragon flame, cat-ears
perk) was **motionless**. AR Foundation's public API does not expose ARKit
blendshapes, so:

- new `FaceMeshExpressionEstimator`: mouth opening from the inner-lip landmarks,
  normalised by inter-ocular distance (so walking closer does not open the
  mouth), dead-zoned, clamped, refuses degenerate or short meshes;
- **blink is deliberately not estimated** — eyelid landmarks would be a guess and
  a guessed blink is a fake effect. Lenses keep their time-based fallback;
- `FaceTrackingManager` now smooths mouth/blink with its own half-life (pose
  smoothing previously left them raw);
- the estimator is **off by default** (`MeshExpressions = false`) because it has
  not been verified on hardware. Turning it on needs a device run, not a review.

### 2.4 Capture bug: saved photos contained the debug overlay

`ScreenCapture` reads the rendered game view, and `OnGUI` is part of it, so every
saved photo included the "CrushX Lens Engine v0.2" box and buttons. Capture now
runs as a coroutine that suppresses the overlay across the captured frames
(`Capturing` flag), and `CaptureManager` only decides the output path.

### 2.5 Web lens runtime — `web/runtime/lens.js` (new, 17th bundle module)

- `LensCatalog`: validate → status → capability → asset availability → duplicate
  resolution (score, then id, decided once per output signature so input order
  cannot change the winner);
- `LensLoader`: coalesced concurrent loads, real cancellation (`cancel()` aborts
  the controllers it owns, and an aborted request never caches a partial bundle),
  byte-budget LRU with `onEvict`, optional shader precompile, `stats()`;
- `LensSession`: intensity clamping, expression gating
  (`usesExpressions:false` ignores the face completely), quality from the single
  policy in `env.chooseQuality` (measured signals only), preview/export parity
  through `editing.comparePlans`, idempotent `dispose`;
- `catalogFromManifest()`: discovery is built from the audited manifest, so a
  lens the audit marks broken cannot be surfaced by a stale JS list;
- exposed to the shell as `CrushX.lens` (create / current / diagnostics / dispose).

### 2.6 Adaptive quality — one policy, two surfaces

The Unity half had no quality adaptation at all: `targetFrameRate` was never set
and the manifest's `QualityTier` was a display string. New:

- `LensQualityPolicy.Decide(signals, allowUltra)` — pure thresholds over *measured*
  signals only (thermal word from the Android host, battery, memory ratio,
  measured frame-drop ratio). Reasons are returned so a UI can say why the lens
  dropped.
- `LensQualityGovernor` — applies `Application.targetFrameRate` from the tier,
  downgrades immediately, and requires the same higher tier for a sustained
  healthy window before upgrading (so one fast second cannot buy a permanent tier).
- `UnityLensReceiver` gained `SetThermal` / `SetBattery`, because Unity has no
  thermal API: the values can only come from the host. Payloads arrive over
  `UnitySendMessage`, so the words are whitelisted and a battery payload that does
  not parse is ignored rather than defaulted.
- Tier budget table (fps, layers) is asserted equal to `budgetFor()` in
  `web/runtime/env.js` by `tests/web/lens-quality-parity.test.mjs`; the enum and
  thermal vocabulary are asserted too. Two surfaces, one contract.

Not enforced: `MaxLayers`. No lens classifies its parts as optional, so there is
nothing honest to switch off yet; the value is reported and the gap is listed in
§4 instead of being faked.

### 2.7 Switching cost — lenses are pooled, not rebuilt

`SelectLens` used to `Destroy` the old effect and construct the new one, so every
carousel step allocated primitives, meshes and materials, and the outgoing lens
kept rendering until the end of the frame. New `LensEffectPool`:

- builds a lens once and keeps it deactivated; showing a pooled lens is
  `SetActive`, so stepping back and forth costs no construction;
- keeps the last 4 lenses and releases the least recently used beyond that, so
  memory stays bounded instead of growing with the catalog;
- deactivates the previous lens before activating the next, so two lenses never
  render in the same frame;
- `Clear()` on bootstrap teardown releases pooled geometry (idempotent).

The pool takes an injected factory and destroy hook, so it is tested without AR:
reuse, deactivation of the outgoing lens, LRU eviction, idempotent clear, and a
pass over the real catalog proving every lens builds exactly once.

### 2.8 Intensity — a real control, not a number in a manifest

Intensity existed only as a manifest field in the web runtime; on Unity there was
no such concept, so "intensity" could not change anything the user saw.

- `LensEffect.Intensity` (0..1) clamps out-of-range values and treats NaN as the
  default, because the value arrives from a slider, an edge swipe and a native
  bridge — any of which could otherwise freeze a lens;
- `ExpressionGain` scales expression-driven motion and never reaches zero, so
  intensity 0 dims a lens instead of disconnecting it from the face;
- the four expression lenses scale their expression amplitude; robo-helmet's
  optics close deeper with intensity but always react; lenses that do not use
  expressions are deliberately unaffected (a global scale would make intensity a
  volume knob for the whole catalog);
- `LensEngineBootstrap.SetIntensity/AdjustIntensity` applies to the active lens
  and to anything built later (pooled lenses carry their own copy, so it is
  re-applied on switch);
- `NativeLensUI` gained an intensity strip: a vertical drag starting in the right
  18% of the screen adjusts intensity and is not mistaken for a carousel swipe;
- `UnityLensReceiver.SetIntensity("0.7")` for the host, ignoring unparseable
  payloads.

### 2.9 Guards added

| Guard | What it prevents |
|---|---|
| `tests/lens-audit.test.mjs` (10) | audit rules rotting; a source edit without regenerating the inventory |
| `tests/web/lens.test.mjs` (32) | catalog/loader/session regressions; web manifest drifting from the Unity catalog and from the effect code |
| `tests/csharp-sanity.test.mjs` (9) + `npm run check:csharp` | structurally malformed C# (unbalanced braces, unterminated strings, unpaired `#if`) reaching the Windows build |
| `tests/web/lens-quality-parity.test.mjs` (4) | the C# tier table, enum and thermal words drifting from `env.js` |
| `tests/checksums.test.mjs` (4) | a stale `artifacts/SHA256SUMS.txt` (regenerated before the last artifact change), a runtime module shipping unlisted, the lens artifacts going uncovered |
| `npm run audit:lens` | the report being written by hand |

## 3. Evidence

- `npm test`: **235/235** (was 176 before this cycle; +32 lens runtime, +10 audit
  tool, +9 C# sanity, +4 quality parity, +4 checksum integrity).
- Production suite against `/tmp/prod4`: **236/237 passed, 1 skipped** — unchanged.
- Browser suites against `/tmp/prod4`: **14/14** — unchanged.
- `npm run check`: 16 runtime modules, no failures. Bundle: 17 modules,
  284,606 bytes.
- `npm run check:csharp`: 26 C# files, 0 structural problems.
- Unity EditMode tests written (not run): 46 total — 14 scene generation, 5
  catalog, 5 face-mesh expression, 11 quality policy, 7 effect pool, 4 intensity.
- `npm run audit:lens`: 10 lenses, 10 qualified.

Measured in Node (`artifacts/lens/perf.json`, `npm run bench:lens`) — discovery
and loading only, **not** device frame timing:

| Measurement | Result |
|---|---|
| Construct catalog, 10 real lenses | 0.036 ms |
| Construct catalog, 500 lenses | 1.75 ms (one-off) |
| `active()` read, 500 lenses | 0.0005 ms |
| 10 lenses: 10 loads + 10 replays | 0.74 ms, 10 fetches, 10 hits |
| 500 enter/switch/face/dispose cycles | 1.74 ms total, 0.0035 ms per switch |

## 4. Explicitly not done / not claimed

- **No Unity compile, no EditMode run, no APK, no device verification.** The C#
  changes are source-level; `check:csharp` proves structure, not compilation.
- No GPU segmentation, hair matting, depth-aware occlusion, beautification
  pipeline, physics accessories, Lens Creator Studio, Lens Graph Studio, Auto
  Lens Maker or Marketplace implementation.
- `MaxLayers` is decided but not enforced (no per-part classification yet).
- The governor's upgrade hysteresis is written but unexercised on a device; the
  power/thermal plumbing from the Android Activity is not in this tree.
- No video recording / export path in Unity (preview↔export parity exists only on
  the web planning side through `comparePlans`).
- `Assets/CrushXNativeAR.unity` is not present in this tree; the build scene list
  in `EditorBuildSettings.asset` contains only `Assets/CrushXStartup.unity`.
- `MeshExpressions` is off; mouth-driven lenses stay static on device until it is
  verified.

## 5. Windows apply steps (for the Unity half)

```powershell
git -C C:\CrushX-Migration\UNIFIED-PRODUCTION-MASTER fetch origin arena/7270e3f7-crush-x
git -C C:\CrushX-Migration\UNIFIED-PRODUCTION-MASTER checkout arena/7270e3f7-crush-x
# then, in the Unity Editor:
#   Window > General > Test Runner > EditMode > Run All
#   (expect: catalog size, geometry, favourites, unknown id, expression flag,
#    and the five FaceMeshExpression tests)
```

To verify mesh expressions on a device, set `MeshExpressions = true` on the
`ARFoundationFaceProvider` component in the AR scene, then check that
`puppy` (tongue), `dragon` (flame) and `cat-ears` (perk) react to an open mouth
and stay still for a closed one, including while moving closer to the camera.
Keep it off until that has been seen on the OnePlus 9 Pro.
