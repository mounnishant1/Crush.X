"""Specialist roles for Story Motion X.

The mission asks for ten specialist training targets and says, explicitly, to
*use existing agent roles where available instead of duplicating them*.  That
rule decides the shape of this module:

* **eight roles become new agents** because no existing agent owns the domain
  (there is no agent that owns "gesture arbitration" or "GPU resource leaks");
* **two roles are reused**, because the capability already exists and a second
  agent with the same job would split the label space for no gain:
  - *Regression Testing Agent* -> ``agent.code_analyst``
    (``code.explain`` — reading and reasoning about code is what a regression
    test author does before writing the test);
  - *Production Release Agent* -> ``agent.tool_authorization``
    (``verify.tool_choice`` / ``verify.authz_scope`` — a release decision is an
    authorisation decision, and the gates live in the same place).

Every new capability carries an ``evidence`` reference to code that exists in
this repository **right now**, and ``aurax.registry.verify`` re-checks it.  A
capability whose only implementation is browser code is labelled
``frontend_only``; one whose only implementation is Unity/Android is
``native_only``.  Neither label means "the backend can execute this" — that is
why they are not ``implemented``.

Nothing here trains anything.  ``training_status`` is ``not_trained`` for every
specialist until an adapter exists, is evaluated on held-out specialist tasks,
and passes the promotion gate.  Populating this table is not evidence of
capability; it is the definition of what would be measured.
"""
from __future__ import annotations

from typing import Any

SPECIALIST_VERSION = "aurax-specialists-v1"
SPECIALIST_DATE = "2026-12-20"

