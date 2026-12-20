# Production checkpoint R3 — real browser, graphics pipeline, media round trip

Date: 2026-12-19 (UTC) · Branch `arena/7270e3f7-crush-x` · production candidate PR #102 `f654fba`
Continues `081ebf2`, `5fe7fba`, `186cba9`. Integrated tree: PR #102 + 9 migrations + 14-module runtime.

**The browser blocker is resolved.** A real Chromium (158.0.8127.0) runs the production app,
the production's own 14 browser suites, a new 12-test real-browser suite, an 8-test
graphics/media suite, and a performance measurement. Nothing here is jsdom.

## Bundle and tree

| Thing | Value |
|---|---|
| Runtime bundle | 14 modules, 68 top-level names, 181,333 B, content version `bb91905a` |
| Runtime modules | motion, overlays, gestures, env, perf, state, sync, media, aura, adopt, avatarx, editing, graphics, crushx |
| Integrated tree | 824 files; `index.html` patched once, app modules migrated (9 rules / 8 files) |

## Verified in real Chromium

| Gate | Result | Artefact |
|---|---|---|
| Production browser suites (their own code) | **14/14 pass**, pristine tree also 14/14 | `artifacts/browser/browser-suites{,-pristine}.json` |
| Real-browser qualification (mine) | **15/15** | `tests/browser/real-browser.test.mjs` |
| Graphics + media (WebGL2, WebCodecs, worker canvas, colour, **MP4/H.264 + WebM/Opus export**) | **16/16** | `tests/browser/graphics-media.test.mjs` |
| Production app DOM (jsdom) | 13/13 | `npm run test:production` |
| Production regression (their 237 tests) | 236 pass / 0 fail / 1 skip | `artifacts/production/regression-migrated.json` |
| Unit + DOM tests (runtime, adopt, avatar, editing, graphics, concurrency, journal) | **156/156** | `npm test` |
| Python (AURA-X) | 116 pass | `.venv/bin/python -m pytest tests/` |
| Installer lifecycle | **9/9 stages**, reproducible | `npm run test:installer` → `artifacts/production/install-evidence.json` |

### What the real browser proved that jsdom could not

1. **Every tab renders** — 11 tabs clicked through the app's own handlers, each producing
   a live screen; no page errors.
2. **Touch works** — synthetic CDP touch swipes drive the app's horizontal navigation and
   the gesture state changes; a swipe back is recognised.
3. **Avatar Studio paints** — canvas readback shows >5% non-transparent coverage at real
   device pixel ratio; expressions and moods apply without throwing.
4. **Nested surfaces** — two open surfaces hold two ledger tokens; Escape closes the top
   one; focus lands inside it.
5. **Drafts survive a real reload** — and this test found a **data-loss bug**: the runtime
   envelope and the app's own state shared the key `crushx_single_file_state`, so the
   app's next save replaced the envelope and drafts vanished. The runtime now owns
   `crushx_runtime_state`; the app's key is never written. (jsdom could not catch this
   because it had no real reload.)
6. **Two-tab isolation** — account A's draft is visible from a second page, a third
   account sees nothing.
7. **Responsive** — 390×844, 768×1024, 1440×900: no horizontal overflow, runtime
   classifies each display.
8. **Accessibility** — skip link is the first focusable element, live region present,
   `lang` set, no icon button without an accessible name.
9. **Frame timing** — 60 fps, p50 16.7 ms, p95 16.7 ms, 0 dropped over 150 frames.
10. **Story Studio opens** from the real Create screen (`.story-studio`, real
    controls, real area).
11. **Media playback works** — a WAV generated in-page decodes to 0.5 s and the
    element's `currentTime` advances; the app's player enhancer class applies.
12. **The migrated drag layer works with a real finger** — a synthetic touch
    flick dismisses a heads-up banner through `CrushXRuntime.drag`.

### A migration regression the browser caught

