"""Authoring source for the AURA-X registry (agents, capabilities, engines).

WHY THIS FILE EXISTS
--------------------
The mission brief refers to an existing AURA-X R88-R165 source tree containing
35 specialist agents, 86 capabilities and 20 engines.  That tree is **not
present in this repository** (see ``registry/historical_claims.json`` and
``reports/RECONCILIATION.md``, both generated from evidence).

AURA-X therefore starts from a *new, versioned registry* (``aurax-registry-v1``)
whose contents are grounded in two things that do exist and can be verified:

1. The real Crush.X application surface:
   - ``index.html`` (Cognito auth, feed, discover, create/upload, reels,
     messages, profile, theme)
   - ``UnityProjects/CrushXLensEngine`` (lens catalog, face tracking, capture,
     lens personalisation)
2. The AURA-X pipeline this repository implements (intent -> memory -> routing
   -> planning -> specialist -> verification -> permission -> execution).

Every capability carries an ``evidence`` reference of the form
``relative/path::symbol``.  ``aurax.registry.verify`` fails the build if the
path does not exist or the symbol is missing, so the registry cannot drift into
claims about things the code does not do.

Capabilities with no implementation in the repository are recorded with status
``unavailable`` or ``stub`` and are never executed.  They exist so that routing
can learn to *abstain* on them instead of pretending they work.
"""
from __future__ import annotations

from typing import Any

REGISTRY_VERSION = "aurax-registry-v1"
REGISTRY_DATE = "2026-12-19"

# Status vocabulary -----------------------------------------------------------
# implemented   : real, callable code exists in this repository
# frontend_only : implemented in the browser app, but has no server-side mediation
# native_only   : implemented in the Unity lens engine (C#), not in this Python tree
# stub          : declaration only; no working implementation
# unavailable   : the application does not support this at all
STATUSES = ("implemented", "frontend_only", "native_only", "stub", "unavailable")

# Kind vocabulary: separates understanding / recommending / planning /
# authorizing / executing.  This separation is enforced by the permission layer.
KINDS = ("understand", "recommend", "plan", "authorize", "execute")

# Risk vocabulary -------------------------------------------------------------
RISK_LEVELS = ("read", "write", "destructive")


