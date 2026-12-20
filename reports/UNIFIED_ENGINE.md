# Crush.X unified engine — implementation and verification report

Generated: 2026-12-19 · Branch `arena/7270e3f7-crush-x` · Release `R166`

## Verdict first

The unified runtime is **implemented, wired into the real app, and tested**
(62 runtime tests + 116 Python tests pass). It is **not** production-qualified,
because four verification requirements in the directive cannot be executed in this
environment and no browser, GPU, emulator or phone was available:

| Requirement | Status |
|---|---|
| Runtime source, shared design/interaction systems | **done, tested** |
| App wiring (overlays, gestures, drafts, adapters) | **done, additive** |
| Node/V8 benchmarks + frame-rate independence evidence | **done, measured** |
| DOM verification (jsdom) | **run** — 8 integration tests, see `reports/PRODUCTION_BASELINE.md` §3 |
| Real browser verification (layout, rAF, compositor) | **not run** — no headless browser installed |
| Capacitor / Android Gradle / APK | **impossible here** — no `package.json` app shell, no Android project in the repo |
| Emulator + OnePlus 9 Pro LE2121 evidence | **not run** — no device attached |
| Unity runtime integration | **not applicable** — `UnityProjects/CrushXLensEngine` is a lens asset project, not a player build |

Nothing in this report claims device-verified FPS, thermal behaviour or APK output.

## 1. What the repository actually is (this shaped the design)

`index.html` is a 45 KB single-file app: six tabs (`home`, `messages`, `create`,
`discover`, `reels`, `profile`), seven renderers, 25 element ids, 29 functions, two
overlays (`authOverlay`, `confirmationModal`), state in `localStorage`
(`crushx_single_file_state`), Cognito auth and an S3 upload path. There is **no**
React, Vite, Capacitor, Android or Gradle project, and no `AGENTS.md` or
`MASTER-INDEX.md` (as the directive assumes). `docs/` is empty.

So the directive's "consolidate existing engines" premise was partly fiction:
there was one screen renderer and a Unity lens *asset* directory. The honest
options were (a) invent a parallel framework — rejected, it would be a disconnected
demonstration, or (b) build the shared runtime the app genuinely lacks and bind it
to what exists. Option (b) is what is here.

## 2. Architecture delivered

```
web/
  tokens.css              design tokens: colour, type scale, spacing, radius,
                          elevation, motion, glass tiers, contrast, reduced motion
  crushx.js               integration adapter (the only file the app loads)
  runtime/
    motion.js             spring solver (fixed sub-steps), frame loop, MotionValue
    gestures.js           velocity tracker, axis-locked drag, edge-back, arbiter
    overlays.js           surface stack, focus trap, scroll lock, snapping, cancellation
    env.js                device snapshot + quality tiers + token application
    perf.js               frame monitor, governor (hysteresis), priority scheduler, cache
    state.js              versioned envelope, migrations, account isolation, drafts, Scope
    sync.js               outbox, idempotency, backoff, cross-tab channel
    media.js              non-destructive edit document, deterministic render plan, parity
    aura.js               AURA-X client with policy enforcement and offline honesty
```

Design rule applied throughout: **pure cores, thin DOM adapters.** Every hard
behaviour (physics, stacking, focus order, snapping, backoff, edit plans) is a
function of plain data, so it is unit-testable in Node; only `crushx.js` touches
the DOM.

### How each directive section maps

