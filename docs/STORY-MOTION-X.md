# CrushX — Story Motion X (Premium 3D Master)

Status: implemented, wired into the production Story and Highlight viewers, and
verified by automated + browser suites on this branch. Frame times are measured
in-browser; no refresh-rate claim is made beyond what the evidence records.

## 1. Component mapping (mission file names → actual code)

The mission named nine React/JSX components. A repository-wide search of every
branch found **none of them** (no `Feed.jsx`, `StoryLibrary.jsx`,
`story-cube-v318.mjs`, `story-cube-reactions-v318.css`,
`story-panel-motion-r5.mjs`, `story-sheet-motion-v302.mjs`,
`story-opening-v304.mjs`, `story-motion-export-v322.mjs`, no `AGENTS.md`).
They are recorded as **not located**; equivalent functionality lives in the
actual vanilla-JS production stack, which is where Story Motion X was built:

| Mission concept | Actual implementation |
| --- | --- |
| Feed Story viewer | `index.html` `[data-open-story]` rows + `app-improvements.js` `openSampleStory` / `storyViewer*` (dialog, progress, taps, swipe) |
| Story cube engine | `story-motion-x.js` (new, single unified engine) — upgrades the interaction model of the viewer rather than duplicating it |
| Highlight viewer | `highlights-r2/src/highlights-ui.mjs` `mountHighlights` player (long-press, scrub, advance, management menus) |
| Opening/closing transitions | `StoryMotionX.createController().openShared()` (FLIP avatar → fullscreen) + vertical/pinch dismissal |
| Motion settings | `StoryMotionX.openSettings()` sheet + `index.html` `STATE_KEY` localStorage architecture (`crushx:story-motion-x:<userId>`) |
| Frame-rate physics | `story-motion-x.js` springs (≤4 ms wall-clock substeps), velocity tracker, rubberband bounds |
| Regression harness | `tests/story-motion-x.test.cjs` (node), `tests/story-motion-x-browser.cjs`, `tests/story-motion-x-highlights-browser.cjs` |

## 2. One engine, thirteen selectable styles

`STYLE_IDS`: `classic, cube, carousel, depth-zoom, page-curl, parallax,
motion-blur, portal, shutter, liquid-morph, split-reveal, orbit, minimal`
(mission lists “ten styles” but enumerates eleven named + Classic + Minimal —
all enumerated options are implemented; split reveal and 3D orbit are separate
selectable styles).

- **Interactive 3D cube (default)**: finger-following `rotateY`, simultaneous
  outgoing + incoming surfaces, depth/edge shading, velocity-sensitive commit,
  spring snap-back, partial preview, mid-gesture reversal, boundary
  resistance, rapid consecutive swipes, one committed swipe = one transition.
- **Left/right tap navigation stays instant** (no overlay) — verified.
- Every style shares: forward/reverse, cancellation, media-readiness gating,
  interrupted-gesture recovery, reduced-motion fallback to `classic`.

## 3. Production wiring

### Story viewer (`app-improvements.js`)
- `storyMotionAttach` / `storyMotionSurface` / `storyMotionReadiness` /
  `storyMotionAmbient` / `storyMotionRelease` / `storyMotionOpenSettings`.
- Controller options: `onCommit: dir => storyViewerMove(dir)` — **the single
  commit point remains `storyViewerMove`**; `canCommit` enforces
  first/last boundaries; `onDismiss: () => closeStoryViewer()`.
- Pointer handlers keep every step252 locked literal byte-identical
  (thresholds `|dx|>55 && |dx|>|dy|*1.2`, `|dy|>24`, blocked-chain
  `if(blocked){storyViewerMultiPointer=false;}`, swipeUntil +250 ms, etc.).
- Opening: opener captured at `openSampleStory` entry; FLIP clone animates
  avatar → fullscreen (skipped for `classic`/reduced motion).
- Progress scrub, pause, reactions, reply form, sheets remain as before.

### Highlights viewer (`highlights-r2/src/highlights-ui.mjs`)
- Per-player controller created in `player()`, destroyed in `stopPlayer`.
- Horizontal swipes/taps route through the engine; **vertical back stays
  synchronous** (`onVerticalRelease` returns no-op + direct `back()`) to
  preserve existing flows; 240 ms long-press pause preserved (release restores
  `priorPause`); management long-press menus untouched.
