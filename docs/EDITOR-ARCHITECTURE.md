# CrushX Unified Editor — Architecture

Status: **Phase A canonical core implemented and verified** (branch `arena/2ae4757b-crush-x`).
This document describes the architecture of the unified editing ecosystem: one canonical
project model, one clock, one command system, one export plan architecture, shared by
every editor entry point in the app.

## 1. Goals

- ONE editing ecosystem — no disconnected editor apps or parallel state stores.
- Deterministic: identical inputs produce identical preview and export results.
- Non-destructive: every operation is reversible; sources are never mutated.
- Honest: capabilities are detected, never assumed; unsupported operations fail closed.

## 2. Package layout (`editor/`)

| Module | Responsibility |
| --- | --- |
| `schema.cjs` | Versioned project schema (v1), limits, validation, serialization, legacy migration, media refs |
| `clock.cjs` | Deterministic composition clock: frame grid at 30/60/90/120 Hz, export frame sampling |
| `commands.cjs` | Typed command registry, validation, atomic transactions, bounded undo/redo history |
| `timeline.cjs` | Multitrack scheduling, trim/split/move, ripple/roll/slip/slide, snapping, markers, virtualized windows |
| `adjustments.cjs` | Non-destructive color/exposure pipeline (preview == export math), presets, vignette/grain |
| `export-plan.cjs` | Destination presets, capability-gated codec/fps/resolution selection, deterministic size estimates |
| `index.cjs` | `createEditor()` composition root + `openProject()` exact draft restore |

Each module is dependency-free, pure, and loads both in Node (tests) and the browser
(UMD global: `CrushXEditorSchema`, `CrushXEditorClock`, `CrushXEditorCommands`,
`CrushXTimeline`, `CrushXColorEngine`, `CrushXExportPlan`, `CrushXEditor`).
`index.html` loads them before the existing app scripts; no existing contract pins were
changed (`reels-quality.js` still precedes `app-improvements.js`).

## 3. Canonical project model (schema v1)

- `schemaVersion`, `id`, `accountId` (ownership/isolation), `fps`, `width/height`,
  `durationFrames`, `revision`.
- `tracks[]`: typed kinds (`video audio text caption sticker overlay effect adjustment voiceover`),
  lock/hide/mute/solo, ordered; bounded by `LIMITS` (64 tracks, 8000 clips, 500 markers…).
- `clips[]`: stable ids, `startFrame/durationFrames/sourceIn` (integer frames), speed,
  volume, opacity, transform, text/sticker/effect payloads, transitions, keyframes
  (bounded), non-destructive `mediaId` refs.
- `markers[]`, `media[]` (typed refs: image/video/audio), `adjustments` (full color
  parameter set + curves + HSL + intensity), `captions[]`, `audio{}`, `interactive[]`
  (story sticker metadata kept separate from burned-in output), `exportSettings`.

Validation (`validateProject`) runs after EVERY command; corruption is detected on parse
(`parseProject` raises `EditorValidationError`); unversioned legacy drafts migrate via
`migrateProject`. Round-trip: `serializeProject(parseProject(json))` is stable.

## 4. Deterministic composition clock

- Time is quantized to the project frame grid (`1000/fps` ms), never to display refresh.
- `tick(nowMs)` accumulates wall time and advances whole frames: identical tick
  sequences produce identical playheads at 30/60/90/120 Hz (verified by test).
- `exportFrames(total, exportFps)` enumerates exact output frames — 1:1 at matching fps,
  deterministic resampling otherwise (preview/export parity foundation).
- Seek resets the accumulator; playback clamps at duration; loop is explicit.

## 5. Unified command system

- All mutations flow through `execute(type, payload)`; types are registered, validated,
  and applied as pure functions returning the next project.
- `transaction([...])` batches commands into ONE undo step and rolls back completely on
  any failure.
- History is bounded (`maxHistoryOps`), supports `undo/redo/replace` (SYNC/draft load),
  and emits change events consumed by the session/UI.
- Timeline operations (add/remove/trim/split/move) are commands whose validate+apply
  both run the real timeline engine — so invalid edits can never enter history.

## 6. Timeline engine

- Frame-accurate `trim` (in-edge moves `sourceIn` — non-destructive), `split`
  (keyframes redistributed), `move` with `reject|overwrite` overlap policies,
  `rippleDelete`, `rollEdit` (shared boundary, total constant), `slipClip`
  (source window shift), `slideClip` (neighbor grow/shrink).
- Magnetic snapping to clip edges, markers, playhead within a frame threshold.
- `visibleWindow` virtualizes clips for the viewport; `pixelsPerFrame` maps zoom.
- `scheduleAt(frame)` resolves audible/visible layers with solo/mute/hidden semantics
  and stable z-order — the single source for preview rendering.

## 7. Color engine (non-destructive)

