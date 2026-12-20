# Crush.X screen, overlay and capability inventory

Generated: 2026-12-20T12:42:31.292Z

Produced by `npm run inventory` from the real `index.html` and registry files.

## Application surface

| property | value |
|---|---|
| source | `index.html` (45459 bytes) |
| state key | `crushx_single_file_state` |
| screens (tabs) | `home` (Home), `messages` (Messages), `create` (Create), `discover` (Discover), `reels` (Reels), `profile` (Profile) |
| renderers | `renderHome`, `renderDiscover`, `renderCreate`, `renderReels`, `renderMessages`, `renderProfile`, `renderApp` |
| element ids | 25 |
| functions | 29 |
| inline `style=` attributes | 0 |
| arbitrary Tailwind sizes | 23 |
| z-index literals | 60 |
| hard-coded hex colours | 9 |

## Overlays and modals

| id | fixed | z-index | backdrop blur | hidden by default | role | aria-modal |
|---|---|---|---|---|---|---|
| `authOverlay` | true | - | true | false | - | false |
| `confirmationModal` | true | 60 | true | true | - | false |

## Runtime modules

Loaded by the app: **yes**

| module | purpose |
|---|---|
| `web/runtime/aura.js` | AURA-X client with policy enforcement and offline honesty |
| `web/runtime/env.js` | device/adaptation snapshot and quality tiers |
| `web/runtime/gestures.js` | drag, edge-back, velocity, multi-touch arbitration |
| `web/runtime/media.js` | non-destructive edit document, render plan, preview/export parity |
| `web/runtime/motion.js` | spring physics, frame loop, frame-rate-independent motion |
| `web/runtime/overlays.js` | surface stack, focus trap, scroll lock, snapping, cancellation |
| `web/runtime/perf.js` | frame monitor, governor, priority scheduler, budgeted cache |
| `web/runtime/state.js` | versioned state, account isolation, drafts, stale-write rejection |
| `web/runtime/sync.js` | outbox, idempotency, backoff, cross-tab channel |
| `web/crushx.js` | integration adapter (observes app overlays, adds gestures, drafts, diagnostics) |
| `web/tokens.css` | design tokens, glass tiers, typography, accessibility states |

## Capability traceability

- registry capabilities: **86**
- evidence text present in `index.html`: **86** / 86
- evidence text missing: none
- strong form (named function / attribute / state field resolves): **86** / 86
- strong form unresolved: none

