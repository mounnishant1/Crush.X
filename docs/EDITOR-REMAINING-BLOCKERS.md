# CrushX Editor X — Remaining Blockers

Ordered by impact. Each entry: exact blocker → what it prevents → what unblocks it.

## External (cannot be resolved inside this sandbox)

1. **No Android build toolchain** (SDK/JDK/Gradle/NDK on Windows workstation)
   → prevents: native compile, APK, MediaCodec hardware encode, device QA (25-step plan).
   → unblock: run continuation commands from `EDITOR-DELIVERY.md` §5 on the workstation.
2. **No physical device** (OnePlus 9 Pro LE2121)
   → prevents: gesture/frame-pacing/thermal/battery claims, camera→editor parity, A/V sync
   measurement, any "production qualified" marking.
   → unblock: ADB connect + execute the QA plan.
3. **No WebCodecs/GPU runtime in CI or sandbox**
   → prevents: real H.264/HEVC/AV1/VP9 video export execution and decode verification.
   → unblock: browser-based export E2E on a WebCodecs-capable runner, or native encoder
   behind the existing executor (adapters are injectable).
4. **No qualified ASR/translation/segmentation models** (and R166-G/R168-E evaluation
   evidence not located in repo/branches)
   → prevents: real captions, translations, background removal results.
   → unblock: supply model bundles + accuracy evaluations on approved data; register
   providers with `qualification: 'qualified'` (interfaces already enforced).
5. **No authorized sync backend / publish endpoints**
   → prevents: cross-device SYNC transport, real publishing uploads.
   → unblock: user authorization + backend provision; schema/op layer ready.
6. **FFmpeg license sign-off missing**
   → prevents: FFmpeg-based encode adoption.
   → unblock: recorded LGPL/GPL-compatible licensing decision.
7. **Unity license/editor unavailable here**
   → prevents: Unity compile verification of any Lens/Avatar interplay with Editor X
   (none modified — preserved as-is).

## Internal (tracked, not blocking current suites)

8. **Rich text/sticker/adjust UI panels** — engines are complete; the shell exposes
   basic text/adjust tools; full visual designers (curved-text editor, curve graph,
   HSL wheels) are UI work queued for the next UI pass.
9. **Video export E2E test** — executor tested with injected adapters; needs a capable
   runtime to wire the WebCodecs adapter end-to-end.
10. **Proxy media & render-graph GPU pooling** — pending GPU runtime (blocker 3).
11. **SYNC conflict UI** — pending backend (blocker 5).
12. **encrypted draft-at-rest** — pending security design review (documented in
    `EDITOR-SECURITY-REPORT.md` §4).

## Unverified historical claims (do NOT treat as existing)

- `KB-31` deterministic export — not found in tree or any of 110 remote branches.
- `R18/R19` regression evidence — not found; recorded in `EDITOR-REGRESSION-RESULTS.json`.
- `SYNC infrastructure` — not found; honest baseline recorded.
- `35 agents / 86 capabilities / 20 engines` — not found; AURA-X rebuilt honestly as a
  capability-gated deterministic engine (`aura.cjs`).
