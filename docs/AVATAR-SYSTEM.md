# Crush.X Avatar System — Implementation & Test Matrix

19 December 2026. Branch `arena/2ae4757b-crush-x`, on top of the recovered
application source (merge `9ffe3de`). This document records what was built,
what was actually executed as evidence, what remains blocked, and the
GO/NO-GO status. Source-level tests prove source contracts only — they are
not Unity compilation, not an APK build, and not device behavior.

## 1. What was built

### 1.1 Browser (runnable, tested here)

| Module | Purpose |
| --- | --- |
| `avatar-core.js` | Pure parametric avatar model. Face/skin/eyes/lips/nose/ears/hair/body/outfit/accessory parameters deform real mesh vertices (1,832 verts / 2,986 tris balanced). Expression weights with confidence-gated temporal smoothing, undo/redo history (bounded 50), account-scoped persistence (save/draft/presets, 64 KB fail-closed import), GLB export with independent structural validator, original character presets (Nova/Atlas/Mira/Kai), quality profiles (low/balanced/high/ultra), software-canvas renderer with two-sided shading, benchmark timing hooks. |
| `avatar-studio.js` + `avatar-studio.css` | Full-screen Avatar Studio on the profile screen: drag/pinch/wheel 3D preview, 40+ controls across Face/Skin/Eyes/Lips/Nose/Ears/Hair/Body/Outfit/Accessories groups, manual expression previews explicitly labeled "not face tracking", AURA-X mood→expression mapping (local table), character/outfit/preset management, PNG / transparent sticker PNG / GLB / JSON export, JSON import (64 KB cap), feature-detected turntable recording (MP4/WebM, honest unavailable state), quality selector, profile portrait canvas. |
| `app-improvements.js` (profile hook) | `data-avatar-studio` entry button and `data-cx-avatar-pic` portrait slot on the own-profile screen. |
| `operating-system/features/user-features.cjs` | `avatar.save-preset` server action: account-scoped, 4,096-char definition cap (task-engine payload limit), never accepts biometrics; `avatar:preset` capability in `core/permissions.cjs`. |

### 1.2 Unity runtime (`Assets/Scripts/Avatar/`, 11 files)

| File | Purpose |
| --- | --- |
| `AvatarDefinition.cs` | Serializable schema mirroring avatar-core. Fail-closed `Validate`/`Sanitize`/`FromJson` (64 KB cap, enum/hex/range whitelists, forbidden expression keys), `ToJson` round-trip. |
| `AvatarRig.cs` | Canonical humanoid builder (19 required bones + 30 finger bones, rest-pose offsets), `Validate` (missing/duplicate/parent/non-positive-scale), deep find, name-based retargeting with unmatched-bone report. |
| `AvatarExpressionDriver.cs` | `FaceSample` → expression weights: half-life smoothing, confidence gating (0.4), 1.5 s loss grace then decay, no fabricated signals. `AvatarBlendshapeApplier` writes `SkinnedMeshRenderer` weights and reports missing shapes. |
| `AvatarStudioController.cs` | Bounded undo/redo (50), draft autosave to `persistentDataPath` with validated restore, 20-preset store with name validation; `AvatarStudioHost` scene wiring. |
| `AvatarCustomizer.cs` | Applies definitions to real geometry: skin/outfit material tinting, rig bone-scale proportions, hair/facial-hair/outfit/shoe/accessory part registry with missing-part report, head blendshape proportions. |
| `AvatarBridgeReceiver.cs` | `UnitySendMessage` commands (`apply`/`undo`/`redo`/`savePreset`/`preview`/`idle`/`status`) with payload caps and status-only replies; `AvatarExpressionPlayer` shares the driver code path for manual previews. |
| `AvatarProceduralMotion.cs` | Deterministic breath/blink/sway math; `AvatarIdleDriver` writes neutral values once when disabled. |
| `AvatarIK.cs` | Analytic two-bone solver (pole vector, reach clamping, non-finite/degenerate fail-closed, no NaN output), foot-placement hip adjustment, `AvatarIkDriver`. |
| `AvatarSoftBody.cs` | Verlet hair/cloth chain (distance constraints, root pinning, finite checks, safe reset) + `SoftBodyFrameGovernor`: Full→Reduced→Paused on 0.75 s sustained slow frames, one-tier recovery per 0.75 s fast frames. Degrades simulation rate, never `targetFrameRate`. |
| `AvatarVoiceLipSync.cs` | `IVisemeProvider` contract with explicit `Unavailable/Listening/Speaking` states; microphone RMS provider (real measured audio energy, confidence-gated, headless-safe); `UnavailableVisemeProvider` always returns false so an unconfigured pipeline keeps the mouth neutral. |
| `AvatarArPlacement.cs` | AR Foundation plane raycast placement (`ARRaycastManager`, nearest real hit pose) + face attachment from any `ITrackingProvider` with confidence gate. Without a running `ARSession` the mode is `Unavailable` and the avatar is never moved. |

