# Windows verification sheet — verified facts and the exact commands

This document answers Phase 11: *state the real native build architecture before
writing commands, then write commands that can actually be reproduced.*

**Nothing in this file has been executed.** This environment has no Windows, no
Unity, no Android SDK, no Gradle and no phone. What follows is a transcription of
facts read out of the PR #102 tree (`/tmp/pristine`) and of the invocations the
repository's own scripts perform — not invented command lines. Every number below
was read from a file, and the file is named.

## 1. Architecture, as it actually is

| Fact | Value | Read from |
|---|---|---|
| Unity Editor | **6000.0.30f1** (revision `62b05ba0686a`) | `UnityProjects/CrushXLensEngine/ProjectSettings/ProjectVersion.txt` |
| Render pipeline | **URP 17.0.3** | `Packages/manifest.json` |
| XR | ARFoundation **6.0.8**, ARCore **6.0.8**, XR Management **4.5.2** | `Packages/manifest.json` |
| Input | Input System **1.11.2** (+ legacy module present) | `Packages/manifest.json` |
| Test framework | com.unity.test-framework **1.4.5** | `Packages/manifest.json` |
| Android min SDK | **24** | `ProjectSettings.asset: AndroidMinSdkVersion` |
| Android target SDK | **0 → automatic (highest installed)** | `ProjectSettings.asset: AndroidTargetSdkVersion` |
| Android architecture | **ARM64 only** (`AndroidTargetArchitectures: 2`) | `ProjectSettings.asset` |
| Scripting backend | **IL2CPP** (`scriptingBackend: Android: 1`) | `ProjectSettings.asset` |
| Graphics API list (Android) | **Vulkan first, then OpenGLES3** (`m_APIs: 0b 00 00 00 15 00 00 00` = 11 Vulkan, 21 GLES3) | `ProjectSettings.asset` |
| Application id in the project | `com.DefaultCompany.CrushXLensEngine` | `ProjectSettings.asset` |
| Package id allowed by the build script | **only** `in.crushx.lens.pr3test[.suffix]` or `in.crushx.lens.devtest[.suffix]` | `Assets/Editor/CrushXAndroidBuild.cs:45` |
| Enabled scenes | `Assets/CrushXStartup.unity`, `Assets/SCENES/CrushXNativeAR.unity` | `ProjectSettings/EditorBuildSettings.asset` |
| C# scripts / test files / shaders | 121 / 33 / 4 | `find Assets -name '*.cs'` etc. |

Two things follow immediately and are worth stating before anyone installs an APK:

- The build script **refuses** to produce a production package. It only allows the
  isolated test ids and it refuses to overwrite an existing APK or evidence file.
  So an APK from this project is a *test* APK by construction, whatever it is
  called afterwards.
- The build fails if any enabled scene file is missing, if the AR scene is not
  enabled, or if a **lens cover PNG** has not been baked — placeholder art is
  treated as a build error, not a warning.

## 2. Prerequisites (the script checks these and stops)

- Unity Hub/Editor at exactly `6000.0.30f1`; the script reads
  `$Unity.VersionInfo.ProductVersion` and throws if it does not match.
- A drive for caches and artifacts (`-CacheRoot`, `-Artifacts`); the script fails
  clearly if the drive is absent rather than silently using `C:`.
- Android build support installed for that Editor (SDK/NDK/JDK come from the
  Unity install), plus Python 3.10+ on `PATH` for the device collector.
- A physical Android device with USB debugging for the device stage (the collector
  has **no** install/launch/permission-write option — reproduce the scenario by
  hand during the capture window).

## 3. Commands (verbatim from `tools/run_unity_checks.ps1`)

