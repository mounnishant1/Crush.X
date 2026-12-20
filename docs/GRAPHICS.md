# Graphics and media pipeline — implementation, measurements, limits

Status: **implemented and qualified in desktop Chromium** (`web/runtime/graphics.js`,
12 real-browser tests + 7 CPU colour tests). **Not** qualified on Android/OnePlus: no
GPU, no phone, no camera in this environment.

## 1. What was implemented

| Component | Responsibility | Verified by |
|---|---|---|
| `detectGraphicsCapabilities(win)` | one honest probe: WebGL2/WebGPU/WebCodecs/OffscreenCanvas/WASM/DPR, plus vendor, renderer and max texture size | test 1 — probes a real context and reports `WebKit WebGL`, max texture 8192 |
| `GPUCompositor` | single WebGL2 context owner: shader cache, texture pool, adaptive backing store, context-loss recovery | tests 2–6 |
| `MediaEncoder` | WebCodecs encode → decode round trip with decoded frame metadata | test 6b — 12 frames VP8 encoded and decoded back at 160×284 |
| `FrameMeter` | rolling frame-interval statistics (fps, p50, p95, dropped) | test 7 |
| `OffscreenRenderer` | draws in a Worker with a transferred `OffscreenCanvas`, so the main thread keeps animating while frames rasterise | test 12 — 10 frames drawn in a Worker, pixel readback `255,128,64`, main thread still ticking |
| colour functions | exact sRGB transfer functions, float linear light, premultiplied alpha, explicit refusal of unsupported conversions | tests 9–11 (browser) and 7 CPU tests |

Design rules enforced by the code, not by convention:

- **One context.** Features draw through the compositor; nothing else creates a WebGL
  context. A second context on a phone is the fastest route to a black screen.
- **Adaptive backing store.** `setQuality('minimal'|'balanced'|'high')` scales the
  render target (0.5/0.75/1.0) while CSS size is untouched — verified: 400 css px at
  dpr 2 gives 800 px at `high`, less at `balanced`, least at `minimal`.
- **Bounded GPU memory.** The texture pool is LRU with a hard cap; test 4 pushes five
  textures through a pool of three and asserts `textures <= 3` and `evictions >= 2`.
- **Context loss is a normal event.** On `webglcontextlost` the compositor marks itself
  unavailable; on restore it *drops every program and texture* and recompiles. Test 5
  forces a real loss/restore via `WEBGL_lose_context` and asserts a redraw works and
  `compiles >= 2`. Reusing stale handles after a GPU reset is how apps end up black.
- **Shader errors surface.** A broken shader throws with the driver log; test 8 asserts
  the message reaches the caller.
- **Secure-context trap documented.** `page.setContent` produces an opaque origin where
  `VideoEncoder` is `undefined` — a capability probe that "passes" there is lying. All
  graphics/media tests run from `http://127.0.0.1`, a trusted origin.

### Colour management, stated honestly

- `srgbToLinear` / `linearToSrgb` are the **IEC 61966-2-1 curves**, not the 2.2 gamma
  approximation, and they are exact at 0 and 1 (a pipeline that cannot represent pure
  white is broken in the export).
- 8-bit *linear* storage is lossy exactly where it matters: sRGB 16 becomes 0.00518
  linear, which is a single byte level — a ~40% relative error. The runtime therefore
  offers `toLinearFloat` / `fromLinearFloat` for anything that blends or filters, and
  the tests assert both the exact float round trip and the byte path's drift.
- Premultiplied alpha is handled explicitly (`premultiplyAlpha` /
  `unpremultiplyAlpha` / `normalizedPixelSample`), because Chromium hands back
  premultiplied samples and comparing them raw makes a translucent colour look like a
  darker one — a fake rendering bug.
- **Wide gamut is not faked.** `convertColorSpace({from: 'display-p3'})` throws
  `unsupported colour conversion` rather than clipping silently. Real gamut mapping is
  not implemented and is not claimed.

### Container export (real files, decoded back)

`MediaExporter` records a canvas into a container and then **decodes its own
output**: signature, dimensions, duration, frames delivered by the decoder, and
an audio level. Measured in Chromium 158.0.8127.0:

| Format | Result |
|---|---|
| MP4 / H.264 (`avc1.420014`) | **works** — 11,096 B for 24 frames at 160×284, header `ftyp isom … avc1 mp41`, decodes to 160×284, 8–16 frames delivered, duration ≈ 0.8 s |
| WebM / VP9 + Opus | **works** — 16,099 B, `V_VP9` and `A_OPUS` in the container, tone RMS 0.28 at the encoder input |
| MP4 / H.264 + Opus audio | works (Chromium muxes Opus into MP4) |
| MP4 / AAC | **blocked** — no AAC encoder in this build (`AudioEncoder.isConfigSupported` says false) |
| HEVC | **blocked** — no encoder |

