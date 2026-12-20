# Avatar X — implementation, qualification limits, and technology evaluation

Status: **implemented and unit-verified** in `web/runtime/avatarx.js` (27 tests).
**Not** production-qualified: no GPU, no Unity, no device in this environment.

## 1. What production already had, and what Avatar X adds

`avatar-core.js` (67,515 B, in PR #102) is a real procedural mesh engine: parametric
body and face from a v1 profile, palette-driven materials, mood/expression presets,
account-scoped persistence and GLB export. It has **no skeleton, no skin weights and
no blendshapes** — the mesh is static geometry.

Avatar X adds exactly those layers and touches nothing in `avatar-core.js`:

| Layer | Addition | Verified by |
|---|---|---|
| Schema | v1 → v2 upgrade, additive, unknown blendshapes dropped, newer schemas refused | 3 tests |
| Face | 52 ARKit blendshapes, additive composition, 6 emotion presets | 3 tests |
| Speech | phoneme → viseme map (Oculus set), sampled lip sync, RMS envelope fallback | 4 tests |
| Body | analytic two-bone IK, FABRIK finger chains, finger curl | 4 tests |
| Locomotion | motion matching: feature cost, trajectory term, blend from runner-up | 3 tests |
| Secondary | verlet hair/cloth chains, sub-stepped at 1/240 s | 2 tests |
| AR | orthonormal placement matrix, yaw, frame-rate-independent pose smoothing, ground shadow | 3 tests |
| Export | glTF 2.0 with skin, 19 joints, inverse bind matrices, 6 morph targets, embedded buffer | 3 tests |

Test file: `tests/web/avatarx.test.mjs`. Run: `node --test tests/web/avatarx.test.mjs`.

### Design decisions worth knowing

- **Frame-rate independence is structural, not tuned.** Lip sync is a pure function of
  time (a 60 fps bake and a 120 fps bake agree at the same instant — asserted), pose
  smoothing uses a half-life exponential, and the cloth solver sub-steps to a fixed
  1/240 s so a 120 Hz frame cannot destabilise a 60 Hz-tuned chain (asserted).
- **Unreachable IK targets extend the chain.** No NaN, no snapping; the solver reports
  `reachable: false` and the join stays finite (asserted).
- **The export is browser-safe.** It originally used `Buffer`; the tests caught it when
  the bundle ran in a jsdom window. Byte handling is now `Uint8Array` + `btoa`, with the
  base64 payload length checked against `buffers[0].byteLength` (asserted).
- **Rig weights are rigid capsule weights.** Honest limitation: this validates the
  pipeline (joints, skin, IBMs, morph targets), not deformation quality. Smooth weights
  require a DCC/Unity pass.

## 2. What is *not* implemented, and why

Every item below needs hardware or tooling this environment does not have. Listing them
as done would be fabrication, so they are listed as deferred with their actual gate:

| Capability | Gate | Notes |
|---|---|---|
| GPU skinning | GPU + Unity/WebGL2 device | The web runtime skins on CPU; required for many simultaneous avatars |
| Neural facial animation (Audio2Face-class) | NVIDIA RTX GPU + licensed SDK | Not installable on Android; server-side only |
| Audio-driven viseme *extraction* | aligner (Montreal forced aligner / WhisperX) | Lip sync *consumes* aligned phonemes today; the aligner is the missing front end |
| Motion capture ingestion | mocap source + retarget solver | Motion matching consumes a clip database; no capture pipeline here |
| Gaussian / hybrid neural avatars | GPU training + a splat renderer | Experimental only; skeletal mesh remains the fallback |
| Photo-to-avatar / text-to-avatar | image→3D model service | Requires a hosted model; the app must not fake it |
| Hair/cloth simulation in the app | Unity/GPU | The web verlet chain is a preview-quality approximation |
| Avatar calls/Live | WebRTC + media pipeline | Not started; depends on the calling stack |
| Unity rig retarget | Unity Editor | See §4 |

## 3. Technology evaluation (versions verified 2026-12-19)

Queried against the live registries from this sandbox (`npm view`, `pypi.org/pypi/<pkg>/json`):

| Technology | Verified version | Licence | Verdict |
|---|---|---|---|
| Unity 6 (6000.0.30f1) + URP | already the project's editor version | Unity terms | Keep. Project is on `6000.0.30f1`; do not bump without a device pass |
| AR Foundation | 6.0.8 | Unity Companion | Keep — already pinned in `Packages/manifest.json` |
| ARCore XR Plugin | 6.0.8 | Unity Companion | Keep — required for the OnePlus 9 Pro |
| XR Management | 4.5.2 | Unity Companion | Keep |
| `@mediapipe/tasks-vision` | 1.5.0 | Apache-2.0 | Viable for face/pose tracking in the web layer; needs a browser + camera to qualify — deferred |
| `onnxruntime-web` | 1.31.1 | MIT | Viable for on-device inference (WASM/WebGPU); WebGPU path unqualified here |
| `onnxruntime` (Python) | 1.32.0 | MIT | Already the AURA-X serving dependency |
| `mediapipe` (Python) | 1.5.0 | Apache-2.0 | Same caveat as the JS package |
| `three` | 0.187.0 | MIT | Candidate renderer for a web preview; the app has no bundler, so it would ship as a vendored UMD build |
| NVIDIA Audio2Face / ACE | not evaluable here | NVIDIA SDK terms | **Deferred** — requires an RTX GPU; cannot run on Android; would be a server capability behind AURA-X |

Rules applied:
- **No desktop-GPU technology is installed into the Android app.** Audio2Face-class
  inference is server-side or absent; the phone renders skeletal meshes.
- **No framework migration.** No React/Vite/Capacitor introduced; the production app is
  classic scripts and stays that way.
- **Licence checks precede adoption.** Apache-2.0 and MIT are compatible with shipping;
  NVIDIA SDK terms require review before any distribution.

## 4. Unity integration path (agent: to run on the Windows workstation)

The Unity project `UnityProjects/CrushXLensEngine` is on **Unity 6000.0.30f1** with
AR Foundation 6.0.8 + ARCore 6.0.8, `AndroidMinSdkVersion: 24`, and an existing guarded
build entry point (`Assets/Editor/CrushXAndroidBuild.cs::DevelopmentApk`). Steps to put
an Avatar X rig on that runtime:

1. **Import the rig.** `CrushXRuntime.avatarX.exportAvatarX(profile)` produces glTF 2.0
   with a 19-joint skin and 6 morph targets. Drop it in `Assets/CrushX/Avatars/`; Unity
   imports glTF via `UnityGLTF` or `glTFast` (add the package to `manifest.json`, pin the
   version, verify licence). Configure the import as a **Humanoid** rig so Unity's
   retargeting and IK (`Animation Rigging` package) work.
2. **Blendshapes.** Map the ARKit target names to the `SkinnedMeshRenderer`
   `blendShapeWeight` indices by name, not by index — the exporter writes
   `meshes[0].extras.targetNames` for exactly this.
3. **Lip sync.** Drive weights from `LipSync.sample(t)` in `Update()`; the sampler is
   deterministic and frame-rate independent, so Unity's variable deltaTime is safe.
4. **Speech-to-phonemes.** Not implemented. Choose an aligner (for on-device: a small
   ONNX G2P + duration model via `com.unity.ai.inference`; for server-side: WhisperX or
   MFA behind AURA-X) and align it with the existing AURA-X gateway — do not invent a
   provider.
5. **IK.** `twoBoneIK`/`fabrik` are reference implementations; in Unity use
   `Animation Rigging`'s TwoBoneIK/FABRIK constraints, which run on the job system.
6. **Verify**, per scene, on the OnePlus 9 Pro LE2121: skinning cost, thermals, and that
   AR placement uses `placementMatrix` semantics (Y-up, metres, quaternion).

Reproducible build commands are in `docs/UNITY-BUILD.md`; the upstream project already
documents Windows/phone verification in `docs/ANDROID-VERIFICATION.md`, which remains the
authoritative procedure.