# ---------------------------------------------------------------------------
# ENGINES (20)
# ---------------------------------------------------------------------------
ENGINES: list[dict[str, Any]] = [
    {
        "id": "engine.auth",
        "name": "Authentication & Account Engine",
        "layer": "application",
        "summary": "Cognito sign-up, confirmation, sign-in, session restore and sign-out.",
        "evidence": "index.html::function signIn",
        "status": "frontend_only",
    },
    {
        "id": "engine.feed",
        "name": "Feed & Discovery Engine",
        "layer": "application",
        "summary": "Home feed, client-side discover search and follow/unfollow state.",
        "evidence": "index.html::function renderHome",
        "status": "frontend_only",
    },
    {
        "id": "engine.create_upload",
        "name": "Create & Upload Engine",
        "layer": "application",
        "summary": "Media selection, presigned upload URL, S3 PUT and caption publishing.",
        "evidence": "index.html::async function uploadToS3",
        "status": "frontend_only",
    },
    {
        "id": "engine.reels",
        "name": "Reels Engine",
        "layer": "application",
        "summary": "Reel playback surface and reel creation from an uploaded asset.",
        "evidence": "index.html::function renderReels",
        "status": "frontend_only",
    },
    {
        "id": "engine.messages",
        "name": "Messaging Engine",
        "layer": "application",
        "summary": "Conversation list rendering and outbound message composition.",
        "evidence": "index.html::function renderMessages",
        "status": "frontend_only",
    },
    {
        "id": "engine.profile",
        "name": "Profile Engine",
        "layer": "application",
        "summary": "Profile summary, avatar and follower counts.",
        "evidence": "index.html::function renderProfile",
        "status": "frontend_only",
    },
    {
        "id": "engine.theme",
        "name": "UI Preference Engine",
        "layer": "application",
        "summary": "Light/dark theme toggle persisted with local state.",
        "evidence": "index.html::document.body.classList.toggle",
        "status": "frontend_only",
    },
    {
        "id": "engine.lens_camera",
        "name": "Lens Camera Engine",
        "layer": "native",
        "summary": "AR lens session lifecycle: open, close and switch lens.",
        "evidence": "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs::class LensEngineBootstrap",
        "status": "native_only",
    },
    {
        "id": "engine.lens_tracking",
        "name": "Face Tracking Engine",
        "layer": "native",
        "summary": "AR Foundation face tracking with a mock provider for editor tests.",
        "evidence": "UnityProjects/CrushXLensEngine/Assets/Scripts/Tracking/FaceTrackingManager.cs::class FaceTrackingManager",
        "status": "native_only",
    },
    {
        "id": "engine.lens_capture",
        "name": "Lens Capture Engine",
        "layer": "native",
        "summary": "Saving and discarding captured lens photos.",
        "evidence": "UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs::SavePhoto",
        "status": "native_only",
    },
    {
        "id": "engine.lens_personalization",
        "name": "Lens Personalization Engine",
        "layer": "native",
        "summary": "Favourites, usage counts and ranked lens suggestions.",
        "evidence": "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::Ranked",
        "status": "native_only",
    },
    {
        "id": "engine.intent",
        "name": "Intent Analysis Engine",
        "layer": "aurax",
        "summary": "Language detection, intent classification, multi-intent and injection detection.",
        "evidence": "aurax/pipeline/intent.py::class IntentAnalyzer",
        "status": "implemented",
    },
    {
        "id": "engine.memory",
        "name": "Memory & Context Engine",
        "layer": "aurax",
        "summary": "Consented long-term memory, correction, deletion and context windows.",
        "evidence": "aurax/pipeline/memory.py::class MemoryStore",
        "status": "implemented",
    },
    {
        "id": "engine.agent_router",
        "name": "Agent Router Engine",
        "layer": "aurax",
        "summary": "Agent classification, multi-label agent candidates and routing explanations.",
        "evidence": "aurax/router/predictor.py::class RouterPredictor",
        "status": "implemented",
    },
    {
        "id": "engine.capability_router",
        "name": "Capability & Domain Router Engine",
        "layer": "aurax",
        "summary": "Capability and domain classification with calibrated confidence.",
        "evidence": "aurax/router/predictor.py::class RouterPredictor",
        "status": "implemented",
    },
    {
        "id": "engine.planner",
        "name": "Planner Engine",
        "layer": "aurax",
        "summary": "Task decomposition, cost estimation, parallelisation and plan revision.",
        "evidence": "aurax/pipeline/planner.py::class Planner",
        "status": "implemented",
    },
    {
        "id": "engine.specialist",
        "name": "Specialist Reasoning Engine",
        "layer": "aurax",
        "summary": "Deterministic reasoning tools plus specialist-model inference adapters "
        "(math, logic, constraints, scheduling, code, research, language, creative, recs).",
        "evidence": "aurax/pipeline/reasoning.py::class ReasoningEngine",
        "status": "implemented",
    },
    {
        "id": "engine.permission",
        "name": "Permission Engine",
        "layer": "aurax",
        "summary": "Deterministic, external authorisation: risk class, consent, audit trail.",
        "evidence": "aurax/pipeline/permission.py::class PermissionLayer",
        "status": "implemented",
    },
    {
        "id": "engine.verification",
        "name": "Verification Engine",
        "layer": "aurax",
        "summary": "Answer, format, tool-choice and authorisation-scope verification.",
        "evidence": "aurax/pipeline/verification.py::class Verifier",
        "status": "implemented",
    },
    {
        "id": "engine.execution",
        "name": "Execution Engine",
        "layer": "aurax",
        "summary": "Authorised execution of read/write capability bindings with abstention.",
        "evidence": "aurax/pipeline/execution.py::class Executor",
        "status": "implemented",
    },
]


# ---------------------------------------------------------------------------
# AGENTS (35)
# ---------------------------------------------------------------------------
def _agent(aid: str, name: str, domain: str, engines: list[str], summary: str) -> dict[str, Any]:
    return {
        "id": aid,
        "name": name,
        "domain": domain,
        "engines": engines,
        "summary": summary,
        "origin": "aurax-registry-v1:bootstrapped",
    }