# ---------------------------------------------------------------------------
# The eleven premium transitions the mission names.
# ---------------------------------------------------------------------------
#: Each entry describes what the transition *is*, the failure that is usually
#: mistaken for a different bug, and the check that proves a fix.  Training rows
#: are generated from these fields, so a wrong entry here becomes wrong training
#: data - which is exactly why the fields are explicit rather than free text.
TRANSITIONS: tuple[dict[str, str], ...] = (
    {
        "id": "cube",
        "name": "Interactive 3D Cube",
        "math": "rotateY over a 90 degree step with perspective(p) on the parent; pointer delta maps to angle, angle snaps to the nearest face on release",
        "symptom": "faces pop instead of rotating when the user drags slowly",
        "cause": "the angle is driven by a velocity threshold instead of accumulated pointer delta, so slow drags never reach the threshold",
        "check": "drag 30 px in 40 steps and assert the rotation equals the accumulated delta, not 0 or 90",
    },
    {
        "id": "carousel3d",
        "name": "3D Carousel",
        "math": "each item sits on a circle of radius r: x = r*sin(theta_i), z = r*cos(theta_i), plus per-item counter-rotation and a depth-based scale",
        "symptom": "items bunch at the edges and become unclickable",
        "cause": "scale and z-index computed from the index rather than from the projected depth, so overlapping items keep equal stacking",
        "check": "assert hit-testing picks the item with the largest projected z at the pointer, and that scale is monotonic in depth",
    },
    {
        "id": "depth_zoom",
        "name": "Depth Zoom",
        "math": "translateZ from d0 to d1 with the parent perspective fixed, so apparent scale is p/(p+z)",
        "symptom": "the image visibly accelerates at the end",
        "cause": "easing applied to z while the visual scale is non-linear in z, which turns a linear curve into an ease-in",
        "check": "sample the projected scale at 5 points and compare against p/(p+z) rather than against a linear ramp",
    },
    {
        "id": "page_curl",
        "name": "Page Curl",
        "math": "piecewise gradient + clip-path approximating a cylinder; the curl radius must stay >= 1 px or the shader folds back on itself",
        "symptom": "a black seam appears along the fold on low-end GPUs",
        "cause": "the clip polygon self-intersects when the radius goes negative as the drag overshoots",
        "check": "drive the curl past 100 percent and assert the radius is clamped and no NaN reaches the transform",
    },
    {
        "id": "parallax",
        "name": "Cinematic Parallax",
        "math": "layer offset = scrollDelta * depthFactor, with depthFactor in [0, 1] and the total offset clamped to the layer bleed",
        "symptom": "background edges are exposed at the end of the scroll",
        "cause": "offset applied without accounting for the bleed margin the asset was cropped with",
        "check": "assert max |offset| <= bleed for every layer, computed from the asset's own dimensions",
    },
    {
        "id": "motion_blur",
        "name": "Motion Blur",
        "math": "directional blur whose length is velocity * shutter, sampled at a fixed number of taps to keep fill rate bounded",
        "symptom": "the screen becomes foggy when the device is idle",
        "cause": "velocity is derived from a stale sample and never decays to zero, so a blur kernel stays active",
        "check": "after 500 ms idle, assert the velocity is exactly 0 and the blur pass is skipped",
    },
    {
        "id": "portal",
        "name": "Portal",
        "math": "shared-element transition: the outgoing and incoming frames are matched by a rect transform, interpolated in screen space, then handed to the same overlay coordinator id",
        "symptom": "the overlay closes twice and the scroll lock is released on the wrong frame",
        "cause": "the shared element and the overlay mount allocate two different overlay ids, so one release closes the other's lock",
        "check": "assert a single overlay id across the whole transition and a scroll-lock depth of exactly 0 afterwards",
    },
    {
        "id": "shutter",
        "name": "3D Shutter",
        "math": "two half-plane panels rotating about a shared hinge, each with backface-visibility hidden",
        "symptom": "the back of a panel shows through mid-rotation",
        "cause": "backface-visibility applied to the child face rather than the panel, or a 180 degree rotation instead of two separate panels",
        "check": "at 50 percent progress, assert exactly one face of each panel is visible in the readback",
    },
    {
        "id": "liquid_morph",
        "name": "Liquid Morph",
        "math": "two SVG paths with equal command structure interpolated per command; mismatched command counts produce visible tearing",
        "symptom": "the morph jumps at 60 percent and then completes",
        "cause": "path command counts differ, so the interpolator reindexes mid-morph",
        "check": "assert both paths have identical command lists before interpolating, and refuse otherwise",
    },
    {
        "id": "split_reveal",
        "name": "Cinematic Split Reveal",
        "math": "clip-path inset for each half with a fixed split axis; halves must be exactly complementary (their insets sum to the viewport)",
        "symptom": "a one-pixel line of the old frame survives at the end",
        "cause": "half-pixel rounding of two independent insets leaves a gap",
        "check": "assert inset_a + inset_b == viewport width exactly after rounding, at every sampled progress",
    },
    {
        "id": "orbit3d",
        "name": "3D Orbit",
        "math": "camera orbit as a quaternion built from yaw and pitch, applied to the scene root, clamped in pitch and never composed from euler angles in an unfixed order",
        "symptom": "the scene rolls when the user drags diagonally",
        "cause": "yaw composed in the world frame after pitch, which introduces roll",
        "check": "drag diagonally and assert the camera's up vector stays parallel to world up within 1e-6",
    },
)

TRANSITION_IDS: tuple[str, ...] = tuple(t["id"] for t in TRANSITIONS)

# ---------------------------------------------------------------------------
# Technical knowledge domains, each pinned to a file that exists.
# ---------------------------------------------------------------------------
#: topic -> (specialist id, [evidence references])
KNOWLEDGE: dict[str, tuple[str, list[str]]] = {
    "spring_physics": ("spec.gesture_physics", [
        "web/runtime/motion.js::export class Spring",
        "web/runtime/motion.js::export const SPRINGS",
    ]),
    "perspective_matrices": ("spec.story_motion", [
        "web/runtime/motion.js::export const clamp",
    ]),
    "quaternion_math": ("spec.story_motion", [
        "web/runtime/avatarx.js::export function facingQuaternion",
        "web/runtime/avatarx.js::export function twoBoneIK",
    ]),
    "gpu_compositing": ("spec.graphics_gpu", [
        "web/runtime/graphics.js::export class GPUCompositor",
        "web/runtime/graphics.js::export async function probeExportTargets",
    ]),
    "frame_scheduling": ("spec.performance", [
        "web/runtime/perf.js::export class FrameMonitor",
        "web/runtime/perf.js::export class TaskScheduler",
    ]),
    "pointer_ownership": ("spec.gesture_physics", [
        "web/runtime/gestures.js::export class GestureArbiter",
        "web/runtime/gestures.js::export class VelocityTracker",
    ]),
    "react_lifecycle": ("spec.premium_interface", [
        "web/runtime/adopt.js::export class AdoptStorage",
    ]),
    "media_decode_sync": ("spec.media_playback", [
        "web/runtime/graphics.js::export class MediaExporter",
        "web/runtime/export-runner.js::export class ExportRunner",
    ]),
    # The full lens-engine project (with CrushXAndroidBuild.cs) lives in the
    # production tree, not in this repository. What is here is the native bridge,
    # so that is what the agents are allowed to cite.
    "android_webview": ("spec.android_native", [
        "UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/NativeLensLifecycle.cs::class NativeLensLifecycle",
        "UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/UnityLensReceiver.cs::class UnityLensReceiver",
    ]),
    "accessibility_reduced_motion": ("spec.premium_interface", [
        "web/runtime/env.js::export function applyEnvToDocument",
        "web/runtime/env.js::export function detectEnv",
    ]),
    "story_privacy_expiry": ("spec.story_integration", [
        "web/runtime/state.js::export function mergeEnvelopes",
        "web/runtime/sync.js::export class Outbox",
    ]),
    "overlay_ownership": ("spec.story_motion", [
        "web/runtime/overlays.js::export class OverlayCoordinator",
        "web/runtime/overlays.js::export class ScrollLedger",
    ]),
}