- `openShared` uses the orb rect + cover data URL captured at click time
  (the profile is replaced by the player, so the source element detaches).
- Window-level `pointerup`/`pointercancel` fallback guarantees the gesture
  ends exactly once even when release lands outside the stage subtree
  (scrub layer, controls, lost capture). Guarded for the headless harness.

### Engine (`story-motion-x.js`, UMD)
- `createController` owns ONE gesture at a time; `swipeCanceled` keeps the
  session alive for pinch without committing; multi-touch cancels ownership.
- Readiness: outgoing visible until incoming resolves; broken media → bounded
  error path (no strand, no frozen overlay); committed incoming starts at the
  correct position; no duplicate audio (video snapshots become poster images —
  `snapshotSurface` swaps `<video>` clones for silent `<img>`).
- Overlay CSS is `pointer-events:none` (gestures reach the real stage);
  overlays are body-level fixed so `storyViewerPaint` re-renders cannot orphan
  them; full teardown on close/destroy (verified: zero `.smx-*` nodes, zero
  surviving rAF loops).

## 4. Gesture ownership contract (one owner at a time)

| Input | Owner | Result |
| --- | --- | --- |
| Horizontal drag > 8 px | engine (axis lock) | cube preview follows finger |
| Release ≥ 55 px or velocity commit | engine → `storyViewerMove` / `advance()` | exactly one transition |
| Release < threshold | engine spring-back | zero state change |
| Second pointer during gesture | engine `addPointer` → cancel | no navigation |
| Vertical drag > 24 px | legacy chain (Story) / direct `back()` (Highlights) | dismissal semantics preserved |
| Tap < 15 px / side taps | legacy handlers | instant navigation, no overlay |
| Long-press ≥ 240/500 ms | pause / management menus | unchanged |
| Escape / Android Back (dialog `cancel`) | `closeStoryViewer` → controller `destroy()` | zero leftovers |
| Pinch | engine `updatePinch`/`releasePinch` | zoom when active, close only when nearly closed |

## 5. Verification (this tree)

All results produced on this branch after the final code state:

| Level | Suite | Result |
| --- | --- | --- |
| Automated (node) | `node --test tests/story-motion-x.test.cjs` | **36/36 PASS** |
| Automated (node) | `node --test tests/story-pointer-ownership-step252.test.cjs` | **4/4 PASS** |
| Automated (node) | `node --test highlights-r2/tests/controller.test.mjs domain.test.mjs` | **49/49 PASS** |
| Automated (node) | `node tests/home-ui.cjs`, `experience-flows.cjs`, `story-reference-enhancement.cjs` | PASS |
| Browser (headless Chromium) | `node tools/run-browser-suites.cjs --with-highlights` (18 suites incl. both new Story Motion suites) | **18/18 PASS** → `evidence/final-master/browser-regression.json` |
| Browser (headless Chromium) | `tests/story-motion-x-browser.cjs` | **22 assertions PASS** → `evidence/story-motion-x/{browser-assertions.json,frame-times.json,screenshots/}` |
| Browser (headless Chromium) | `tests/story-motion-x-highlights-browser.cjs` | **9 assertions PASS** → `evidence/story-motion-x/highlights-browser.json` |
| Frame times (measured) | rAF sampling during a committed cube swipe, headless software rendering | p50 ≈ 16.7 ms, p95 ≈ 16.8 ms, max ≈ 16.8 ms (53 frames) — recorded, not extrapolated to device Hz |
| CI | `.github/workflows/frontend.yml` runs `story-motion-x.test.cjs` + both browser suites | pushed with this change set |

Verification NOT performed (blocked, recorded honestly):
- **Vitest / Vite production build / Capacitor sync / Android JVM / APK** —
  no `package.json`, `vite.config`, `vitest`, `capacitor`, or `android/`
  directory exists in this repository (verified across all branches).
- **Emulator and physical-device (OnePlus 9 Pro) verification** — no device or
  emulator attached to this environment. No physical-device claim is made.
- Video-clip transition playback: demo/sample story media are photographs;
  the video path is covered by the `snapshotSurface` poster unit test and the
  viewer’s own `<video>` rendering — no video fixture exists to drive a full
  video-to-video browser transition.

