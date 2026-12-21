# CrushX Editor X — Native & GPU Report

**Status: evaluated and capability-gated; native/GPU pipelines NOT executed in this environment.**

## 1. Evaluation results (Dec 2026, honest availability)

| Path | Availability here | Decision |
| --- | --- | --- |
| WebGPU | no runtime in sandbox; browser-dependent | evaluated, not adopted — requires device/browser QA |
| WebGL2 | browser-dependent; untestable headless without GPU | evaluated, not adopted yet |
| WebCodecs (`VideoEncoder`/`VideoFrame`) | **absent** in Node sandbox (`detectCapabilities()` reports false) | capability-gated; video export refuses rather than fakes |
| Canvas 2D | present in browsers (capability-detected) | used for preview composition + browser image export |
| OffscreenCanvas / Workers | browser-dependent | future path; not required by current engines |
| WASM SIMD | not needed by current pure-JS engines (measured perf adequate) | not adopted — no measurable need yet |
| Native Android MediaCodec / NDK | requires Gradle+SDK on Windows workstation — **blocked** | see blockers |
| Vulkan / GLES | requires Android device — **blocked** | see blockers |
| Unity URP (pinned 6000.0.30f1) | preserved as-is; not migrated (standing rule) | Lens/Avatar systems untouched by Editor X |
| FFmpeg | licensing review required (LGPL/GPL variants) | **not adopted** — no license sign-off on record |

## 2. What exists today

- **Composition graph:** `scheduleAt(frame)` resolves layer z-order deterministically —
  the shared render input for preview and (future) GPU/export passes.
- **Effect graph:** `effects.cjs` transition/blend/procedural functions are pure and
  GPU-portable (same math can be lifted to shaders later; CPU reference is the oracle).
- **Texture/资源 pooling, shader caching, render graphs:** not implemented — no GPU
  runtime to exercise them here. Building them without a device would be unverifiable code.
- **Adaptive preview/proxy:** UI supports zoom; proxy media generation not implemented.

## 3. Fallback architecture (as implemented)

```
preview path:  canvas 2D (capability-detected) — always available in browsers
image export:  RGBA → PNG (zlib) → decode-verify  [verified path]
video export:  detectCapabilities().videoEncode?
                 yes → WebCodecs adapter (to be wired on capable runtimes)
                 no  → job refuses with typed error (NO_CODEC / EMPTY_OUTPUT guards)
AI effects:    capability flags on effect types; validation fails closed
```

## 4. Exact blockers to native/GPU execution

1. No Android SDK/Gradle/NDK/JDK in this sandbox (established in R1: local Gradle/Unity blocked).
2. No GPU device or browser with WebGPU/WebCodecs in CI runners used here.
3. No physical device access (OnePlus 9 Pro LE2121 on the Windows workstation).
4. FFmpeg licensing decision not recorded — cannot adopt without sign-off.

Until these clear, **no native compile, APK, GPU frame-time, or hardware-encode claim is made.**
