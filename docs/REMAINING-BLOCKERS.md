# Remaining Blockers & Pending Work

Generated 2026-12-19 · Branch `arena/2ae4757b-crush-x` · PR #102

## External blockers (cannot be resolved in this sandbox — require resources/authorization)

1. **Android device QA** — camera FPS, memory PSS, GPU frame time, battery drain, network
   recovery, on-device startup/navigation/reel-transition timing need an authorized device.
   Not measured; not claimed.
2. **Unity compilation & EditMode/PlayMode** — no Unity editor/license in sandbox or CI.
   C# sources are syntax-validated (tree-sitter, 24 files, 0 errors) and source-pinned
   (26 `test_unity_source` checks), but real Unity compilation is pending a licensed runner.
   Previously pinned Unity version: **6000.0.30f1** (never silently migrated).
3. **JVM/Gradle/APK assembly** — no JDK or Android SDK in the sandbox; CI has no Android
   toolchain either. Final APK withheld until these gates can run (mission policy).
4. **Local Playwright** — no browser binaries in the sandbox; browser suites run only in
   CI (all green). Do not attempt local browser runs.
5. **AURA-X model qualification** — R155–R165 models remain unqualified; promotion needs
   approved training/evaluation data (missing) and explicit authorization (withheld).
6. **Live identity provider verification** — auth-staging docs/tests are in-tree with
   sign-up closed; live Cognito verification needs AWS credentials and approved live
   testing (explicitly gated).
7. **Production AWS deploy & release signing** — withheld per standing authorization rule.
8. **AURA-X Python platform (`arena/7270e3f7`)** — disconnected: needs training data,
   datasets, and model registry decisions before any app wiring.

## Locally resolvable work remaining (not blockers of current gates; recorded honestly)

1. **Timeline precision / trim / split / multitrack export** — recording frame pacing,
   preview, and MediaStore gallery export exist; a multitrack timeline/trim/split editor
   UI does not exist yet.
2. **SYNC cross-device** — no sync client/server in source; needs a backend state service.
3. **WebSocket transport** — no WebSocket server or client exists; messaging and inbox are
   local-sample by design today.
4. **Real voice/video calls** — only a local live-gift sandbox exists; WebRTC signaling
   and media infrastructure are absent.
5. **Per-lens production tree** (`feature/crushx-per-lens-add-to-collection` remainder,
   78 files) — `LensCameraProductionUI` is a parallel replacement for canonical
   NativeLensUI; merge only via an explicit adoption decision, not by default. Its
   `test_lens_static.py` pins are deferred with a note in
   `.github/workflows/crushx-lens-source-qa.yml`.
6. **Unity phase1 editor/MediaPipe tooling** — partially ported (policy layer); editor
   setup utilities and `CrushXFaceLandmarkerBridge.java` await the MediaPipe runtime
   dependency decision.

## Verification status legend

- **Green:** all 13 CI checks on PR head; local node/python/highlights/source gates.
- **Blocked:** items 1–8 above (external).
- **Pending implementation:** items 1–6 above (scope, not breakage).