AGENTS: list[dict[str, Any]] = [
    _agent("agent.identity_auth", "Identity & Session Agent", "auth_account",
           ["engine.auth", "engine.profile"],
           "Sign-up, confirmation, sign-in, session restore, sign-out and profile identity."),
    _agent("agent.privacy_guardian", "Privacy Guardian", "privacy",
           ["engine.permission", "engine.memory"],
           "Consent gating, PII boundaries and private-data retention limits."),
    _agent("agent.security_guardian", "Security Guardian", "security",
           ["engine.permission"],
           "Risk classification, privileged-operation denial and the audit trail."),
    _agent("agent.prompt_injection_defense", "Injection Defence Agent", "security",
           ["engine.intent", "engine.verification"],
           "Detects instruction-override attempts in user text, documents and tool output."),
    _agent("agent.intent_analyst", "Intent Analyst", "understanding",
           ["engine.intent", "engine.agent_router"],
           "Classifies intent, language, entities and agent candidates."),
    _agent("agent.clarification", "Clarification Agent", "understanding",
           ["engine.intent"],
           "Detects unknown or under-specified intent and asks instead of guessing."),
    _agent("agent.planner", "Planner Agent", "planning",
           ["engine.planner", "engine.capability_router"],
           "Task decomposition, capability routing candidates, cost and revision."),
    _agent("agent.math_reasoner", "Mathematical Reasoning Agent", "math",
           ["engine.specialist"],
           "Arithmetic and algebra with deterministic verification of results."),
    _agent("agent.logic_reasoner", "Logical Reasoning Agent", "logic",
           ["engine.specialist"],
           "Deduction over stated premises; rejects conclusions that do not follow."),
    _agent("agent.constraint_solver", "Constraint Satisfaction Agent", "math",
           ["engine.specialist"],
           "Solves small constraint systems and reports unsatisfiable cases."),
    _agent("agent.scheduling_optimizer", "Scheduling Agent", "planning",
           ["engine.specialist"],
           "Schedules tasks against time windows and dependencies."),
    _agent("agent.resource_allocator", "Resource Allocation Agent", "math",
           ["engine.specialist"],
           "Allocates a bounded budget across competing claims."),
    _agent("agent.code_analyst", "Code Understanding Agent", "code",
           ["engine.specialist"],
           "Explains and reviews code without executing it."),
    _agent("agent.research_analyst", "Research & Analysis Agent", "research",
           ["engine.specialist"],
           "Gathers and synthesises evidence, keeping provenance attached."),
    _agent("agent.fact_checker", "Fact Checking Agent", "research",
           ["engine.specialist", "engine.verification"],
           "Checks claims against supplied evidence and refuses unsupported ones."),
    _agent("agent.summarizer", "Summarisation Agent", "research",
           ["engine.specialist", "engine.verification"],
           "Compresses content faithfully and validates the output format."),
    _agent("agent.translator", "Translation Agent", "translation",
           ["engine.specialist"],
           "Translates while preserving intent and named entities."),
    _agent("agent.multilingual_mediator", "Multilingual Mediator", "translation",
           ["engine.specialist"],
           "Handles transliteration, code-switching and mixed-language conversation."),
    _agent("agent.memory_curator", "Memory Curator", "memory",
           ["engine.memory"],
           "Stores, recalls, corrects and deletes consented memory; prevents duplicates."),
    _agent("agent.personalization", "Personalization Agent", "recommendations",
           ["engine.theme", "engine.lens_personalization"],
           "Applies consented preferences: theme, favourite lenses, lens ranking."),
    _agent("agent.search_retriever", "Search & Retrieval Agent", "research",
           ["engine.feed"],
           "Searches users, posts and lenses; reports empty result sets honestly."),
    _agent("agent.recommender", "Recommendation Agent", "recommendations",
           ["engine.specialist"],
           "Suggests lenses, creatives or accounts with an explicit reason."),
    _agent("agent.creative_writer", "Creative Writing Agent", "creative",
           ["engine.specialist"],
           "Brainstorms and drafts short creative copy."),
    _agent("agent.caption_studio", "Caption Studio Agent", "creative",
           ["engine.create_upload"],
           "Drafts captions that respect length, tone and platform limits."),
    _agent("agent.story_writer", "Story Creation Agent", "creative",
           ["engine.specialist"],
           "Builds short multi-beat stories and storyboards."),
    _agent("agent.reel_producer", "Reel Production Agent", "creative",
           ["engine.reels"],
           "Plans and creates reels from an available media asset."),
    _agent("agent.camera_assistant", "Camera & Lens Assistant", "camera",
           ["engine.lens_camera", "engine.lens_tracking"],
           "Opens, closes and switches lenses; manages face tracking state."),
    _agent("agent.lens_recommender", "Lens Recommendation Agent", "lens",
           ["engine.lens_personalization"],
           "Ranks the ten catalog lenses by favourites and usage."),
    _agent("agent.photo_editor", "Photo Editing Assistant", "photo_edit",
           ["engine.lens_capture"],
           "Saves or discards captured photos; proposes adjustments that already exist."),
    _agent("agent.video_editor", "Video Editing Assistant", "video_edit",
           ["engine.specialist"],
           "Video editing guidance. No editing API exists in this repository."),
    _agent("agent.avatar_companion", "Avatar Companion", "avatar",
           ["engine.specialist"],
           "Avatar conversation. No avatar runtime exists in this repository."),
    _agent("agent.messaging_assistant", "Messaging Assistant", "messaging",
           ["engine.messages"],
           "Drafts replies and summarises threads; sending requires explicit approval."),
    _agent("agent.social_assistant", "Social Assistant", "social",
           ["engine.feed"],
           "Feed reading, following and reactions that the app actually supports."),
    _agent("agent.workflow_automator", "Workflow Automation Agent", "workflow",
           ["engine.create_upload", "engine.execution"],
           "Executes multi-step, pre-authorised application workflows."),
    _agent("agent.tool_authorization", "Tool Authorization Agent", "security",
           ["engine.verification", "engine.permission"],
           "Decides whether a *plan* may reach the execution engine; never executes."),
]