EditMode tests: `Assets/Tests/EditMode/AvatarSystemTests.cs` — 10 fixtures,
50+ assertions (definition validation, rig completeness, smoothing decay and
recovery, IK reachability/pole sides/degenerate inputs, history bounds,
draft persistence, preset lifecycle, bridge fail-closed behavior, soft-body
length preservation, governor tiering, lip-sync fail-closed states, AR
placement gating).

### 1.3 Tests added

| Suite | Count | Runner |
| --- | --- | --- |
| `tests/avatar-core.test.cjs` | 18 | `node --test` |
| `tests/avatar-studio.test.cjs` | 10 | `node --test` |
| `operating-system/tests/avatar-presets.test.cjs` | 7 | `node --test` |
| `tests/test_avatar_source.py` | 20 | `python3 -m unittest` |
| Unity EditMode `AvatarSystemTests.cs` | 10 fixtures | Unity Editor (blocked here) |

## 2. Executed evidence (this environment, 19 Dec 2026)

| Gate | Result | Command |
| --- | --- | --- |
| Node test suites (all) | **PASS 47 / 47** | `for f in tests/*.test.cjs operating-system/tests/*.test.cjs; do node --test "$f"; done` |
| Python source tests | **PASS** (10 skipped: optional AWS/Java/asset fixtures, pre-existing) | `python3 -m unittest discover -s tests -p 'test_*.py'` |
| Legacy node scripts | **PASS** (home-ui, experience-flows, social-*, story-*, expression-picker, heads-up, message-presence, story-editor, coins, music, message-push, aura-owner-coding) | `node tests/<script>.cjs` |
| **CI on PR #102 (all checks)** | **PASS 13/13** — `frontend` (includes Playwright browser suite + avatar suites), `browser`, `node-tests`, `os-contracts`, `source`, `source-unit`, `source-integration`, `content-api`, `postgres`, `preview-mock`, `mobile-chromium` ×2 | GitHub Actions, 19 Dec 2026 |
| `node --check` on new/changed JS | **PASS** | `node --check avatar-core.js avatar-studio.js app-ai-workflows.js …` |
| C# syntax (tree-sitter, all Avatar files + tests) | **PASS** — 0 parse errors | `tests/test_avatar_source.py::test_avatar_sources_parse_as_csharp_when_parser_available` and full `test_unity_source.py` syntax sweep |
| `.meta` GUID integrity (whole project) | **PASS** — unique, no orphans | `tests/test_unity_source.py::test_metadata_and_asset_guid_integrity` |
| Benchmarks (host CPU, software rasterizer) | recorded below | `node tools/bench_avatar_engine.js` |
| SHA-256 manifest | 20 files hashed | see §5 |

Benchmark (host CPU — **not** a device FPS claim):

```
build mesh [low, detail 0.6]               1.40 ms/op
build mesh [balanced, detail 0.8]          1.00 ms/op
build mesh [high, detail 1]                1.04 ms/op
build mesh [ultra, detail 1.35]            1.65 ms/op
export GLB + validate structure            0.53 ms/op
export avatar JSON                         0.07 ms/op
render 512x512 (software canvas)           2.32 ms/op
apply expression weights                   0.34 ms/op
```

Quality profile mesh size: low 2,088 tris → ultra 4,214 tris (balanced
2,986). Pixel-ratio caps: 1 / 1.5 / 2 / 3; non-finite ratios fall back to 1.

## 3. Blocked gates (not run — no fabrication)

