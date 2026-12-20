# Export: from an Editor X plan to a file a player opens

Date: 2026-12-20 · Branch `arena/7270e3f7-crush-x`

Before this round, the product had two honest halves that never met:

- `editor/export-plan.cjs` — decides destination, resolution, fps, codec and
  duration, and says in its own header that it claims nothing about encoding;
- `web/runtime/graphics.js::MediaExporter` — encodes a canvas and decodes the
  result back to prove dimensions, duration, frames and audio.

Nothing connected them, so pressing "export" in a product built from this tree
would have been a promise with no byte behind it. `web/runtime/export-runner.js`
is the connection.

## What the runner does

```
plan (editor) ──▶ negotiate (measured capability probe) ──▶ encode (MediaRecorder)
                        │                                          │
                        └── refusal reasons ◀───────────────────────┘
                                                                   ▼
                                             verify (decode + signature + audio)
```

`negotiate()` measures the browser in front of it with `probeExportTargets`,
checks `MediaRecorder.isTypeSupported` for the plan's codec, and enforces the
encoder's own resolution/fps limits. Any mismatch becomes a reason —
`codec_unavailable`, `resolution_unsupported`, `fps_unsupported`, `hdr_blocked`,
`image_export_not_implemented`, `probe_failed` — never an exception and never a
silent substitution.

`run()` then encodes and decodes, and reports what a player will actually see:

| Field | Meaning |
|---|---|
| `delivered.mime` / `requestedMime` | both recorded, because they can differ |
| `delivered.containerVideo` / `containerAudio` | codec identifiers sniffed from the produced bytes (8 KiB window, where MP4 `moov` and WebM `Tracks` live) |
| `substituted` | `true` when the delivered codec is not the planned one — an MP4/H.264 request that produced WebM/VP9 is reported as WebM/VP9 |
| `delivered.width/height/duration/decodedFrames` | from the decoder, not from the plan |
| `audio.muxed` | the container has an audio codec identifier |
| `audio.measured` | playback actually produced signal — `false` in a container with no audio device, so silence cannot be sold as A/V success |
| `audio.sourceRms` | the encoder input had signal, which is what proves the tone was real |

## Evidence

**Unit — `tests/web/export-runner.test.mjs` (9/9).** Every honesty branch, with a
fake window so a failure cannot be blamed on the environment:

1. supported plan → MP4 container, `avc1`, audio muxed, `measured:false` reported
   honestly, extension `mp4`;
2. a browser without H.264 **refuses** (`codec_unavailable`) instead of quietly
   writing WebM;
3. a recorder that downgrades to VP9-in-WebM is flagged `substituted:true` and the
   extension becomes `bin`, not `mp4`;
4. encoder limits (max 640×640, 24 fps) reject a 720×1280/30 plan;
5. `hdr:true` is refused even when everything else is supported;
6. a decode failure fails the run while still reporting `stage:'done'` (the encode
   happened; the verification is what failed);
7. missing canvas / missing draw are refused before an encoder starts;
8. image plans are refused rather than sent to a video recorder;
9. a throwing capability probe becomes `probe_failed` with the message, not a crash.

**Real browser — one new test in `tests/browser/real-browser.test.mjs`.**
The app's own `CrushXEditor.createEditor({entryPoint:'chat'})` plans the export
through `session.planExport()`; the shared runner paints 12 frames of a real 2D
canvas and encodes them; the produced file is decoded back:

- decoded width/height **equal the plan's** (720×1280 for the `chat` destination),
- `delivered.mime` matches `/mp4/`, `substituted:false`,
- decoder delivers **≥ 8 frames**, bytes > 2000.

Suite counts after this round: `npm test` **176/176**, `npm run test:browser`
**42/42** (real-browser 20, graphics-media 20, visual 2), production browser
suites **14/14**, production regression **236/237 (1 skip)**, `test:production`
**13/13**, installer **9/9**, pytest **116**.

## What this is not

- **Not social-media export for Instagram/TikTok.** What is proven is an H.264
  MP4 the browser's own decoder accepts, at the plan's dimensions, with a real
  frame count. Acceptance by a specific platform is a different claim.
- **Not AAC.** This Chromium's `MediaRecorder` and WebCodecs cannot mux or encode
  AAC; an audio track here is Opus, and the WebM container is where it is honest.
  A plan that asks for AAC must be reported as substituted, which the runner does
  by naming the container audio codec.
- **Not a UI.** There is still no user-visible export button in the app shell:
  `editor/*.cjs` is an engine with no screen of its own, and the 20 entry points
  of Editor X remain unbuilt UI. The bridge, the plan engine and the encoder are
  now wired and tested end to end, which is exactly the part that could be proven
  without inventing a screen and calling it done.
- **No hardware encode.** `MediaRecorder` in this container is software encoding.
  `hardwareEncode` in the capability probe stays whatever the browser reports.

## Reproduce

```bash
node integration/build-iife.mjs && node tools/install-runtime.mjs --target /tmp/prod4
node --test --test-force-exit tests/web/export-runner.test.mjs
CRUSHX_PROD_TREE=/tmp/prod4 node --test --test-force-exit \
  --test-name-pattern "Editor X plans an export" tests/browser/real-browser.test.mjs
```