| Directive section | Implementation | State |
|---|---|---|
| 1 Unified architecture | eight runtime modules + tokens, one adapter | done |
| 2 Adaptive interface | `env.js` snapshot → `chooseQuality` → CSS custom properties (`--crush-blur`, `--crush-target-fps`, `--crush-layer-budget`) | done |
| 3 Surface/overlay coordinator | `overlays.js` (deterministic stacking, focus trap/restore, scroll lock with balanced accounting, stale-close refusal, duplicate-open detection, cancellation, snap solving) | done + tested |
| 4 Motion/gesture/physics | `motion.js` + `gestures.js`; velocity-continuous retargeting; axis locking; edge-back | done + tested |
| 5 Graphics/media pipeline | **not implemented** — no GPU, no WebGL/WebGPU availability to verify; the media module computes plans, it does not render | blocked |
| 6 Creative engine | `media.js`: layers, tracks, clips, split with source mapping, keyframes, undo/redo, deterministic plan, preview/export parity | done + tested (engine core only) |
| 7 AURA-X integration | `aura.js` against the real server; prediction never authorises; approvals must be user-channel; offline falls back to describing the app only | done + tested |
| 8 Performance orchestration | `perf.js` governor + priority scheduler + budgeted cache; battery via `navigator.getBattery`; thermal reported as `unknown` because the web platform does not expose it | partial — no thermal API |
| 9 State/SYNC/recovery | `state.js` + `sync.js`; stale-write rejection, account isolation, drafts, quarantine, outbox idempotency/backoff | done + tested |
| 10 App migration | the six real screens are untouched; overlays observed not replaced; drafts added to Create; nav reachable by edge-back | done (additive) |
| 11 Visual quality | tokens + glass tiers + focus rings + reduced-motion kill switch; the app keeps Tailwind classes (23 arbitrary sizes and 9 hex colours remain) | partial — full restyle not done |
| 12 Technology selection | no framework added; runtime is dependency-free ESM; `node:test` for tests | done |
| 13 Verification | 62 runtime tests, 116 Python tests, benchmark floors, static check | done for what runs here |
| 14 Autonomous execution | executed; no AGENTS.md/MASTER-INDEX.md existed to follow | done |
| 15 Deliverables | this report + `UI_INVENTORY.md` + `UI_BENCHMARKS.md` + APK/device blockers listed below | partial |

## 3. Verification results (real output)

**Runtime tests** — `npm test` → **62 pass / 0 fail**. Covers: spring settling and
retarget velocity continuity, frame-rate independence, stall safety, reduced-motion
jump, frame-loop task failure isolation, overlay stacking/z-order/duplicate/stale-close/back/scroll-lock/rollback-on-failed-open/snap hysteresis/focus wrap, velocity held-finger, axis locking, tap detection, edge-back commit/cancel, arbiter priority, env unknown-not-guessed, quality degradation under every pressure signal, budget monotonicity, token application, dropped-frame detection, scheduler priority order and failure isolation, governor hysteresis over sustain/recovery windows, cache invalidation on tier change, v1→v2 migration, quarantine, deterministic serialisation, stale-write rejection, account isolation incl. drafts, draft reload, forget-account, scope cancellation, outbox dedupe, retry/backoff/give-up, permanent failure, per-account queue drop, restore across reload, edit-plan determinism, preview/export parity, split mapping, undo/redo, locked layers, hidden layers, AURA approval-channel refusal, offline honesty, prediction-not-authorisation, gate sourcing, 403 explanation, local-help abstention.

**Regression** — `pytest tests/` → **116 pass**, unchanged from before this work.

**Static check** — `npm run check` → 10 modules parse, all imports resolve,
`index.html` wiring present.

**Benchmarks** (`reports/UI_BENCHMARKS.md`, V8 on this container):

| path | p50 | p95 |
|---|---|---|
| `springStep` (20 sub-steps) | 4 µs | 8 µs |
| `overlayCycle` (open 2 + close 2) | 2 µs | 3 µs |
| `stateWrite` (mutate + serialise + persist) | 90 µs | 178 µs |
| `editPlan` (8 layers, 20 clips) | 6 µs | 12 µs |
| `outboxEnqueue` | 5 µs | 10 µs |
| `governorEvaluate` | 3 µs | 6 µs |

**Frame-rate independence (the one behavioural before/after):** naive
single-step integration diverges **1.785 px** between 60 Hz and 120 Hz over 300 ms;
the fixed sub-stepped solver is **exact** (<0.001 px) at both rates. That is the
difference between motion that feels the same on a 60 Hz phone and a 120 Hz one.

## 4. Bugs this work found and fixed in the runtime itself

Five test failures during development were real, not test bugs:

1. `ScrollLock` emitted redundant unlock calls on an unbalanced close (double
   scroll restore). Now only transitions fire.
2. `TaskScheduler` started work immediately at `enqueue`, so a background task
   enqueued first ran before an interaction enqueued in the same tick. Pumping is
   now deferred to a microtask so priority is honoured within a tick.
3. `StateStore.serialise` used a `JSON.stringify` replacer **array**, which filters
   keys at *every* depth — drafts and per-account buckets were silently dropped on
   save. Replaced with an explicit sorted walk. This is exactly the class of bug
   that loses user drafts in production.