- `applyAdjustments(params, rgb)` — exposure (stops), contrast, tone
  (highlights/shadows/whites/blacks), white balance, saturation/vibrance protection,
  clarity proxy, master + per-channel curves, HSL shift, intensity blend.
- `renderPixel` adds vignette (coordinate-based) and deterministic grain (seeded value
  noise) — the SAME function is used for preview and export (parity by construction).
- Preset library (`vivid mono vintage film cool warm matte noir glow`) is plain
  parameters — presets are ordinary adjustment states, undoable like any edit.

## 8. Export plan architecture

- Destination presets: `story reel snap feed feedSquare chat profile highlight gallery
  archival` with aspect, size, fps ladder, codec allow-lists, duration caps, audio flag.
- Plans are built from HONEST runtime capabilities (`videoCodecs`, `imageFormats`,
  `maxResolution`, `maxFps`, `hardwareEncode`, `hdr`) — requesting an unsupported
  codec/fps/HDR fails with a typed error instead of silently degrading.
- Deterministic bitrate/size estimation (`estimateBitrate/estimateBytes`) for progress UI
  and quota checks. **A plan is not a receipt**: actual encoding must be followed by
  decode/metadata verification (Phase G).

## 9. Session (composition root)

`createEditor({entryPoint, accountId, fps, …})` wires history + clock + engines and
exposes the public editing API (execute/undo/redo, timeline shortcuts, adjustments,
snap/schedule, `planExport`, `serialize/saveDraft`, `loadProject`).
`entryPoint` is validated against the 20 editor entry points (camera, selfie, snap,
story, reel, feed, carousel, gallery, chat, profile, profileCover, highlightCover,
avatar, lens, liveReplay, callRecording, aura, draft, template, published) — one API
for all of them, with destination-appropriate export presets layered on top.

## 10. Verification

- `tests/editor-schema.test.cjs` — validation, corruption, migration, limits
- `tests/editor-clock.test.cjs` — frame grid, refresh-rate determinism, export sampling
- `tests/editor-commands.test.cjs` — undo/redo, atomic transactions, bounds, events
- `tests/editor-timeline.test.cjs` — trim/split/ripple/roll/slip/slide, snapping,
  virtualization, solo/mute scheduling
- `tests/editor-adjustments.test.cjs` — color math, determinism, presets, parity
- `tests/editor-export-plan.test.cjs` — presets, capability gating, estimation
- `tests/editor-session.test.cjs` — end-to-end session, round-trip, entry points

All suites run in CI (`whole-app-mock.yml` source-unit step).

## 11. Roadmap (Phases B–K) — status

- **B** premium touch-first UI shell — ✅ `ui.cjs`/`ui.css` (quick/advanced, safe areas, a11y)
- **C** timeline UI — ✅ virtualized tracks, pinch zoom, pointer-owned trim/move/scrub
- **D** creative tools — ✅ `text.cjs` (typography, curves, kinetic/karaoke schedules),
  `stickers.cjs` (registry, keyframes, motion-track, interactive sidecar), schema-backed
  commands (`clip.text`, `sticker.*`, `clip.freeze/reverse/loop/speedRamp/group`, …)
- **E** audio + captions — ✅ `audio.cjs` (DSP: fades, ducking, meters, beat detection,
  EQ, attribution), `captions.cjs` (SRT/VTT, **qualification-gated provider interface**);
  no ASR provider connected yet → no transcripts fabricated
- **F** AURA-X NL editing — ✅ `aura.cjs`: deterministic grammar → dry-run-validated,
  capability-gated, authorization-checked, single-undo transactions
- **G** export — ✅ `export-exec.cjs` (verifier-required job machine + recovery journal),
  `png.cjs` (real encode/decode + CRC, verified sample artifact);
  **video encode pending a real encoder runtime** (capability-gated, never simulated)
- **H** draft vault — ✅ `drafts.cjs` (atomic journal, quarantine, versions, quota,
  account isolation); **cross-device SYNC transport pending authorized backend**
- **I** app integration — ✅ all engines loaded in `index.html`; media-detail **Edit**
  opens the unified editor; remaining per-screen tool panels continue
- **J** hardening — ✅ incremental: typed limits/validation everywhere, capability
  fail-closed, no fabricated results, a11y/44px/safe-area; see `EDITOR-SECURITY-REPORT.md`
- **K** qualification — ✅ deliverable set in `docs/EDITOR-*` (device QA honestly
  marked NOT EXECUTED — hardware blocker)

## 12. Honest limitations (current)

- Encoding/rendering pipelines are not yet connected (Phase G) — no export receipts
  are claimed; only plans + estimates exist.
- Optical flow, HDR, 3D LUTs, hardware encode flags depend on runtime detection and
  are fail-closed in the plan layer.
- Browser gesture/UI layer (Phases B/C) not yet built; the core is UI-agnostic.
- No AI/provider results are fabricated; AURA-X integration is Phase F and requires
  recovered evaluation evidence (R166-G/R168-E) before any promotion.