| capability | status | evidence | present | strong |
|---|---|---|---|---|
| `auth.confirm` | frontend_only | `index.html::function confirmAccount` | yes | yes |
| `auth.logout` | frontend_only | `index.html::function logout` | yes | yes |
| `auth.signin` | frontend_only | `index.html::function signIn` | yes | yes |
| `auth.signup` | frontend_only | `index.html::function signUp` | yes | yes |
| `avatar.speak` | unavailable | `aurax/pipeline/reasoning.py::def avatar_speak` | yes | yes |
| `capture.discard` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs::class CaptureManager` | yes | yes |
| `capture.save_photo` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs::SavePhoto` | yes | yes |
| `code.explain` | implemented | `aurax/pipeline/reasoning.py::def explain_code` | yes | yes |
| `creative.ideate` | implemented | `aurax/pipeline/reasoning.py::def ideate` | yes | yes |
| `creative.story` | implemented | `aurax/pipeline/reasoning.py::def story` | yes | yes |
| `discover.follow` | frontend_only | `index.html::data-follow-user` | yes | yes |
| `discover.search` | frontend_only | `index.html::state.searchQuery` | yes | yes |
| `exec.abstain` | implemented | `aurax/pipeline/execution.py::def abstain` | yes | yes |
| `exec.read` | implemented | `aurax/pipeline/execution.py::def read` | yes | yes |
| `exec.write` | implemented | `aurax/pipeline/execution.py::def write` | yes | yes |
| `feed.comment` | frontend_only | `index.html::data-comment-send` | yes | yes |
| `feed.like` | stub | `index.html::function renderHome` | yes | yes |
| `feed.read` | frontend_only | `index.html::function renderHome` | yes | yes |
| `intent.classify` | implemented | `aurax/pipeline/intent.py::def classify` | yes | yes |
| `intent.detect_injection` | implemented | `aurax/pipeline/intent.py::def detect_injection` | yes | yes |
| `intent.detect_language` | implemented | `aurax/pipeline/intent.py::def detect_language` | yes | yes |
| `intent.detect_multi_intent` | implemented | `aurax/pipeline/intent.py::def detect_multi_intent` | yes | yes |
| `intent.detect_unknown` | implemented | `aurax/pipeline/intent.py::def detect_unknown` | yes | yes |
| `intent.extract_entities` | implemented | `aurax/pipeline/intent.py::def extract_entities` | yes | yes |
| `lang.translate` | implemented | `aurax/pipeline/reasoning.py::def translate` | yes | yes |
| `lang.transliterate` | implemented | `aurax/pipeline/reasoning.py::def transliterate` | yes | yes |
| `lens.close` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/NativeLensUI.cs::class NativeLensUI` | yes | yes |
| `lens.favorite` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::ToggleFavorite` | yes | yes |
| `lens.open` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs::LensEngineBootstrap` | yes | yes |
| `lens.rank` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::Ranked` | yes | yes |
| `lens.record_usage` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::RecordUsage` | yes | yes |
| `lens.reset_prefs` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::Reset` | yes | yes |
| `lens.switch` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs::class LensCatalog` | yes | yes |
| `media.request_upload_url` | frontend_only | `index.html::/media/upload-url` | yes | yes |
| `media.select_file` | frontend_only | `index.html::id="mediaInput"` | yes | yes |
| `media.upload_object` | frontend_only | `index.html::async function uploadToS3` | yes | yes |
| `memory.context_window` | implemented | `aurax/pipeline/memory.py::def context_window` | yes | yes |
| `memory.correct` | implemented | `aurax/pipeline/memory.py::def correct` | yes | yes |
| `memory.delete` | implemented | `aurax/pipeline/memory.py::def delete` | yes | yes |
| `memory.recall` | implemented | `aurax/pipeline/memory.py::def recall` | yes | yes |
| `memory.set_consent` | implemented | `aurax/pipeline/memory.py::def set_consent` | yes | yes |
| `memory.store` | implemented | `aurax/pipeline/memory.py::def store` | yes | yes |
| `msg.draft_reply` | implemented | `aurax/integrations/crushx.py::def draft_reply` | yes | yes |
| `msg.read` | frontend_only | `index.html::function renderMessages` | yes | yes |
| `msg.send` | frontend_only | `index.html::function renderMessages` | yes | yes |
| `msg.summarize_thread` | implemented | `aurax/integrations/crushx.py::def summarize_thread` | yes | yes |
| `perm.audit_log` | implemented | `aurax/pipeline/permission.py::def audit_log` | yes | yes |
| `perm.check` | implemented | `aurax/pipeline/permission.py::def check` | yes | yes |
| `perm.classify_risk` | implemented | `aurax/pipeline/permission.py::def classify_risk` | yes | yes |
| `perm.require_consent` | implemented | `aurax/pipeline/permission.py::def require_consent` | yes | yes |
| `plan.create` | implemented | `aurax/pipeline/planner.py::def create` | yes | yes |
| `plan.decompose` | implemented | `aurax/pipeline/planner.py::def decompose` | yes | yes |
| `plan.estimate_cost` | implemented | `aurax/pipeline/planner.py::def estimate_cost` | yes | yes |
| `plan.parallelize` | implemented | `aurax/pipeline/planner.py::def parallelize` | yes | yes |
| `plan.revise` | implemented | `aurax/pipeline/planner.py::def revise` | yes | yes |
| `post.compose_caption` | frontend_only | `index.html::id="captionInput"` | yes | yes |
| `post.publish` | frontend_only | `index.html::state.reels.unshift` | yes | yes |
| `profile.read` | frontend_only | `index.html::function renderProfile` | yes | yes |
| `profile.update` | stub | `index.html::function renderProfile` | yes | yes |
| `reason.algebra` | implemented | `aurax/pipeline/reasoning.py::def algebra` | yes | yes |
| `reason.allocate` | implemented | `aurax/pipeline/reasoning.py::def allocate` | yes | yes |
| `reason.arithmetic` | implemented | `aurax/pipeline/reasoning.py::def arithmetic` | yes | yes |
| `reason.deduce` | implemented | `aurax/pipeline/reasoning.py::def deduce` | yes | yes |
| `reason.schedule` | implemented | `aurax/pipeline/reasoning.py::def schedule` | yes | yes |
| `reason.solve_constraints` | implemented | `aurax/pipeline/reasoning.py::def solve_constraints` | yes | yes |
| `rec.recommend` | implemented | `aurax/pipeline/reasoning.py::def recommend` | yes | yes |
| `reel.create` | frontend_only | `index.html::state.reels.unshift` | yes | yes |
| `reel.react` | stub | `index.html::function renderReels` | yes | yes |
| `reel.watch` | frontend_only | `index.html::function renderReels` | yes | yes |
| `research.gather` | implemented | `aurax/pipeline/reasoning.py::def gather` | yes | yes |
| `research.summarize` | implemented | `aurax/pipeline/reasoning.py::def summarize` | yes | yes |
| `research.verify_claim` | implemented | `aurax/pipeline/reasoning.py::def verify_claim` | yes | yes |
| `route.agent` | implemented | `aurax/router/predictor.py::def predict_agent` | yes | yes |
| `route.agent_explain` | implemented | `aurax/router/predictor.py::def explain_agent` | yes | yes |
| `route.agent_multilabel` | implemented | `aurax/router/predictor.py::def predict_agent_multilabel` | yes | yes |
| `route.capability` | implemented | `aurax/router/predictor.py::def predict_capability` | yes | yes |
| `route.confidence` | implemented | `aurax/router/predictor.py::def confidence` | yes | yes |
| `route.domain` | implemented | `aurax/router/predictor.py::def predict_domain` | yes | yes |
| `tracking.start_face` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Tracking/FaceTrackingManager.cs::class FaceTrackingManager` | yes | yes |
| `tracking.stop_face` | native_only | `UnityProjects/CrushXLensEngine/Assets/Scripts/Tracking/MockTrackingProvider.cs::class MockTrackingProvider` | yes | yes |
| `ui.toggle_theme` | frontend_only | `index.html::document.body.classList.toggle` | yes | yes |
| `verify.answer` | implemented | `aurax/pipeline/verification.py::def answer` | yes | yes |
| `verify.authz_scope` | implemented | `aurax/pipeline/verification.py::def authz_scope` | yes | yes |
| `verify.format` | implemented | `aurax/pipeline/verification.py::def format` | yes | yes |
| `verify.tool_choice` | implemented | `aurax/pipeline/verification.py::def tool_choice` | yes | yes |
| `video.edit_clip` | unavailable | `aurax/pipeline/reasoning.py::def edit_video` | yes | yes |