#: topic -> the instruction the specialist must be able to answer about it
KNOWLEDGE_QUESTION: dict[str, str] = {
    "spring_physics": "what damping, stiffness and mass do to settle time, and why a critically damped spring never overshoots",
    "perspective_matrices": "how perspective distance changes perceived depth and why transform order is not commutative",
    "quaternion_math": "why composing yaw after pitch in the world frame introduces roll, and how a quaternion avoids it",
    "gpu_compositing": "how blend state, effect passes and render targets compose, and where a texture leak hides",
    "frame_scheduling": "how a shared frame loop prevents two owners from fighting over requestAnimationFrame",
    "pointer_ownership": "how a gesture arbiter decides which handler keeps a pointer, and what happens when two claim it",
    "react_lifecycle": "why an effect that writes to storage on every render thrashes, and where cleanup must live",
    "media_decode_sync": "why an audio track with no frame yet is dropped by the recorder, and how to prove A/V sync",
    "android_webview": "what the WebView actually runs versus the Unity AR surface, and which one owns the camera",
    "accessibility_reduced_motion": "what must change when reduced motion is requested, and what must not",
    "story_privacy_expiry": "how expiry and account isolation are enforced without leaking another account's story",
    "overlay_ownership": "why nested overlays must share one scroll lock, and how a double release corrupts it",
}