The heads-up banner's original primitive dismissed on an **upward** flick
(`startY - endY > 35`). The migrated `CrushXRuntime.drag` helper only ever
dismissed on a **positive** delta, so the migration silently inverted the
gesture: banners could no longer be flicked up, and a downward drag dismissed
them instead. Fixed at the source:

- `drag()` now takes `dismissDirection: 'positive' | 'negative' | 'either'`,
  with velocity compared in the same sign as travel (default `'positive'` keeps
  sheet semantics).
- The migration rule emits `dismissDirection: 'negative'` for the banner and
  guards it with `mustContain`, so a future re-run cannot silently drop it.
- Five new unit tests (`tests/web/adopt.test.mjs`, 20 total) cover all three
  directions, velocity-only dismissal, and full listener teardown.

This is the argument for real-browser qualification in one defect: the jsdom
suite was green, and the gesture was inverted.

## Graphics and media (new)

`web/runtime/graphics.js` + `docs/GRAPHICS.md`:

- `GPUCompositor`: one WebGL2 context owner, shader cache, LRU texture pool, adaptive
  backing store, explicit context-loss recovery. Verified with a real loss/restore
  (`WEBGL_lose_context`): redraw works afterwards and programs are recompiled (≥2).
- `MediaEncoder`: **WebCodecs VP8 round trip** — 12 frames encoded, 12 decoded at
  160×284, timestamps verified within 40 ms of the expected 366.7 ms.
- `detectGraphicsCapabilities`: reports `WebKit WebGL`, max texture 8192, WebGPU present,
  WebCodecs present. It also exposed a trap now documented: on an opaque origin
  (`page.setContent`) `VideoEncoder` is `undefined`, so capability tests must run on a
  trusted origin or they lie.

Measured (container, 2 vCPU, **no GPU — SwiftShader**, headless Chromium):

```
runtime ready        313 ms
first contentful     204 ms
DOM content loaded   239 ms
frame pacing         60 fps, p50 16.7 ms, 0 dropped / 150
input latency        p50 32.4 ms (click + 2 frames)
GPU draws            9,677/s, 0.1 ms/draw @ 390×844
bundle               181,333 B
JS heap              10 MB of 2,089 MB
```

These are desktop software-rasteriser numbers. They are **not** device evidence.

## Defects found this round

1. **Draft data loss via a shared localStorage key** (above) — fixed, both keys tested.
2. **Bundler collision guard fired** on `fnv` (media.js vs graphics.js) — renamed to
   `shaderHash`; the guard exists precisely so this cannot become a silent shadow.
3. **Hardcoded module count** in a browser test rotted the moment the bundle grew —
   now read from `integration/bundle-manifest.json`.
4. **Unbounded GPU benchmark** hung for 400 s under SwiftShader — bounded by draw count
   and a hard timeout that records `measurement_timeout` instead of inventing a number.

## Multi-tab state: a real data-loss race, found and fixed

The two-document draft test failed intermittently (roughly 3 runs in 8) with
"the second tab lost alice's draft". Tracing every `localStorage.setItem` from
an init script across both pages showed why the *test* was wrong and why the
*store* was too weak:

1. **The test assumed synchronous cross-renderer localStorage.** Chromium
   propagates a write from one renderer to another asynchronously, so a second
   page that is already open can still read the pre-write value. The test now
   reloads the second document before reading - which is a stronger claim
   anyway (the draft survives a fresh document), and it is stable over six
   consecutive runs.
2. **The store's revision guard was too weak to be trusted.** It only merged
   when `remote.revision > local.revision`, so two tabs sitting at the same
   revision could overwrite each other. `save()` now compares the *serialised
   content* on disk against what this instance last wrote, merges on any foreign
   write, unions drafts and accounts (newer `savedAt` wins, ties go to the
   stored copy), records the conflict, and continues the revision from the newer
   side.
3. **Merging must not resurrect deleted drafts**, so discards now leave a
   bounded tombstone (`tombstones`, 50 entries) that a merge respects.