| Gate | Why blocked | Exact command when unblocked |
| --- | --- | --- |
| Unity EditMode tests (NUnit) | No Unity Editor in this Linux sandbox; project pinned to **6000.0.30f1** (unchanged, no migration) | Windows: `powershell -File UnityProjects/CrushXLensEngine/scripts/Run-UnityEditModeTests.ps1` (exits 2 when the exact version is absent) |
| Unity compilation / package resolve | Same | Unity `-batchmode -quit -projectPath UnityProjects/CrushXLensEngine -runTests -testPlatform EditMode` |
| Gradle/JVM builds | No `java`/`gradle` on PATH | `gradle assembleDebug` in the Android host with JDK 17 |
| APK on OnePlus 9 Pro LE2121 | No device, no APK built | `adb install -r app.apk` + manual avatar/AR/lip-sync checklist |
| Playwright browser suites (`tests/*-browser.cjs`, `tests/frontend.cjs`) | No Chromium and no `playwright` module in this sandbox | **Executed in CI and PASS** (PR #102 `frontend` job, 19 Dec 2026, 1m15s — runs the full browser suite with avatar modules loaded). Locally: `npm i playwright && npx playwright install chromium`, serve `:8000`, `node tests/frontend.cjs` |
| On-device face tracking / ARCore / camera | Needs physical device | Device test matrix below |
| Voice provider (real TTS/ASR viseme) | No provider configured; microphone RMS path is implemented but unverified without a device mic | Device test: speak → jaw follows loudness; silence → neutral |
| Live AWS/backend integration | No credentials (pre-existing condition) | Read-only role + staging account |

### Device test matrix (when hardware is available)

| # | Area | Method | Pass criterion |
| --- | --- | --- | --- |
| 1 | Unity EditMode | `Run-UnityEditModeTests.ps1` | All AvatarSystemTests + existing 30+ fixtures green |
| 2 | Unity PlayMode | PlayMode runner on device | Idle driver, soft-body, lip-sync states behave |
| 3 | Studio preview | Chrome/Android Chrome | Drag/pinch/zoom, controls deform mesh, no console errors |
| 4 | Export PNG/sticker/GLB/JSON | Download + `tools` GLB re-parse | Files valid; GLB opens in a glTF viewer |
| 5 | Turntable record | Button on device | WebM/MP4 downloads, honest label; unavailable state elsewhere |
| 6 | Account isolation | Two browser profiles | Presets/drafts never cross accounts |
| 7 | Expression previews | Manual buttons | Labeled "not face tracking"; no camera prompt |
| 8 | Real face tracking | AR Foundation + device | Driver decays on loss, recovers without snapping |
| 9 | AR plane placement | Tap on detected plane | Avatar sits on real plane pose; no session → no move |
| 10 | AR face attachment | Front camera | Avatar follows tracked face above confidence gate |
| 11 | Lip sync (mic) | Speak into device | Jaw follows real loudness; silent → neutral |
| 12 | Lip sync (unconfigured) | No provider | State `Unavailable`, mouth neutral |
| 13 | Soft-body perf | Low-end device, governor | Tier drops under load; frame rate not force-capped |
| 14 | Rig validation | Build rig in Editor | 0 errors from `AvatarRig.Validate` |
| 15 | IK | Scene drive targets | Feet/hands reach without NaN; clamps beyond reach |
| 16 | Retarget | Two rigs | Rotations copy; unmatched bones reported |
| 17 | Customizer | Apply all presets | Materials/parts/bones change; missing parts reported |
| 18 | Bridge | `UnitySendMessage` from host | Status strings; oversized payload rejected |
| 19 | Backend presets | `node --test operating-system/tests/avatar-presets.test.cjs` | 7/7 (executed here) |
| 20 | Privacy | Log/network inspection | No face frames, no biometrics, no uploads from avatar code |
| 21 | Security | Import hostile JSON | Rejected with reason; prototype pollution blocked |
| 22 | Regression | Full suite (§2) | 47/47 node + python green (executed here) |

## 4. Security & privacy posture

- **No biometric storage**: avatar definitions and expression weights only;
  `FaceSample`/microphone RMS are transient in-memory signals. Enforced by
  source contracts (`tests/test_avatar_source.py`) and by the backend
  validator (rejects anything but a bounded JSON string).
- **Fail-closed validation** at every boundary: browser `importAvatar`,
  Unity `FromJson`, bridge payload cap, backend `avatarPresetArgs` +
  `safeJson` (4,096-char engine limit).
- **Account isolation**: `storageKeys(userId)` rejects malformed ids; drafts,
  saves and presets are per-account; backend checks `resourceOwner`.
- **Honest labeling**: expression previews are manual; turntable records the
  preview render, not camera footage; benchmark numbers are host CPU; no FPS
  or photorealism claims anywhere.
- **No fabricated tracking**: AR placement requires a real `ARSession` hit;
  face attachment requires a real provider sample above the confidence gate;
  lip sync without a provider stays `Unavailable` and neutral.
- **No auto-deploy**: nothing in this work deploys R155–R165 or any model;
  no infrastructure changes.

## 5. SHA-256 manifest (avatar deliverables, 19 Dec 2026)

```
0bee55ff553006ff92505c2d2204870d2326f6a9fbeb0bd53c7820ddbfa9d32d  AvatarArPlacement.cs
893efe7886360725db63375269a5c455f2248ffe350f906af075af67005e7da6  AvatarBridgeReceiver.cs
1aa75d5db50cd5221ff93e8ecd2ee6bd81f1c7402505ef5802bf34abf9f781d8  AvatarCustomizer.cs
b8686c9a80ff77cbf109960bf6242c50916647d94d4c57c394a6d9abcdeeee76  AvatarDefinition.cs
a2d34f2360a6b8a71c41e0963c68151dd1aa5d26df19e69e6991beea9ab3a1c7  AvatarExpressionDriver.cs
6683768cefef5531da2c570e8bc0d42dc18d31ea0278ddeeedbcd479af8936df  AvatarIK.cs
bc864ce288f6ead4bcfc1062485d4688de0078091386e0fafc43e48644dac0ab  AvatarProceduralMotion.cs
8ea8ff96c8fb1542a075561d6a4c2e32d41eeb35ccd05ae320095364435ecfff  AvatarRig.cs
244d36101ebf26ba0c40ae407bebd435742f694a8775df4db4c99d69a0fbc371  AvatarSoftBody.cs
3096396081eafa9e118cd019a572fca5ffce8a56936c94daafc38a412317139d  AvatarStudioController.cs
a8c08dec5673eed618a9ac3701c891f28455b64824749c9425130753b9332365  AvatarVoiceLipSync.cs
d0437cf3856dc9aa8d2fc205fd78620ff8762da439fc413de3357b27e30375f0  AvatarSystemTests.cs
325715b66491129ccee590ceb99f4ddc7f956fd786a305208a5c7791ba901f9c  avatar-core.js
dc3f61256dadcd103a96f2126b7e1a2b760af2cc3b803df80195cca57c4eca98  avatar-studio.css
2dd34e276772b6efc0fc45c1514c080a49cd583b288232ca3189a84b315a3716  avatar-studio.js
f9a732321064da43169a04cd0ffbba3f0a92bd6aa459cebbb14695cdf3258b0f  user-features.cjs
2e47e0e59fc35b956a18671d747cf62cd88473f85045b00110311ba907676fda  avatar-presets.test.cjs
c8007423dcae3373b57a3c5393e9220f4e54635cd82cb9ded565ab970ace0636  avatar-core.test.cjs
08a87fcc040643dcbddd38fe64c48b4f6f2ea9db62870ce5760afe6af00b90b8  avatar-studio.test.cjs
d9686679a17a052bd81a2959dce5fcc22ac0563a54cfd1f8c737c833b604c092  test_avatar_source.py
```

## 6. GO / NO-GO

| Scope | Decision | Reason |
| --- | --- | --- |
| Merge avatar **source** to the working branch / draft PR for review | **GO** | 47/47 node suites, full python source suite, tree-sitter C# syntax, GUID integrity and source contracts all executed green in this environment; CI (`frontend.yml`) updated to run the new suites on every PR. |
| Deploy / promote to production | **NO-GO** | Unity EditMode/PlayMode, Gradle, APK-on-device, ARCore/camera/voice verification have not run (environment blockers in §3). Playwright browser suites **did** pass in CI on PR #102. No merge to `main`, no deploy, no model promotion is part of this work. |
| Claim device performance, photorealism, or live tracking quality | **NO-GO** | Only host-CPU benchmarks and source contracts exist; device numbers require the §3 matrix. |

**Responsible next step:** run `Run-UnityEditModeTests.ps1` on a Windows
machine with Unity 6000.0.30f1, the CI browser suites, then the device
matrix — in that order — before any promotion decision.