Two traps found while building this, both fixed:

- **MediaRecorder silently drops an audio track that has not produced a frame
  yet.** The recorder then writes a video-only file with no error anywhere. The
  exporter now resumes the `AudioContext` and waits for the destination stream
  before adding the track, and reports `audioMuxed` from the recorder's own mime.
- **A live-recorded WebM reports `Infinity` for `duration`**, which made the
  verification step seek to a non-finite time. Duration is now reported as
  `null` ("unknown") instead of being sliced into a crash.

Playback-level audio RMS needs an audio output device, which this container does
not have; the exporter reports `measured: false` with that reason rather than
inventing a level. Source RMS, container codec markers and the recorder's mime
are asserted instead. **Preview-to-export parity** is measured by comparing an
image signature of the live composition with one decoded from the file: mean
per-channel distance **1** on a blue/gold composition (tolerance 24).

## 2. Measured performance (real Chromium 158.0.8127.0, headless)

Hardware: **container, 2 vCPU, no GPU — WebGL2 on SwiftShader (software)**. These are
desktop software-rasteriser numbers. They are not phone numbers, and they say nothing
about thermals or sustained load. Recorded in `artifacts/browser/perf.json`.

| Metric | Value | Note |
|---|---|---|
| Runtime ready (wall clock) | **305 ms** | navigation start → `data-crush-runtime="ready"` |
| First contentful paint | 164 ms | CDN assets unreachable, so this is the app shell without Tailwind |
| DOM content loaded | 251 ms | 49 `<script src>` tags, headless |
| Runtime bundle transfer | 180,428 B | 14 modules, classic script |
| Frame pacing (spring drag) | **60 fps**, p50 16.7 ms, p95 16.7 ms, **0 dropped** | 150 frames |
| Input latency (click → 2 frames) | p50 **36.4 ms**, max 40.9 ms | excludes compositor commit |
| GPU draw throughput | 9,677 draws/s; 0.1 ms/draw at 390×844 | SwiftShader, small backing store |
| JS heap | 10 MB used | of 2,089 MB limit |
| DOM nodes | 278 | at boot |

Interpretation, honestly: 60 fps pacing with zero dropped frames under the motion engine
is expected on a desktop compositor with a light DOM. It demonstrates the pipeline does
not *itself* block frames; it does not demonstrate that the full app with camera, lens
and video decode holds 60 fps on a OnePlus 9 Pro.

## 3. Technology evaluation (verified versions, 2026-12-19)

| Technology | Available here | Verdict |
|---|---|---|
| WebGL2 | **yes** (SwiftShader) | primary path; URP/GLES parity matters on device |
| WebGPU | **yes** (`navigator.gpu` present) | not exercised — adapter is software; needs a device pass before use |
| WebCodecs | **yes** (encode + decode) | used for the round-trip test; codec support is device-dependent |
| OffscreenCanvas | yes | available for worker rendering; not yet used by the app |
| WebAssembly + SIMD | yes | relevant for AURA-X inference on device, unmeasured |
| Unity URP + Vulkan/GLES | n/a here | the shipped renderer for Lens/AR; see `docs/UNITY-BUILD.md` |
| GPU skinning | n/a here | requires the device; Avatar X ships a CPU/export path |

Unverified by design: quantized neural inference on device, hardware video encoding
(MediaCodec), Vulkan pipelines, compute shaders. Each needs the phone or the RTX
workstation, and each is listed as blocked rather than assumed.

## 4. How to reproduce

```bash
# 1. integrated tree
git archive refs/remotes/origin/pr102 | tar -x -C /tmp/prod4
node tools/migrate-modules.mjs --target /tmp/prod4
node tools/install-runtime.mjs --target /tmp/prod4

# 2. browser (this sandbox: Chromium from @sparticuz/chromium + its NSS libs)
node -e "require('@sparticuz/chromium').executablePath().then(console.log)"   # -> /tmp/chromium
tar -xf /tmp/al2023.tar -C /tmp/chromium-libs                                 # libnss3, libnspr4

# 3. qualification
node --test --test-force-exit tests/browser/graphics-media.test.mjs
node tools/browser/run-suites.mjs --target /tmp/prod4      # 14 production suites
node tools/browser/perf.mjs --target /tmp/prod4            # measurements
```