## 6. Feature traceability (mission → evidence)

| # | Requirement | Where implemented | Evidence |
| --- | --- | --- | --- |
| 1 | Unified engine, no duplicate | `story-motion-x.js` single UMD; both viewers import the same global | PASS 1 both suites; node 36/36 |
| 2 | Thirteen selectable styles incl. split+orbit separate | `STYLE_IDS`, settings sheet | PASS 15 (13 options), PASS 16 (orbit transform applied) |
| 3 | Instagram-level cube interactivity | preview/reversal/velocity/spring/rapid/boundary in engine | PASS 3,4,5,6,8,9,12 |
| 4 | Shared-element open/close + swipe-down dismiss | `openShared`, `verticalMove/Release` | PASS 2,14; highlights PASS 3,7 |
| 5 | Frame-independent physics, one gesture owner | springs, axis lock, addPointer cancel | node physics tests; PASS 11 |
| 6 | Playback/readiness/no strand | `readiness`, `startCommit` sync-commit design, error path | PASS 21 (broken media commits, stays open) |
| 7 | Scrub/hold/tap/sheets preserved | legacy literals untouched; step252 4/4; frontend.cjs | suites PASS |
| 8 | Settings + reduced motion | `openSettings`, `resolveReduced`, per-user storage | PASS 15,18; node settings tests |
| 9 | Highlights reuse engine, controls preserved | `highlights-ui.mjs` wiring | highlights PASS 4–8 |
| 10 | GPU-friendly + measured frame times | compositor transforms, bounded layers, rAF evidence | `frame-times.json` |
| 11 | Reusable primitives | exported springs/trackers/styles; engine used by both viewers | API surface node tests |
| 12 | Production safety | no placeholder, no duplicate engine, step252 literals intact | all regression suites green |
| 13 | Behavioral coverage | node36 + browser 22 + highlights 9 + full 18-suite sweep | this section |
| 14 | Final delivery artifacts | this doc, inventory, manifests, CI | §5, §7 |

## 7. Changed-file inventory (this change set)

| File | Change |
| --- | --- |
| `story-motion-x.js` | **new** — unified engine (13 styles, physics, settings, controller, CSS) |
| `app-improvements.js` | Story viewer wiring (attach/surface/readiness/release/settings/FLIP), opener capture, single commit point preserved |
| `index.html` | loads `story-motion-x.js` before `app-improvements.js` |
| `highlights-r2/src/highlights-ui.mjs` | Highlight player wiring (controller lifecycle, gestures, openShared, window release fallback) |
| `highlights-r2/demo/index.html`, `highlights-r2/demo/server.mjs` | demo serves the engine |
| `tests/story-motion-x.test.cjs` | **new** — 36 node tests |
| `tests/story-motion-x-browser.cjs` | **new** — 22 browser assertions + frame-time evidence |
| `tests/story-motion-x-highlights-browser.cjs` | **new** — 9 browser assertions |
| `tools/run-browser-suites.cjs` | both new suites registered (18 total) |
| `.github/workflows/frontend.yml` | engine node test + both browser suites in CI |
| `evidence/story-motion-x/*` | **new** — assertions, frame times, screenshots |
| `evidence/final-master/browser-regression.json` | refreshed 18/18 |
| `highlights-r2/evidence/*.png` | refreshed by the highlights browser suite |
| `SHA256SUMS.txt` | regenerated for this tree (self-excluding) |
| `evidence/story-motion-x/SHA256SUMS-SMX.txt` | **new** — manifest for the new evidence |
| `docs/STORY-MOTION-X.md`, `docs/EDITOR-DELIVERY.md` (§8) | this documentation |

## 8. Windows verification commands

```powershell
# From a checkout of this branch (Windows 10/11, PowerShell 7+):
.\CrushX-WINDOWS-MASTER-VERIFY.ps1
# Gate 3 auto-discovers tests/story-motion-x.test.cjs;
# Gate 5 runs tools/run-browser-suites.cjs --with-highlights (18 suites,
# including both Story Motion X browser suites).
# Target only the motion gates:
.\CrushX-WINDOWS-MASTER-VERIFY.ps1 -OnlyGate 1,3,5
```

Manifest verification: `sha256sum -c SHA256SUMS.txt` (or the runner’s gate 1).
