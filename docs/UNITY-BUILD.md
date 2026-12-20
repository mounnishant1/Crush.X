# Unity production integration and reproducible build commands

Everything in this document was **read from the repository**, not executed here: this
environment has no Unity Editor, no Android SDK, no ADB and no phone. The Windows
workstation remains the only place these commands can run.

## 1. What actually exists (verified, correcting the brief)

The task referred to "both Unity projects". There is **one** Unity project:

```
UnityProjects/CrushXLensEngine/     Unity 6000.0.30f1 (Unity 6)
  Assets/CrushXStartup.unity        bootstrap scene
  Assets/SCENES/CrushXNativeAR.unity  AR scene (required by the Android build)
  Assets/Editor/CrushXAndroidBuild.cs build entry point
  Packages/manifest.json            AR Foundation 6.0.8, ARCore 6.0.8, XR Management 4.5.2
  ProjectSettings/ProjectSettings.asset  AndroidMinSdkVersion: 24, target SDK: automatic
```

`CrushXSnapAR` is an **asset folder inside this project**, not a second project. 121 C#,
4 shaders and 3 prefabs live under `Assets/`. The "Android project" the directive expected
is therefore not a Gradle tree: **the APK comes from this Unity project.**

### The existing build entry point (do not replace it)

`Assets/Editor/CrushXAndroidBuild.cs::DevelopmentApk` already:

- refuses to run unless the active build target is Android,
- allow-lists package ids to `in.crushx.lens.pr3test[.suffix]` / `devtest[.suffix]`,
- refuses to overwrite an existing APK or its evidence files,
- requires `Assets/SCENES/CrushXNativeAR.unity` to be enabled in build settings and present,
- requires a real lens cover texture per lens before building,
- writes `*.build-info.json` and `*.build-summary.json` beside the APK.

A new build script would duplicate and weaken these guards, so none was added.

### Newly verified settings (read from the PR #102 tree, 2026-12-20)

`docs/WINDOWS_VERIFICATION.md` records the full sheet. The facts that matter for
anyone running the commands below:

| Setting | Value | Consequence |
|---|---|---|
| `AndroidTargetArchitectures` | `2` | **ARM64 only** — no ARMv7 APK, no x86 emulator install |
| `scriptingBackend.Android` | `1` | **IL2CPP**; Mono-only debugging assumptions do not apply |
| Graphics API list for AndroidPlayer | Vulkan (11) then GLES3 (21) | a device that fails Vulkan silently falls back to GLES3 — record which one ran before claiming anything about shaders |
| `AndroidTargetSdkVersion` | `0` | automatic = the newest SDK installed on the build machine; pin it on CI or the artifact is not reproducible |
| Enabled scenes | `Assets/CrushXStartup.unity`, `Assets/SCENES/CrushXNativeAR.unity` | the AR scene is mandatory or `DevelopmentApk` throws |

## 2. Reproducible commands (Windows PowerShell 5.1+, Editor closed)

Verified paths from `docs/ANDROID-VERIFICATION.md` (repo `F:\CrushX-Git\Crush.X`,
artifacts on `F:\CrushX-Temp`). Substitute your own only if they differ.

```powershell
$ErrorActionPreference = 'Stop'
$repo    = 'F:\CrushX-Git\Crush.X'
$project = Join-Path $repo 'UnityProjects\CrushXLensEngine'
$unity   = 'F:\6000.0.30f1\Editor\Unity.exe'

# 0. Confirm the toolchain and the source identity before building anything.
if (!(Test-Path -LiteralPath $unity -PathType Leaf)) { throw 'Set $unity to the installed 6000.0.30f1 Editor.' }
(Get-Item -LiteralPath $unity).VersionInfo.ProductVersion      # must report 6000.0.30f1
Get-Content -LiteralPath (Join-Path $project 'ProjectSettings\ProjectVersion.txt')
git -C $repo log -1 --format='%H %s'
git -C $repo status --short                                    # must be clean or explicitly explained

# 1. EditMode tests (fast, no graphics).
& (Join-Path $repo 'tools\run_unity_checks.ps1') -Unity $unity

# 2. EditMode + PlayMode + Android development APK, with timestamps and per-stage logs.
& (Join-Path $repo 'tools\run_unity_checks.ps1') `
    -Unity $unity -RunPlayMode -BuildAndroid `
    -Artifacts 'F:\CrushX-Temp\UnityRuns'

# 3. Record the artifact identity and hash the APK.
$apk = Get-ChildItem 'F:\CrushX-Temp\UnityRuns' -Recurse -Filter *.apk |
       Sort-Object LastWriteTime -Descending | Select-Object -First 1
Get-FileHash -LiteralPath $apk.FullName -Algorithm SHA256
```

`run_unity_checks.ps1` already pins the editor version, redirects TEMP/Gradle/UPM/GI caches
to the artifact drive, enforces a timeout, and parses the NUnit XML so a "0 tests ran"
result is a failure rather than a pass. Read it before changing it.

## 3. Adding the Avatar X rig to this project

`CrushXRuntime.avatarX.exportAvatarX(profile)` (see `docs/AVATAR-X.md`) emits glTF 2.0 with
a 19-joint skin and 6 ARKit-named morph targets. On the workstation:

```powershell
# 1. Generate exports from the web runtime (Node 22+, no dependencies).
node -e "import('./web/runtime/avatarx.js').then(m=>{const fs=require('fs');fs.writeFileSync('avatars/default.gltf',JSON.stringify(m.exportAvatarX({version:1,skin:{tone:'#eab98f'}})))})"

# 2. Copy into the Unity project (new folder, nothing overwritten).
Copy-Item avatars\default.gltf (Join-Path $project 'Assets\CrushX\Avatars\default.gltf')
```

Then, in the Editor:

1. Add a glTF importer (glTFast or UnityGLTF) to `Packages/manifest.json`, pinned; confirm
   its licence before shipping.
2. Set the import rig to **Humanoid**, enable Read/Write only if you need CPU-side skinning.
3. Bind blendshapes **by name** using `meshes[0].extras.targetNames`, never by index.
4. Drive weights from the lip-sync sampler (deterministic, frame-rate independent) or from
   Unity-side audio analysis once an aligner is chosen — see `docs/AVATAR-X.md` §4.
5. Keep the existing skeletal-mesh path as the fallback; do not make a neural/Gaussian
   avatar a build dependency.

## 4. What still cannot be claimed

- No Unity EditMode/PlayMode run, no APK, no install, no device evidence has been produced
  by this session or by the Linux side at all.
- The Avatar X glTF has been validated structurally in Node (`validateExport`), **not**
  imported into Unity. Import fidelity (rig mapping, morph names, scale) is unverified.
- Thermal, frame-time, battery and startup measurements require the OnePlus 9 Pro LE2121.