4. `EditDocument` snapshotted state *after* mutating, so undo restored the new
   value. Snapshots are now taken before each edit.
5. `TabChannel` created a real `BroadcastChannel` when explicitly passed `null`,
   keeping the process alive in tests. Explicit `null` now disables it.

## 5. Remaining blockers (verbatim, not softened)

1. **No browser verification.** `index.html` was not rendered in a real browser
   here. (DOM behaviour is now covered by jsdom integration tests — real elements,
   real events, real `localStorage` — but jsdom has no layout, compositor or
   frame timing.) The runtime is exercised in Node against pure cores; the DOM adapter is
   guarded but unproven on-device. Commands to close this:
   ```bash
   npx serve .            # or python -m http.server 8080
   # open http://localhost:8080, then in the console:
   #   CrushX.diagnostics()          -> env, quality, overlays, state, aura
   #   CrushX.showHud()              -> tier, fps, dropped ratio, revisions
   #   CrushX.openHelp('how do i post')
   ```
2. **No APK, no Capacitor sync, no Gradle build.** None of that exists in this
   repository: there is no Capacitor config, no `android/` directory, no Gradle
   wrapper, and no `package.json` app shell to sync. Generating one would be a new
   product decision, not a migration — and the resulting APK would be unverified
   because no device is attached. Do not describe this repo as buildable to an APK
   until that project exists.
3. **No emulator, no physical OnePlus 9 Pro LE2121.** Startup, input latency,
   frame timing, CPU/GPU/memory, thermal and battery measurements on-device are
   **not measured**. The only numbers that exist are the V8 microbenchmarks above.
4. **Thermal state is not accessible to the web platform.** `env.thermalState` is
   `unknown` by design; `PerformanceGovernor.updateBridgeState({ thermal })` is the
   integration point for a native bridge that does not exist yet. Battery level and
   charging do come from the real `navigator.getBattery()` API when available.
5. **GPU/graphics section (§5) is not implemented.** No WebGL2/WebGPU context, no
   shader cache, no HDR pipeline, no texture budgeting beyond tokens. Implementing
   it without a GPU to verify on would produce untested code — declined deliberately.
6. **Full visual restyle (§11) is partial.** Tokens and glass tiers exist and are
   applied, but the app still carries 23 arbitrary Tailwind sizes and 9 hard-coded
   hex colours. A screen-by-screen restyle is the next visual task.
7. **`media.js` has no renderer.** It produces deterministic plans and parity
   checks; nothing decodes, composites or exports media in this repo. The Create
   flow still uploads the original file to S3.
8. **AURA-X endpoint is unset.** `web/crushx.js` reads
   `window.CRUSHX_AURA_BASE_URL`; with it unset the client reports `offline` and the
   help panel only describes the app's own screens. It never fabricates answers.

## 6. What changed in the existing app (additive only)

```html
<link rel="stylesheet" href="web/tokens.css" />          <!-- additive styles -->
<div id="app" … tabindex="-1" role="application" aria-label="Crush.X">  <!-- skip target -->
<script type="module" src="web/crushx.js"></script>      <!-- runtime, guarded -->
```

No render function, storage key, auth flow or upload path was modified. The
auth overlay and confirmation modal are **observed** through a MutationObserver on
their `class` attribute: their original show/hide code still owns visibility, and
the coordinator only adds Back handling, scroll lock, focus and stacking. If
`crushx.js` fails to load, the app behaves exactly as before.

## 7. Reproduce everything in this report

```bash
npm test                 # 62 runtime tests
npm run check            # syntax + import + wiring check
npm run inventory        # reports/UI_INVENTORY.md, artifacts/ui/inventory.json
npm run bench            # reports/UI_BENCHMARKS.md, artifacts/ui/bench.json
PYTHONPATH=$PWD .venv/bin/python -m pytest tests/ -q   # 116 backend tests
```

## 8. Qualification

```
production_qualified : false     (no browser/device verification)
execution_authorized : false     (unchanged from R166; ties to AURA-X gates)
auto_promote         : false
```

The runtime is genuinely implemented and genuinely tested at the unit level, and
exactly that much is claimed. Baseline identity and the production integration
record are in `reports/SOURCE_IDENTITY.md` and `reports/PRODUCTION_BASELINE.md`. The parts of the directive that require a browser, a
GPU, an Android project or a phone are listed as blockers above rather than
reported as done.