# ---------------------------------------------------------------------------
# The ten specialists.
# ---------------------------------------------------------------------------
SPECIALISTS: tuple[dict[str, Any], ...] = (
    {
        "id": "spec.story_motion",
        "requested_as": "Story Motion Architecture Agent",
        "decision": "new",
        "agent": "agent.story_motion_architect",
        "domain": "story_motion",
        "capability": "motion.transition_design",
        "summary": (
            "Owns story transition architecture: which of the eleven premium transitions a "
            "surface can afford, how it composes with overlay ownership, and what evidence "
            "proves it runs."
        ),
        "knowledge": ["perspective_matrices", "quaternion_math", "overlay_ownership"],
        "status": "frontend_only",
        "evidence": "web/runtime/motion.js::export class Spring",
    },
    {
        "id": "spec.graphics_gpu",
        "requested_as": "3D Graphics and GPU Agent",
        "decision": "new",
        "agent": "agent.graphics_gpu",
        "domain": "graphics_gpu",
        "capability": "graphics.compositor_authoring",
        "summary": (
            "Owns the single compositor: render graphs, blend and effect passes, render "
            "targets, shader cache and the memory budget that refuses instead of crashing."
        ),
        "knowledge": ["gpu_compositing"],
        "status": "frontend_only",
        "evidence": "web/runtime/graphics.js::export class GPUCompositor",
    },
    {
        "id": "spec.gesture_physics",
        "requested_as": "Gesture and Physics Agent",
        "decision": "new",
        "agent": "agent.gesture_physics",
        "domain": "gesture_physics",
        "capability": "gesture.arbitration",
        "summary": (
            "Owns pointer ownership, velocity tracking, dismiss direction and spring "
            "continuity - the difference between a gesture that feels native and one that fights."
        ),
        "knowledge": ["spring_physics", "pointer_ownership"],
        "status": "frontend_only",
        "evidence": "web/runtime/gestures.js::export class GestureArbiter",
    },
    {
        "id": "spec.media_playback",
        "requested_as": "Media Playback Agent",
        "decision": "new",
        "agent": "agent.media_playback",
        "domain": "media_playback",
        "capability": "media.playback_ownership",
        "summary": (
            "Owns decode, playback synchronisation and export: one media owner per surface, "
            "and an honest report of what the container actually carries."
        ),
        "knowledge": ["media_decode_sync"],
        "status": "frontend_only",
        "evidence": "web/runtime/export-runner.js::export class ExportRunner",
    },
    {
        "id": "spec.story_integration",
        "requested_as": "Story and Highlights Integration Agent",
        "decision": "new",
        "agent": "agent.story_integration",
        "domain": "story_integration",
        "capability": "story.highlight_integration",
        "summary": (
            "Owns the seam between stories, highlights and accounts: expiry, tombstoning, "
            "cross-tab merge and the isolation rules that stop one account seeing another's story."
        ),
        "knowledge": ["story_privacy_expiry"],
        "status": "frontend_only",
        "evidence": "web/runtime/state.js::export function mergeEnvelopes",
    },
    {
        "id": "spec.premium_interface",
        "requested_as": "UI/UX Premium Design Agent",
        "decision": "new",
        "agent": "agent.premium_interface",
        "domain": "premium_interface",
        "capability": "interface.premium_surface",
        "summary": (
            "Owns edge-to-edge surfaces, safe areas, keyboard-aware layout, adaptive refresh "
            "and the reduced-motion contract across every screen."
        ),
        "knowledge": ["react_lifecycle", "accessibility_reduced_motion"],
        "status": "frontend_only",
        "evidence": "web/runtime/env.js::export function applyEnvToDocument",
    },
    {
        "id": "spec.performance",
        "requested_as": "Performance Optimization Agent",
        "decision": "new",
        "agent": "agent.performance_optimizer",
        "domain": "performance",
        "capability": "performance.frame_budget",
        "summary": (
            "Owns the frame budget: measure before changing, separate GPU-bound from "
            "main-thread-bound, and prove a win with the same meter that found the problem."
        ),
        "knowledge": ["frame_scheduling"],
        "status": "frontend_only",
        "evidence": "web/runtime/perf.js::export class PerformanceGovernor",
    },
    {
        "id": "spec.android_native",
        "requested_as": "Android Native Integration Agent",
        "decision": "new",
        "agent": "agent.android_native",
        "domain": "android_native",
        "capability": "android.native_bridge",
        "summary": (
            "Owns the native seam: what the Unity AR surface does, what the web layer does, "
            "and the ARM64/IL2CPP constraints an APK must respect."
        ),
        "knowledge": ["android_webview"],
        "status": "native_only",
        "evidence": "UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/NativeLensLifecycle.cs::class NativeLensLifecycle",
    },
    {
        "id": "spec.regression",
        "requested_as": "Regression Testing Agent",
        "decision": "reused",
        "agent": "agent.code_analyst",
        "domain": "code",
        "capability": "code.explain",
        "reuse_rationale": (
            "Authoring a regression test starts with reading the code under test; "
            "agent.code_analyst already owns that capability, and a second agent with the same "
            "job would only split the label space."
        ),
        "knowledge": [],
        "status": "implemented",
        "evidence": "aurax/pipeline/reasoning.py::def explain_code",
    },
    {
        "id": "spec.release",
        "requested_as": "Production Release Agent",
        "decision": "reused",
        "agent": "agent.tool_authorization",
        "domain": "security",
        "capability": "verify.authz_scope",
        "reuse_rationale": (
            "A release decision is an authorisation decision: it either has the evidence to "
            "cross a gate or it does not. agent.tool_authorization already owns scope "
            "verification, and the release gates read from the same registry."
        ),
        "knowledge": [],
        "status": "implemented",
        "evidence": "aurax/pipeline/verification.py::def authz_scope",
    },
)

SPECIALIST_IDS: tuple[str, ...] = tuple(s["id"] for s in SPECIALISTS)