```powershell
# From the repository root, in an elevated-free PowerShell 7 session.
# 1. Lens covers must exist before any build; batch mode with graphics.
powershell -NoProfile -File tools\run_unity_checks.ps1 `
  -Unity 'F:\6000.0.30f1\Editor\Unity.exe' `
  -CacheRoot 'F:\CrushX-Temp\Caches' `
  -Artifacts  'F:\CrushX-Temp\UnityRuns' `
  -GenerateLensCovers

# 2. EditMode tests (the script adds -batchmode -nographics -buildTarget Android).
powershell -NoProfile -File tools\run_unity_checks.ps1 `
  -Unity 'F:\6000.0.30f1\Editor\Unity.exe' `
  -Artifacts 'F:\CrushX-Temp\UnityRuns'

# 3. PlayMode tests as well (needs a graphics device, so the script drops -nographics).
powershell -NoProfile -File tools\run_unity_checks.ps1 `
  -Unity 'F:\6000.0.30f1\Editor\Unity.exe' `
  -Artifacts 'F:\CrushX-Temp\UnityRuns' -RunPlayMode

# 4. Development APK into a fresh path (the script refuses to overwrite).
powershell -NoProfile -File tools\run_unity_checks.ps1 `
  -Unity 'F:\6000.0.30f1\Editor\Unity.exe' `
  -Artifacts 'F:\CrushX-Temp\UnityRuns' `
  -BuildAndroid -Package in.crushx.lens.pr3test
```

The script expands those switches into exactly these Editor invocations:

| Stage | Arguments after `-batchmode [-nographics] -projectPath <project> -buildTarget Android -logFile <out>\<stage>.log` |
|---|---|
| lens-covers (with graphics) | `-quit -executeMethod CrushX.LensEngine.Editor.CrushXLensCoverBaker.BatchGenerate` |
| editmode | `-runTests -testPlatform EditMode -testResults <out>\editmode.xml` |
| playmode | `-runTests -testPlatform PlayMode -testResults <out>\playmode.xml` |
| android-build | `-quit -executeMethod CrushX.LensEngine.Editor.CrushXAndroidBuild.DevelopmentApk -crushxApk <out>\CrushX-pr3test.apk -crushxPackage <pkg> -crushxCommit <sha>` |

Device evidence (read-only; nothing is installed or launched):

```powershell
powershell -NoProfile -File tools\collect_android_evidence.ps1 `
  -Serial '<device serial from adb devices>' `
  -Package 'in.crushx.lens.pr3test' `
  -Adb 'C:\Android\platform-tools\adb.exe' `
  -Python 'C:\Python312\python.exe' `
  -Seconds 60 `
  -Artifacts 'F:\CrushX-Temp\DeviceEvidence'
# Optional offline APK inspection adds -Apk <apk> -ManifestTool <aapt2.exe>
```

Equivalent manual ADB sequence for the same window (what the collector does):

```powershell
adb devices -l
adb -s <serial> shell getprop ro.product.model
adb -s <serial> shell getprop ro.build.version.sdk
adb -s <serial> shell dumpsys SurfaceFlinger --latency
adb -s <serial> logcat -b all -v threadtime > logcat.txt      # during the repro
adb -s <serial> shell dumpsys gfxinfo in.crushx.lens.pr3test framestats > gfxinfo.txt
adb -s <serial> shell dumpsys thermalservice > thermal.txt
```

## 4. What each stage would prove — and what it would not

| Stage | Proves | Does **not** prove |
|---|---|---|
| EditMode XML | C# compiles and unit-level lens logic holds under 6000.0.30f1 | anything rendered or tracked on a device |
| PlayMode XML | scene loading, AR session lifecycle, lens switching in the Editor | device camera quality, thermal behaviour |
| APK build summary + `build-info.json` | IL2CPP/ARM64 build completes with real cover assets and the pinned package id | that the APK runs, or that any lens is qualified |
| Device capture | frame timing/thermal/logcat facts on that exact device build | production readiness, wide-gamut/HDR, 90/120 Hz acceptance on other devices |

An APK that builds is not a qualified lens. `production_qualified` stays `false`
until someone runs these stages on real hardware, reads the XML and the device
capture, and records the result — which is precisely what has not happened here.

## 5. OnePlus 9 Pro note

Nothing above is device-specific except the `-Serial` argument. For a OnePlus 9
Pro (LE2121/LE2123, Snapdragon 888, 120 Hz LTPO, 6.7" 1440p), expect
`ro.build.version.sdk` ≥ 33 and capture `dumpsys SurfaceFlinger --latency` plus
`gfxinfo framestats` at both 60 Hz and 120 Hz; without those two captures a
"120 Hz works" claim is unsupported. The repo has no recorded capture for this
device, so this project makes no claim about it.