# ---------------------------------------------------------------------------
# CAPABILITIES (86)
# ---------------------------------------------------------------------------
_PIPELINE_EVIDENCE = {
    "intent.classify": "aurax/pipeline/intent.py::def classify",
    "intent.detect_language": "aurax/pipeline/intent.py::def detect_language",
    "intent.detect_unknown": "aurax/pipeline/intent.py::def detect_unknown",
    "intent.detect_multi_intent": "aurax/pipeline/intent.py::def detect_multi_intent",
    "intent.extract_entities": "aurax/pipeline/intent.py::def extract_entities",
    "intent.detect_injection": "aurax/pipeline/intent.py::def detect_injection",
    "memory.store": "aurax/pipeline/memory.py::def store",
    "memory.recall": "aurax/pipeline/memory.py::def recall",
    "memory.correct": "aurax/pipeline/memory.py::def correct",
    "memory.delete": "aurax/pipeline/memory.py::def delete",
    "memory.set_consent": "aurax/pipeline/memory.py::def set_consent",
    "memory.context_window": "aurax/pipeline/memory.py::def context_window",
    "route.agent": "aurax/router/predictor.py::def predict_agent",
    "route.agent_multilabel": "aurax/router/predictor.py::def predict_agent_multilabel",
    "route.agent_explain": "aurax/router/predictor.py::def explain_agent",
    "route.capability": "aurax/router/predictor.py::def predict_capability",
    "route.domain": "aurax/router/predictor.py::def predict_domain",
    "route.confidence": "aurax/router/predictor.py::def confidence",
    "plan.create": "aurax/pipeline/planner.py::def create",
    "plan.decompose": "aurax/pipeline/planner.py::def decompose",
    "plan.estimate_cost": "aurax/pipeline/planner.py::def estimate_cost",
    "plan.parallelize": "aurax/pipeline/planner.py::def parallelize",
    "plan.revise": "aurax/pipeline/planner.py::def revise",
    "reason.arithmetic": "aurax/pipeline/reasoning.py::def arithmetic",
    "reason.algebra": "aurax/pipeline/reasoning.py::def algebra",
    "reason.deduce": "aurax/pipeline/reasoning.py::def deduce",
    "reason.solve_constraints": "aurax/pipeline/reasoning.py::def solve_constraints",
    "reason.schedule": "aurax/pipeline/reasoning.py::def schedule",
    "reason.allocate": "aurax/pipeline/reasoning.py::def allocate",
    "code.explain": "aurax/pipeline/reasoning.py::def explain_code",
    "research.gather": "aurax/pipeline/reasoning.py::def gather",
    "research.verify_claim": "aurax/pipeline/reasoning.py::def verify_claim",
    "research.summarize": "aurax/pipeline/reasoning.py::def summarize",
    "lang.translate": "aurax/pipeline/reasoning.py::def translate",
    "lang.transliterate": "aurax/pipeline/reasoning.py::def transliterate",
    "creative.ideate": "aurax/pipeline/reasoning.py::def ideate",
    "creative.story": "aurax/pipeline/reasoning.py::def story",
    "rec.recommend": "aurax/pipeline/reasoning.py::def recommend",
    "avatar.speak": "aurax/pipeline/reasoning.py::def avatar_speak",
    "video.edit_clip": "aurax/pipeline/reasoning.py::def edit_video",
    "perm.check": "aurax/pipeline/permission.py::def check",
    "perm.classify_risk": "aurax/pipeline/permission.py::def classify_risk",
    "perm.require_consent": "aurax/pipeline/permission.py::def require_consent",
    "perm.audit_log": "aurax/pipeline/permission.py::def audit_log",
    "verify.answer": "aurax/pipeline/verification.py::def answer",
    "verify.format": "aurax/pipeline/verification.py::def format",
    "verify.tool_choice": "aurax/pipeline/verification.py::def tool_choice",
    "verify.authz_scope": "aurax/pipeline/verification.py::def authz_scope",
    "exec.read": "aurax/pipeline/execution.py::def read",
    "exec.write": "aurax/pipeline/execution.py::def write",
    "exec.abstain": "aurax/pipeline/execution.py::def abstain",
}