Covered by `tests/web/state-concurrency.test.mjs` (8 tests: stale write, equal
revision foreign write, tombstone, account union, corrupt remote, no-contention
path).

## Draft journaling (Phase 3, first real piece)

`DraftJournal` in `web/runtime/editing.js` records draft *steps*, not just the
latest value, so a killed tab or an Android process death costs one step instead
of the session:

- every entry carries an FNV-1a checksum over `{seq, at, kind, payload}`;
- on load, the first entry whose checksum does not verify ends the replay - the
  torn tail is dropped and **reported**, never replayed as content;
- sequences do not reset when the head is trimmed, and the journal is bounded
  (default 200, `maxEntries`);
- `compact()` writes a snapshot and re-sequences a tail, re-checksumming it so
  the compacted file still loads;
- a payload that cannot be serialised (circular, BigInt) is refused instead of
  corrupting the log; a quota failure keeps the in-memory journal usable.

Wired into the app, not just tested: `web/crushx.js` journals every Create draft
save (caption and media), reports a dropped tail at boot as
`journal_tail_dropped`, and reports `draft_recovered_from_journal` when a step
survives but the envelope lost the draft. `CrushX.diagnostics().journal` exposes
entries, last sequence, dropped count and kinds.

Covered by `tests/web/journal.test.mjs` (10) and a jsdom test that tampers with
the tail and reboots on seeded storage (dom 9/9).

## Cross-branch reconciliation (Phase 9, read-only)

`tools/branch-matrix.mjs` reads PR metadata only and writes
`reports/CROSS_BRANCH_MATRIX.md` + `artifacts/reconciliation/branch-matrix.json`:
82 open PRs, 1,055 brainstorming pairs that share files, and **27 PRs that touch
runtime-owned files** (index.html, the installed bundle, a runtime module or the
tokens). The check: **0 merges performed** — every one of those needs a
per-file decision, and the protected domains (camera, lens, avatar, AURA,
identity) need written authorisation before any merge.

## Still blocked, and what unblocks each

| Gap | Blocker | Unblocked by |
|---|---|---|
| Device frame timing, thermals, battery | no phone | OnePlus 9 Pro LE2121 + `docs/UNITY-BUILD.md` |
| APK | no Unity Editor / Android SDK | Windows workstation, existing guarded build script |
| Unity EditMode/PlayMode | same | `tools/run_unity_checks.ps1 -RunPlayMode` |
| Camera / Lens / AR behaviour | no camera in container | device pass; production suites already cover the mocks |
| Visual fidelity | Tailwind/lucide/Cognito CDN unreachable offline | run the browser suites on a networked machine |
| GPU skinning, WebGPU path, neural inference | software rasteriser only | RTX workstation / phone |
| AURA-X promotion | gates intentionally false | human qualification, unchanged |

## Reproduce

```bash
# tree
git archive refs/remotes/origin/pr102 | tar -x -C /tmp/prod4
node tools/migrate-modules.mjs --target /tmp/prod4
node tools/install-runtime.mjs --target /tmp/prod4

# browser provisioning (this sandbox)
node -e "require('@sparticuz/chromium').executablePath().then(console.log)"
node -e "const z=require('node:zlib'),f=require('node:fs');f.writeFileSync('/tmp/al2023.tar',z.brotliDecompressSync(f.readFileSync('node_modules/@sparticuz/chromium/bin/al2023.tar.br')))"
mkdir -p /tmp/chromium-libs && tar -xf /tmp/al2023.tar -C /tmp/chromium-libs

# evidence
node tools/browser/run-suites.mjs --target /tmp/prod4     # 14 production suites
npm run test:browser                                      # 20 real-browser tests
node tools/browser/perf.mjs --target /tmp/prod4           # measurements
node tools/installer-lifecycle.mjs --target /tmp/prod4    # 9/9 installer stages
npm run test:production                                   # 13 jsdom tests
npm test                                                  # 125 unit tests
```