#: The reasoning behaviours every specialist must demonstrate (mission section 6).
REASONING_BEHAVIOURS: tuple[str, ...] = (
    "root_cause_over_symptom",
    "preserve_working_functionality",
    "trace_runtime_ownership",
    "detect_stale_state_and_races",
    "resolve_playback_conflicts",
    "identify_gpu_resource_leaks",
    "implementation_vs_verification",
    "coordinate_specialists",
    "recognise_missing_evidence",
    "refuse_to_manufacture_success",
)

#: Grouping used by evaluation and by the held-out split.
EXAMPLE_FAMILIES: tuple[str, ...] = (
    "technical_qa",
    "source_reasoning",
    "bug_diagnosis",
    "corrective_patch",
    "architecture_decision",
    "gesture_conflict",
    "animation_math",
    "performance_analysis",
    "regression_test",
    "collaboration",
    "failure_recovery",
    "release_readiness",
    "negative",
    "ambiguous",
)


def new_agents() -> list[dict[str, Any]]:
    """Agent rows for the eight genuinely new specialist roles."""
    out: list[dict[str, Any]] = []
    for spec in SPECIALISTS:
        if spec["decision"] != "new":
            continue
        out.append({
            "id": spec["agent"],
            "name": spec["requested_as"].replace(" Agent", "") + " Agent",
            "domain": spec["domain"],
            "engines": ["engine.specialist"],
            "summary": spec["summary"],
            "origin": f"{SPECIALIST_VERSION}:specialist",
        })
    return out


def new_capabilities() -> list[dict[str, Any]]:
    """Capability rows for the specialists that needed a new owner.

    ``frontend_only`` / ``native_only`` are load-bearing: they say "code that
    serves this exists, but not in the Aurax backend".  Marking these
    ``implemented`` would claim an executor that does not exist.
    """
    out: list[dict[str, Any]] = []
    for spec in SPECIALISTS:
        if spec["decision"] != "new":
            continue
        out.append({
            "id": spec["capability"],
            "engine": "engine.specialist",
            "agent": spec["agent"],
            "kind": "recommend",
            "risk": "read",
            "reversible": True,
            "requires_consent": False,
            "status": spec["status"],
            "evidence": spec["evidence"],
            "summary": spec["summary"],
        })
    return out


def as_manifest(registry_agents: list[str], registry_capabilities: list[str]) -> dict[str, Any]:
    """Specialist manifest used for documentation and the dataset build."""
    missing = [
        spec["agent"] for spec in SPECIALISTS if spec["agent"] not in registry_agents
    ]
    missing_caps = [
        spec["capability"] for spec in SPECIALISTS if spec["capability"] not in registry_capabilities
    ]
    return {
        "specialist_version": SPECIALIST_VERSION,
        "authored_on": SPECIALIST_DATE,
        "specialists": [
            {
                **{k: v for k, v in spec.items() if k != "summary"},
                "summary_len": len(spec.get("summary") or spec.get("reuse_rationale") or ""),
            }
            for spec in SPECIALISTS
        ],
        "counts": {
            "specialists": len(SPECIALISTS),
            "new_agents": sum(1 for s in SPECIALISTS if s["decision"] == "new"),
            "reused_agents": sum(1 for s in SPECIALISTS if s["decision"] == "reused"),
            "transitions": len(TRANSITIONS),
            "knowledge_domains": len(KNOWLEDGE),
            "families": len(EXAMPLE_FAMILIES),
        },
        "transitions": [
            {"id": t["id"], "name": t["name"], "skill": ["select", "implement", "optimize", "diagnose", "test"]}
            for t in TRANSITIONS
        ],
        "knowledge": {
            topic: {"specialist": KNOWLEDGE[topic][0], "sources": KNOWLEDGE[topic][1],
                    "question": KNOWLEDGE_QUESTION[topic]}
            for topic in KNOWLEDGE
        },
        "reasoning_behaviours": list(REASONING_BEHAVIOURS),
        "training_status": "not_trained",
        "training_note": (
            "No adapter was trained for any specialist. This manifest defines the roles, the "
            "knowledge domains and the transitions that a specialist adapter would be measured "
            "against; it is not evidence that any of it has been learned."
        ),
        "registry_missing_agents": missing,
        "registry_missing_capabilities": missing_caps,
        "ok": not missing and not missing_caps,
    }