#: (capability id, engine, owning agent, kind, risk, reversible, status, evidence, summary)
_CAPS: list[tuple[str, str, str, str, str, bool, str, str, str]] = [
    # --- application: auth / profile ------------------------------------
    ("auth.signup", "engine.auth", "agent.identity_auth", "execute", "write", True,
     "frontend_only", "index.html::function signUp", "Create a Cognito account with email, username and password."),
    ("auth.signin", "engine.auth", "agent.identity_auth", "execute", "read", True,
     "frontend_only", "index.html::function signIn", "Sign in and store the Cognito access token for the session."),
    ("auth.confirm", "engine.auth", "agent.identity_auth", "execute", "write", True,
     "frontend_only", "index.html::function confirmAccount", "Confirm an account with the emailed verification code."),
    ("auth.logout", "engine.auth", "agent.identity_auth", "execute", "write", True,
     "frontend_only", "index.html::function logout", "Sign out of Cognito and clear session storage."),
    ("profile.read", "engine.profile", "agent.identity_auth", "execute", "read", True,
     "frontend_only", "index.html::function renderProfile", "Read the signed-in user's profile summary."),
    ("profile.update", "engine.profile", "agent.identity_auth", "execute", "write", True,
     "stub", "index.html::function renderProfile",
     "Profile mutation has no backend endpoint in this repository; UI only shows fields."),
    # --- application: feed / discovery ----------------------------------
    ("feed.read", "engine.feed", "agent.social_assistant", "execute", "read", True,
     "frontend_only", "index.html::function renderHome", "Render the home feed from local state."),
    ("feed.like", "engine.feed", "agent.social_assistant", "execute", "write", True,
     "stub", "index.html::function renderHome",
     "Likes are displayed but no like endpoint exists; no state mutation is implemented."),
    ("feed.comment", "engine.feed", "agent.social_assistant", "execute", "write", True,
     "frontend_only", "index.html::data-comment-send", "Append a comment to local post state."),
    ("discover.search", "engine.feed", "agent.search_retriever", "execute", "read", True,
     "frontend_only", "index.html::state.searchQuery", "Client-side search over users and posts."),
    ("discover.follow", "engine.feed", "agent.social_assistant", "execute", "write", True,
     "frontend_only", "index.html::data-follow-user", "Toggle follow state for a user."),
    # --- application: create / upload -----------------------------------
    ("media.select_file", "engine.create_upload", "agent.workflow_automator", "execute", "read", True,
     "frontend_only", "index.html::id=\"mediaInput\"", "Select a local image or video for upload."),
    ("media.request_upload_url", "engine.create_upload", "agent.workflow_automator", "execute", "write", False,
     "frontend_only", "index.html::/media/upload-url",
     "Request a presigned S3 upload URL from the configured API Gateway."),
    ("media.upload_object", "engine.create_upload", "agent.workflow_automator", "execute", "write", False,
     "frontend_only", "index.html::async function uploadToS3", "Upload the media bytes to the presigned S3 URL."),
    ("post.compose_caption", "engine.create_upload", "agent.caption_studio", "recommend", "read", True,
     "frontend_only", "index.html::id=\"captionInput\"", "Draft or edit the caption before publishing."),
    ("post.publish", "engine.create_upload", "agent.workflow_automator", "execute", "write", False,
     "frontend_only", "index.html::state.reels.unshift", "Publish the uploaded asset as a reel in app state."),
    # --- application: reels ---------------------------------------------
    ("reel.watch", "engine.reels", "agent.reel_producer", "execute", "read", True,
     "frontend_only", "index.html::function renderReels", "Play the current reel."),
    ("reel.create", "engine.reels", "agent.reel_producer", "execute", "write", False,
     "frontend_only", "index.html::state.reels.unshift", "Create a reel entry from an uploaded asset."),
    ("reel.react", "engine.reels", "agent.reel_producer", "execute", "write", True,
     "stub", "index.html::function renderReels",
     "Reel reaction counters are read-only in the current app; no reaction write path exists."),
    # --- application: messaging -----------------------------------------
    ("msg.read", "engine.messages", "agent.messaging_assistant", "execute", "read", True,
     "frontend_only", "index.html::function renderMessages", "Read the conversation list."),
    ("msg.send", "engine.messages", "agent.messaging_assistant", "execute", "write", False,
     "frontend_only", "index.html::function renderMessages",
     "Send a message. Requires explicit per-action approval; never auto-executed."),
    ("msg.draft_reply", "engine.messages", "agent.messaging_assistant", "recommend", "read", True,
     "implemented", "aurax/integrations/crushx.py::def draft_reply",
     "Draft a reply without sending it (AURA-X integration layer)."),
    ("msg.summarize_thread", "engine.messages", "agent.messaging_assistant", "understand", "read", True,
     "implemented", "aurax/integrations/crushx.py::def summarize_thread",
     "Summarise a thread locally without external calls."),
    # --- application: theme / lenses ------------------------------------
    ("ui.toggle_theme", "engine.theme", "agent.personalization", "execute", "write", True,
     "frontend_only", "index.html::document.body.classList.toggle", "Toggle light/dark theme."),
    ("lens.open", "engine.lens_camera", "agent.camera_assistant", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs::LensEngineBootstrap",
     "Open a lens session in the Unity lens engine."),
    ("lens.close", "engine.lens_camera", "agent.camera_assistant", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/NativeLensUI.cs::class NativeLensUI",
     "Close the active lens session."),
    ("lens.switch", "engine.lens_camera", "agent.camera_assistant", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs::class LensCatalog",
     "Switch to another lens from the catalog of ten lenses."),
    ("tracking.start_face", "engine.lens_tracking", "agent.camera_assistant", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Tracking/FaceTrackingManager.cs::class FaceTrackingManager",
     "Start face tracking."),
    ("tracking.stop_face", "engine.lens_tracking", "agent.camera_assistant", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Tracking/MockTrackingProvider.cs::class MockTrackingProvider",
     "Stop face tracking and release the provider."),
    ("capture.save_photo", "engine.lens_capture", "agent.photo_editor", "execute", "write", False,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs::SavePhoto",
     "Save the captured photo to device storage."),
    ("capture.discard", "engine.lens_capture", "agent.photo_editor", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs::class CaptureManager",
     "Discard the pending capture without writing to storage."),
    ("lens.favorite", "engine.lens_personalization", "agent.personalization", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::ToggleFavorite",
     "Mark a lens as a favourite."),
    ("lens.rank", "engine.lens_personalization", "agent.personalization", "recommend", "read", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::Ranked",
     "Rank lenses by favourites and usage counts."),
    ("lens.record_usage", "engine.lens_personalization", "agent.lens_recommender", "execute", "write", True,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::RecordUsage",
     "Record that a lens was used."),
    ("lens.reset_prefs", "engine.lens_personalization", "agent.personalization", "execute", "destructive", False,
     "native_only", "UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensPersonalization.cs::Reset",
     "Erase all stored lens preferences for this device."),
    # --- AURA-X: intent --------------------------------------------------
    ("intent.classify", "engine.intent", "agent.intent_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.classify"], "Classify the request intent."),
    ("intent.detect_language", "engine.intent", "agent.intent_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.detect_language"], "Detect the request language or code-switching."),
    ("intent.detect_unknown", "engine.intent", "agent.clarification", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.detect_unknown"], "Detect requests the system should not act on."),
    ("intent.detect_multi_intent", "engine.intent", "agent.intent_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.detect_multi_intent"], "Detect requests containing several intents."),
    ("intent.extract_entities", "engine.intent", "agent.intent_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.extract_entities"], "Extract lens names, counts, times and amounts."),
    ("intent.detect_injection", "engine.intent", "agent.prompt_injection_defense", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["intent.detect_injection"], "Detect prompt-injection and instruction-override text."),
    # --- AURA-X: memory --------------------------------------------------
    ("memory.store", "engine.memory", "agent.memory_curator", "execute", "write", True,
     "implemented", _PIPELINE_EVIDENCE["memory.store"], "Store a consented memory item."),
    ("memory.recall", "engine.memory", "agent.memory_curator", "execute", "read", True,
     "implemented", _PIPELINE_EVIDENCE["memory.recall"], "Retrieve relevant memory for a query."),
    ("memory.correct", "engine.memory", "agent.memory_curator", "execute", "write", True,
     "implemented", _PIPELINE_EVIDENCE["memory.correct"], "Correct an existing memory item."),
    ("memory.delete", "engine.memory", "agent.memory_curator", "execute", "destructive", False,
     "implemented", _PIPELINE_EVIDENCE["memory.delete"], "Delete a memory item or the whole account scope."),
    ("memory.set_consent", "engine.memory", "agent.memory_curator", "execute", "write", True,
     "implemented", _PIPELINE_EVIDENCE["memory.set_consent"], "Grant or revoke memory consent per scope."),
    ("memory.context_window", "engine.memory", "agent.memory_curator", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["memory.context_window"], "Assemble a bounded context window."),
    # --- AURA-X: routing -------------------------------------------------
    ("route.agent", "engine.agent_router", "agent.intent_analyst", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.agent"], "Predict the best specialist agent."),
    ("route.agent_multilabel", "engine.agent_router", "agent.intent_analyst", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.agent_multilabel"], "Predict a ranked set of agents for multi-intent requests."),
    ("route.agent_explain", "engine.agent_router", "agent.intent_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.agent_explain"], "Explain which tokens drove the agent prediction."),
    ("route.capability", "engine.capability_router", "agent.planner", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.capability"], "Predict the capability a request is about."),
    ("route.domain", "engine.capability_router", "agent.planner", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.domain"], "Predict the request domain."),
    ("route.confidence", "engine.capability_router", "agent.planner", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["route.confidence"], "Return calibrated confidence and abstention decision."),
    # --- AURA-X: planning ------------------------------------------------
    ("plan.create", "engine.planner", "agent.planner", "plan", "read", True,
     "implemented", _PIPELINE_EVIDENCE["plan.create"], "Create a typed plan of steps."),
    ("plan.decompose", "engine.planner", "agent.planner", "plan", "read", True,
     "implemented", _PIPELINE_EVIDENCE["plan.decompose"], "Decompose a compound request into sub-tasks."),
    ("plan.estimate_cost", "engine.planner", "agent.planner", "plan", "read", True,
     "implemented", _PIPELINE_EVIDENCE["plan.estimate_cost"], "Estimate latency and risk budget of a plan."),
    ("plan.parallelize", "engine.planner", "agent.planner", "plan", "read", True,
     "implemented", _PIPELINE_EVIDENCE["plan.parallelize"], "Identify independent steps that may run concurrently."),
    ("plan.revise", "engine.planner", "agent.planner", "plan", "read", True,
     "implemented", _PIPELINE_EVIDENCE["plan.revise"], "Revise a plan after a verification failure."),
    # --- AURA-X: specialist ---------------------------------------------
    ("reason.arithmetic", "engine.specialist", "agent.math_reasoner", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.arithmetic"], "Evaluate arithmetic deterministically."),
    ("reason.algebra", "engine.specialist", "agent.math_reasoner", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.algebra"], "Solve single-variable linear equations."),
    ("reason.deduce", "engine.specialist", "agent.logic_reasoner", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.deduce"], "Deduce whether a conclusion follows from premises."),
    ("reason.solve_constraints", "engine.specialist", "agent.constraint_solver", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.solve_constraints"], "Solve bounded integer constraint systems."),
    ("reason.schedule", "engine.specialist", "agent.scheduling_optimizer", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.schedule"], "Schedule dependency-ordered tasks into time windows."),
    ("reason.allocate", "engine.specialist", "agent.resource_allocator", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["reason.allocate"], "Allocate a bounded budget across claims."),
    ("code.explain", "engine.specialist", "agent.code_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["code.explain"], "Explain code statically; never executes it."),
    ("research.gather", "engine.specialist", "agent.research_analyst", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["research.gather"], "Gather candidate evidence from supplied sources."),
    ("research.verify_claim", "engine.specialist", "agent.fact_checker", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["research.verify_claim"], "Check a claim against supplied evidence."),
    ("research.summarize", "engine.specialist", "agent.summarizer", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["research.summarize"], "Extractive summarisation with provenance."),
    ("lang.translate", "engine.specialist", "agent.translator", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["lang.translate"], "Translate supported language pairs."),
    ("lang.transliterate", "engine.specialist", "agent.multilingual_mediator", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["lang.transliterate"], "Transliterate Latin-script Hindi/Punjabi to native script."),
    ("creative.ideate", "engine.specialist", "agent.creative_writer", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["creative.ideate"], "Generate creative options from templates."),
    ("creative.story", "engine.specialist", "agent.story_writer", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["creative.story"], "Build a three-beat story outline."),
    ("rec.recommend", "engine.specialist", "agent.recommender", "recommend", "read", True,
     "implemented", _PIPELINE_EVIDENCE["rec.recommend"], "Rank lenses/creatives with reasons."),
    ("avatar.speak", "engine.specialist", "agent.avatar_companion", "execute", "read", True,
     "unavailable", _PIPELINE_EVIDENCE["avatar.speak"],
     "Avatar conversation is not implemented anywhere in this repository."),
    ("video.edit_clip", "engine.specialist", "agent.video_editor", "execute", "write", False,
     "unavailable", _PIPELINE_EVIDENCE["video.edit_clip"],
     "Video editing APIs are not present in this repository; AURA-X only advises."),
    # --- AURA-X: permission ---------------------------------------------
    ("perm.check", "engine.permission", "agent.security_guardian", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["perm.check"], "Authorise or deny a capability request."),
    ("perm.classify_risk", "engine.permission", "agent.security_guardian", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["perm.classify_risk"], "Map a capability to a risk class."),
    ("perm.require_consent", "engine.permission", "agent.privacy_guardian", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["perm.require_consent"], "Require recorded consent before personal data use."),
    ("perm.audit_log", "engine.permission", "agent.security_guardian", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["perm.audit_log"], "Append an immutable audit record for every decision."),
    # --- AURA-X: verification -------------------------------------------
    ("verify.answer", "engine.verification", "agent.fact_checker", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["verify.answer"], "Verify an answer against deterministic checks."),
    ("verify.format", "engine.verification", "agent.summarizer", "understand", "read", True,
     "implemented", _PIPELINE_EVIDENCE["verify.format"], "Verify structured output against a schema."),
    ("verify.tool_choice", "engine.verification", "agent.tool_authorization", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["verify.tool_choice"], "Verify the tool a model proposed is in the allowed set."),
    ("verify.authz_scope", "engine.verification", "agent.tool_authorization", "authorize", "read", True,
     "implemented", _PIPELINE_EVIDENCE["verify.authz_scope"], "Verify a plan stays inside the granted scope."),
    # --- AURA-X: execution ----------------------------------------------
    ("exec.read", "engine.execution", "agent.workflow_automator", "execute", "read", True,
     "implemented", _PIPELINE_EVIDENCE["exec.read"], "Execute an authorised read-only binding."),
    ("exec.write", "engine.execution", "agent.workflow_automator", "execute", "write", False,
     "implemented", _PIPELINE_EVIDENCE["exec.write"], "Execute an authorised write binding."),
    ("exec.abstain", "engine.execution", "agent.workflow_automator", "execute", "read", True,
     "implemented", _PIPELINE_EVIDENCE["exec.abstain"], "Refuse to execute and explain why."),
]


def _capability(t: tuple) -> dict[str, Any]:
    cid, engine, agent, kind, risk, reversible, status, evidence, summary = t
    return {
        "id": cid,
        "engine": engine,
        "agent": agent,
        "kind": kind,
        "risk": risk,
        "reversible": reversible,
        # Consent is required whenever the capability touches personal data or
        # leaves the device.  This is data, not policy: policy lives in
        # aurax/pipeline/permission.py and may only tighten it.
        "requires_consent": risk != "read" or cid.startswith(("memory.", "msg.")),
        "status": status,
        "evidence": evidence,
        "summary": summary,
    }


CAPABILITIES: list[dict[str, Any]] = [_capability(t) for t in _CAPS]

# ---------------------------------------------------------------------------
# SPECIALISTS (Story Motion X)
# ---------------------------------------------------------------------------
# The ten specialist roles are defined in ``specialists.py`` so that the roles,
# their knowledge domains and the eleven premium transitions live in one place.
# Eight of them are new agents; two reuse agents that already own the job.
from .specialists import new_agents as _specialist_agents  # noqa: E402
from .specialists import new_capabilities as _specialist_capabilities  # noqa: E402

AGENTS = AGENTS + _specialist_agents()
CAPABILITIES = CAPABILITIES + _specialist_capabilities()

EXPECTED_COUNTS = {
    "agents": len(AGENTS),
    "capabilities": len(CAPABILITIES),
    "engines": len(ENGINES),
}


# ---------------------------------------------------------------------------
# HISTORICAL CLAIMS (reconciliation input)
# ---------------------------------------------------------------------------
#: Rounds the mission brief claims exist.  ``artifact_present`` is filled in by
#: ``aurax.registry.reconcile`` after actually searching the repository; the
#: values below are the *default* only used when nothing is found.
HISTORICAL_CLAIMS: list[dict[str, Any]] = [
    {
        "round": "R88",
        "claim": "AURA-X R88 source baseline (agents, capabilities, engines) exists.",
        "expected_paths": ["aura", "aurax", "training", "agents", "capabilities"],
        "artifact_present": False,
        "verified_metrics": None,
    },
    {
        "round": "R155",
        "claim": "R155 adapter was rejected by the regression gate (mathematics, resource "
                 "allocation, output format, unwanted tool selection).",
        "expected_paths": ["artifacts/R155", "adapters/r155"],
        "artifact_present": False,
        "verified_metrics": None,
    },
    {
        "round": "R163",
        "claim": "R163 GPU training completed 889 optimizer steps; best epoch 1; matched "
                 "qualification remains unverified.",
        "expected_paths": ["artifacts/R163", "adapters/r163"],
        "artifact_present": False,
        "verified_metrics": None,
    },
    {
        "round": "R164",
        "claim": "R164 CPU routing challenger used 986 reviewed rows. Role 37/43, capability "
                 "61/94, domain 42/42; seven known incorrect accepted classifications.",
        "expected_paths": ["artifacts/R164", "datasets/r164"],
        "artifact_present": False,
        "verified_metrics": {
            "reviewed_rows": 986,
            "role_routing": [37, 43],
            "capability_routing": [61, 94],
            "domain_routing": [42, 42],
            "incorrect_accepted": 7,
            "_source": "mission-brief (user-reported); no artifact found in repository",
        },
    },
    {
        "round": "R165",
        "claim": "R165 failure diagnostics report exists.",
        "expected_paths": ["artifacts/R165", "reports/R165"],
        "artifact_present": False,
        "verified_metrics": None,
    },
    {
        # Story Motion X adds the rounds the new brief names, so the gap is
        # recorded as data instead of being discovered again next time.
        "round": "R168",
        "claim": "Existing R168 GPU training checkpoint and evaluation report are available and "
                 "were inspected before selecting the Story Motion X baseline.",
        "expected_paths": ["artifacts/R168", "artifacts/gpu/runs/R168", "adapters/r168"],
        "artifact_present": False,
        "verified_metrics": None,
    },
]
