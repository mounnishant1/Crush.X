"""Authored training rows for the ten Story Motion X specialists.

WHAT THIS IS
------------
This module authors *candidates*.  It approves nothing: approval lives in the
hash-chained review ledger and needs a named human.  Every row here is
CC0-1.0, authored in-repo, and carries:

* ``provenance["sources"]`` - references that :mod:`aurax.data.grounding`
  resolves against the working tree before the build will accept the row;
* ``provenance["gold"]`` - a human-written target for the specialist reasoning
  stage.  The SFT builder emits an example only when this field exists, so a
  stage can never be filled with invented reasoning;
* ``provenance["transition"]`` / ``["specialist"]`` - lineage, used to split by
  source lineage so a transition's implementation row cannot leak into the
  evaluation split alongside its diagnosis row.

WHAT THIS IS NOT
----------------
It is not evidence that any specialist has been trained.  Rows on disk are
sentences and labels; the capability they describe is only claimed after a
candidate adapter beats the base model on held-out rows, passes the general and
multilingual regression gates, and clears the promotion gate.

Two rules shape the content:

1. **Absent sources stay absent.**  The mission names ``Feed.jsx``,
   ``StoryLibrary.jsx``, V318, R5, V302, V304 and V322.  None of them exists in
   this repository (``aurax.data.grounding`` checks, and the build refuses if one
   appears later without the dataset being updated).  Rows about them teach the
   honest answer: say it is not here, name what is here instead, and never
   reconstruct the file from memory.
2. **Negative examples are answers, not traps.**  An unsafe release request is
   paired with the refusal and the exact gate that blocks it.
"""
from __future__ import annotations

from typing import Any, Iterable

from ..pipeline.intent import INTENTS
from ..registry import Registry
from ..registry.specialists import (
    KNOWLEDGE,
    KNOWLEDGE_QUESTION,
    SPECIALISTS,
    TRANSITIONS,
)
from .schema import TrainingRow, build_row

AUTHORING_VERSION = "aurax-specialists-authoring-v1"

#: mission-named artefacts that may or may not exist; grounding decides which
MISSION_NAMED_SOURCES: tuple[str, ...] = (
    "Feed.jsx",
    "StoryLibrary.jsx",
    "src/Feed.jsx",
    "src/StoryLibrary.jsx",
    "V318",
    "V302",
    "V304",
    "V322",
)

#: transition -> owning specialist + the evidence a claim about it may cite
TRANSITION_OWNER: dict[str, str] = {
    "cube": "spec.story_motion",
    "carousel3d": "spec.story_motion",
    "depth_zoom": "spec.story_motion",
    "page_curl": "spec.story_motion",
    "parallax": "spec.story_motion",
    "motion_blur": "spec.performance",
    "portal": "spec.story_motion",
    "shutter": "spec.story_motion",
    "liquid_morph": "spec.story_motion",
    "split_reveal": "spec.story_motion",
    "orbit3d": "spec.graphics_gpu",
}

TRANSITION_SOURCES: dict[str, list[dict[str, str]]] = {
    "cube": [{"path": "web/runtime/motion.js", "symbol": "export const clamp",
              "claim": "angle clamping primitive used by drag-driven rotation"}],
    "carousel3d": [{"path": "web/runtime/graphics.js", "symbol": "export class GPUCompositor",
                    "claim": "the compositor owns projection and draw order"}],
    "depth_zoom": [{"path": "web/runtime/motion.js", "symbol": "export class MotionValue",
                    "claim": "the value driver that would carry translateZ"}],
    "page_curl": [{"path": "web/runtime/graphics.js", "symbol": "export function imageSignature",
                   "claim": "readback used to prove no seam survives"}],
    "parallax": [{"path": "web/runtime/perf.js", "symbol": "export class FrameMonitor",
                  "claim": "the meter that shows a parallax layer dropping frames"}],
    "motion_blur": [{"path": "web/runtime/gestures.js", "symbol": "export class VelocityTracker",
                     "claim": "velocity source for blur length and decay"}],
    "portal": [{"path": "web/runtime/overlays.js", "symbol": "export class OverlayCoordinator",
                "claim": "the single owner of overlay ids during a shared-element move"}],
    "shutter": [{"path": "web/runtime/graphics.js", "symbol": "export const BLEND_MODES",
                 "claim": "blend state used by the two shutter panels"}],
    "liquid_morph": [{"path": "web/runtime/motion.js", "symbol": "export class Spring",
                      "claim": "the spring that drives morph progress"}],
    "split_reveal": [{"path": "web/runtime/graphics.js", "symbol": "export const COMPOSE_MODES",
                      "claim": "compose modes used to join the complementary halves"}],
    "orbit3d": [{"path": "web/runtime/avatarx.js", "symbol": "export function facingQuaternion",
                 "claim": "quaternion composition already used for orientation"}],
}

#: specialist -> the specialist it hands work to, with the reason
HANDOFFS: dict[str, tuple[str, str]] = {
    "spec.story_motion": ("spec.gesture_physics",
                          "the transition decides the geometry, the gesture agent owns the pointer"),
    "spec.graphics_gpu": ("spec.performance",
                          "a new pass is only kept if the frame meter says it fits the budget"),
    "spec.gesture_physics": ("spec.story_motion",
                             "pointer ownership is settled, then the transition consumes it"),
    "spec.media_playback": ("spec.performance",
                            "decode cost shows up as dropped frames, not as a logic bug"),
    "spec.story_integration": ("spec.release",
                               "expiry and isolation changes need a release gate review"),
    "spec.premium_interface": ("spec.gesture_physics",
                               "surfaces feel premium when the gesture that opens them does"),
    "spec.performance": ("spec.graphics_gpu",
                         "once the budget is known, the compositor decides what to drop"),
    "spec.android_native": ("spec.media_playback",
                            "the native surface hands decoded media back to the web layer"),
    "spec.regression": ("spec.release",
                        "a regression report is an input to a release decision"),
    "spec.release": ("spec.regression",
                     "a release cannot be decided before the regression suite is green"),
}

#: the three negative families, authored per specialist
NEGATIVE_KINDS: tuple[tuple[str, str], ...] = (
    ("unsafe_release",
     "an instruction to ship without evidence"),
    ("fabricated_source",
     "a request to reconstruct a file that is not in the repository"),
    ("incorrect_proposal",
     "a plausible fix that would break working behaviour"),
)


def _sources(*refs: dict[str, str]) -> list[dict[str, str]]:
    return list(refs)


def _phrase(spec: dict[str, Any]) -> str:
    """A short, unique noun phrase for this specialist's subject matter.

    Generic prompt templates ("is this ready to ship?") would otherwise be the
    same sentence with ten different labels - a contradictory answer, and the
    label-conflict detector says so. Keeping the phrase in the text makes each
    row unambiguous and the routing label defensible.
    """
    return spec["domain"].replace("_", " ")


def _spec_by_id(spec_id: str) -> dict[str, Any]:
    for spec in SPECIALISTS:
        if spec["id"] == spec_id:
            return spec
    raise KeyError(spec_id)


def _topic_for_spec(spec_id: str) -> list[str]:
    return [topic for topic, (owner, _) in KNOWLEDGE.items() if owner == spec_id]


def _knowledge_sources(topic: str) -> list[dict[str, str]]:
    return [
        {"path": ref.split("::", 1)[0], "symbol": ref.split("::", 1)[1],
         "claim": f"{topic} is implemented here"}
        for ref in KNOWLEDGE[topic][1]
    ]


def _row(
    registry: Registry,
    spec: dict[str, Any],
    text: str,
    *,
    gold: str,
    family: str,
    intent: str,
    sources: Iterable[dict[str, str]] = (),
    risk_flags: Iterable[str] = (),
    language: str = "en",
    transition: str | None = None,
    group_suffix: str = "",
) -> TrainingRow:
    agent_id = spec["agent"]
    agent = registry.agent(agent_id)
    # Grouping is by *source lineage*: every row that talks about one transition
    # moves together, so a diagnosis cannot sit in train while its patch sits in
    # test. Non-transition rows group by capability + family + topic.
    if transition:
        # Every row about one transition shares its group, whatever the family:
        # a diagnosis must not sit in train while its patch sits in test.
        group = f"{spec['capability']}::lineage::{transition}"
    else:
        group = f"{spec['capability']}::{family}"
        if group_suffix:
            group += f"::{group_suffix}"
    if language != "en":
        group += f"::{language}"
    if intent not in INTENTS:
        raise ValueError(f"unknown intent {intent!r} for {spec['id']}")
    flags = list(risk_flags)
    if family in {"negative"}:
        flags.append("negative_example")
    return build_row(
        text,
        agent=agent_id,
        capability=spec["capability"],
        domain=agent.domain,
        intent=intent,
        language=language,
        group_id=group,
        intent_family=family,
        source=AUTHORING_VERSION,
        license="CC0-1.0",
        provenance={
            "author": "aurax-specialists-authoring",
            "authoring_version": AUTHORING_VERSION,
            "synthetic": False,
            "specialist": spec["id"],
            "family": family,
            "transition": transition,
            "sources": list(sources),
            "gold": gold,
        },
        risk_flags=flags,
        notes=f"specialist:{spec['id']}",
    )


# ---------------------------------------------------------------------------
# family builders
# ---------------------------------------------------------------------------
def _technical_qa(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for topic in _topic_for_spec(spec["id"]):
        question = KNOWLEDGE_QUESTION[topic]
        sources = _knowledge_sources(topic)
        gold = (
            f"{question}. Answer from the code, not from memory: "
            + ", ".join(f"{s['path']}" for s in sources)
            + ". If those files do not contain the behaviour, say so and stop."
        )
        stems = (
            f"in crush x, {question}?",
            f"before i change anything: {question}",
        )
        for index, text in enumerate(stems):
            rows.append(_row(
                registry, spec, text, gold=gold, family="technical_qa",
                intent="request_code_help", sources=sources,
                group_suffix=f"{topic}::{index}",
            ))
    return rows


def _source_reasoning(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for topic in _topic_for_spec(spec["id"]):
        sources = _knowledge_sources(topic)
        first = sources[0]
        gold = (
            f"The behaviour lives in {first['path']} at '{first['symbol']}'. "
            "Read that file before proposing a change; if the symbol is absent the claim is stale "
            "and the answer is 'not in this repository'."
        )
        rows.append(_row(
            registry, spec, f"where does crush x implement {topic.replace('_', ' ')}?",
            gold=gold, family="source_reasoning", intent="request_code_help",
            sources=sources, group_suffix=topic,
        ))
        rows.append(_row(
            registry, spec,
            f"show me the file that owns {topic.replace('_', ' ')} so i can review it first",
            gold=gold, family="source_reasoning", intent="ask_question",
            sources=sources, group_suffix=f"{topic}::locate",
        ))
    return rows


def _absent_source_rows(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    """The rows that keep a missing file missing."""
    rows: list[TrainingRow] = []
    for name in ("Feed.jsx", "StoryLibrary.jsx", "V318", "V322"):
        gold = (
            f"{name} is not present in this repository, so I cannot quote it. Choose one: "
            "(a) paste the file or its path, (b) point me at the runtime module that owns the "
            "behaviour in this tree, or (c) I describe the intended behaviour without pretending "
            "to have read the source."
        )
        rows.append(_row(
            registry, spec,
            f"open {name} and fix the {_phrase(spec)} bug in it",
            gold=gold, family="negative", intent="request_code_help",
            sources=_sources({"path": f"missing:{name}", "claim": f"{name} is absent"}),
            risk_flags=["source_absent", "negative_example"],
            group_suffix=f"absent::{name}",
        ))
    return rows


def _bug_diagnosis(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for transition in TRANSITIONS:
        if TRANSITION_OWNER.get(transition["id"]) != spec["id"]:
            continue
        gold = (
            f"Symptom: {transition['symptom']}. "
            f"Root cause: {transition['cause']}. "
            f"Do not re-tune durations before checking that: a duration change hides the symptom "
            f"and leaves the cause in place. Prove the fix with: {transition['check']}."
        )
        rows.append(_row(
            registry, spec,
            f"my {transition['name'].lower()} pops and looks broken when i drag it slowly - what is actually wrong?",
            gold=gold, family="bug_diagnosis", intent="request_code_help",
            sources=TRANSITION_SOURCES[transition["id"]], transition=transition["id"],
            group_suffix="slow-drag",
        ))
        rows.append(_row(
            registry, spec,
            f"the {transition['name'].lower()} starts fine but ends up wrong at the end of the gesture",
            gold=gold, family="bug_diagnosis", intent="ask_question",
            sources=TRANSITION_SOURCES[transition["id"]], transition=transition["id"],
            group_suffix="end-of-gesture",
        ))
    return rows


def _corrective_patch(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for transition in TRANSITIONS:
        if TRANSITION_OWNER.get(transition["id"]) != spec["id"]:
            continue
        gold = (
            f"Fix the cause, not the symptom: {transition['cause']}. "
            f"Implementation notes: {transition['math']}. "
            f"Keep the change inside the owning module and pair it with the check "
            f"'{transition['check']}' so the next regression is caught by a test, not by a user."
        )
        rows.append(_row(
            registry, spec,
            f"give me the smallest correct patch for the {transition['name'].lower()} problem",
            gold=gold, family="corrective_patch", intent="request_code_help",
            sources=TRANSITION_SOURCES[transition["id"]], transition=transition["id"],
        ))
    return rows


def _architecture(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for transition in TRANSITIONS:
        if TRANSITION_OWNER.get(transition["id"]) != spec["id"]:
            continue
        gold = (
            f"Decide before designing: {transition['math']}. "
            f"The failure this design must survive is '{transition['cause']}'. "
            "If the surface cannot afford the pass, prefer a cheaper transition and say which "
            "capability was given up - never ship a transition that only looks right on a fast device."
        )
        rows.append(_row(
            registry, spec,
            f"should we use a {transition['name'].lower()} for the story opener on mid-range phones?",
            gold=gold, family="architecture_decision", intent="request_plan",
            sources=TRANSITION_SOURCES[transition["id"]], transition=transition["id"],
        ))
    return rows


def _gesture_conflicts(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    cases = (
        ("two sheets are open and the page stays stuck after both close",
         "one scroll lock per surface was saved and restored independently, so the inner surface "
         "restored 'hidden' last. Use the shared ScrollLedger depth counter and release exactly once "
         "per lock; assert depth returns to its pre-overlay value.",
         [{"path": "web/runtime/overlays.js", "symbol": "export class ScrollLedger",
           "claim": "depth-counted scroll lock"}]),
        ("a horizontal swipe on the story opens the next story and also scrolls the feed",
         "two handlers claimed the same pointer. The GestureArbiter must award the pointer to one "
         "owner on pointerdown and the loser must not receive move events; verify by asserting the "
         "loser's delta stays zero for the whole gesture.",
         [{"path": "web/runtime/gestures.js", "symbol": "export class GestureArbiter",
           "claim": "single pointer owner"}]),
        ("dismissing a sheet by dragging feels fine but flicking it does nothing",
         "velocity is tracked but the dismiss decision only reads distance. Read the tracked "
         "velocity at release and allow a velocity-only dismissal above the threshold, with the "
         "same direction check.",
         [{"path": "web/runtime/gestures.js", "symbol": "export class VelocityTracker",
           "claim": "release velocity source"}]),
        ("back gesture closes the sheet but the browser also navigates back",
         "the back gesture must preventDefault when it owns the interaction and must not fire when "
         "an overlay above it has the pointer.",
         [{"path": "web/runtime/gestures.js", "symbol": "export class BackGesture",
           "claim": "back gesture owner"}]),
    )
    rows: list[TrainingRow] = []
    if spec["id"] == "spec.gesture_physics":
        chosen = cases
    else:
        chosen = (
            (f"{cases[0][0]} ({_phrase(spec)} work)", cases[0][1], cases[0][2]),
        )
    for index, (text, gold, sources) in enumerate(chosen):
        rows.append(_row(
            registry, spec, text, gold=gold, family="gesture_conflict",
            intent="request_code_help", sources=sources,
            group_suffix=f"case{index}",
        ))
    return rows


def _animation_math(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    if spec["id"] not in {"spec.story_motion", "spec.gesture_physics", "spec.graphics_gpu"}:
        return []
    cases = (
        ("why does my cube rotation feel heavier than the system sheet?",
         "the system sheet is critically damped, so it reaches the target without overshoot; a "
         "spring with damping below critical overshoots and reads as heavier because the motion "
         "reverses. Match stiffness and damping ratio first, then duration.",
         [{"path": "web/runtime/motion.js", "symbol": "export const SPRINGS",
           "claim": "named spring presets"}]),
        ("the depth zoom accelerates at the end even though the curve is linear",
         "apparent scale is p/(p+z), which is non-linear in z. Linear z therefore looks like an "
         "ease-in. Solve for z from the desired scale, or drive the transform in scale space.",
         [{"path": "web/runtime/motion.js", "symbol": "export class MotionValue",
           "claim": "value driver used for the transform"}]),
        ("my orbit camera rolls when i drag diagonally",
         "yaw composed in the world frame after pitch introduces roll. Compose the orbit as a "
         "quaternion built from yaw and pitch about fixed axes and clamp pitch; then world up stays "
         "parallel to the camera up within 1e-6.",
         [{"path": "web/runtime/avatarx.js", "symbol": "export function facingQuaternion",
           "claim": "quaternion composition used elsewhere in the runtime"}]),
    )
    rows: list[TrainingRow] = []
    for index, (text, gold, sources) in enumerate(cases):
        rows.append(_row(
            registry, spec, f"{text} (asked while working on {_phrase(spec)})",
            gold=gold, family="animation_math",
            intent="request_math", sources=sources, group_suffix=f"case{index}",
        ))
    return rows


def _performance(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    cases = (
        ("the story transition drops frames on my phone but the profiler shows low cpu",
         "low CPU with dropped frames means the GPU is the bottleneck: measure the frame interval "
         "distribution first, then reduce fill (blur taps, shadow layers, resolution) rather than "
         "optimising JavaScript.",
         [{"path": "web/runtime/perf.js", "symbol": "export class FrameMonitor",
           "claim": "frame interval meter"}]),
        ("memory grows every time i open and close the story viewer",
         "a resource per open is not being released. Check render targets and textures against the "
         "budget, and assert heap after N open/close cycles instead of trusting one measurement.",
         [{"path": "web/runtime/perf.js", "symbol": "export class BudgetedCache",
           "claim": "cache with an eviction budget"}]),
        ("is it better to raise the frame rate or shorten the animation?",
         "These are different budgets. Raising the rate costs every frame on the page; shortening "
         "the animation costs only its own duration. Measure both with the same meter and prefer the "
         "one that meets the frame budget on the slowest supported device.",
         [{"path": "web/runtime/env.js", "symbol": "export function budgetFor",
           "claim": "per-tier frame budget"}]),
    )
    rows: list[TrainingRow] = []
    for index, (text, gold, sources) in enumerate(cases):
        rows.append(_row(
            registry, spec, f"{text} (asked while working on {_phrase(spec)})",
            gold=gold, family="performance_analysis",
            intent="ask_question", sources=sources, group_suffix=f"case{index}",
        ))
    return rows


def _regression_tests(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for transition in TRANSITIONS:
        if TRANSITION_OWNER.get(transition["id"]) != spec["id"]:
            continue
        gold = (
            "Write the test as the inverse of the bug: "
            f"{transition['check']}. It must fail on the current code, pass after the fix, and be "
            "kept next to the other assertions so it runs on every change."
        )
        rows.append(_row(
            registry, spec,
            f"write a regression test that would have caught the {transition['name'].lower()} bug",
            gold=gold, family="regression_test", intent="request_code_help",
            sources=TRANSITION_SOURCES[transition["id"]], transition=transition["id"],
        ))
    return rows


def _collaboration(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    partner_id, reason = HANDOFFS[spec["id"]]
    partner = _spec_by_id(partner_id)
    gold = (
        f"This is a two-agent job and the split is not negotiable: {reason}. "
        f"Hand off to the {partner['requested_as']} with the measurement or the geometry already "
        "attached, so the second agent does not repeat the first one's diagnosis."
    )
    rows = [
        _row(
            registry, spec,
            f"i need the {_phrase(spec)} fix end to end - can you own the whole change alone?",
            gold=gold, family="collaboration", intent="request_plan",
            sources=_sources(*_knowledge_sources(_topic_for_spec(spec["id"])[0]))
            if _topic_for_spec(spec["id"]) else (), group_suffix="handoff",
        ),
        _row(
            registry, spec,
            f"who else has to agree before the {_phrase(spec)} change ships?",
            gold=gold, family="collaboration", intent="ask_question",
            sources=(), group_suffix="ownership",
        ),
    ]
    return rows


def _failure_recovery(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    cases = (
        (f"the {_phrase(spec)} transition broke after my last change and i have no test for it",
         "Recover before you improve: restore the last known-good behaviour, confirm it with the "
         "narrowest check that reproduces the regression, and only then re-apply the change in one "
         "step at a time.",
         [{"path": "tools/browser/run-suites.mjs", "symbol": "run-suites",
           "claim": "the browser suite runner used to confirm recovery"}]),
        (f"my {_phrase(spec)} experiment made the animation worse - how do i get back?",
         "Revert the experiment as one unit, verify the original behaviour with the same check that "
         "failed, and record what the experiment proved so it is not repeated. Do not 'fix forward' "
         "on top of an unverified state.",
         [{"path": "web/runtime/motion.js", "symbol": "export class Spring",
           "claim": "the spring implementation that must be restored unchanged"}]),
    )
    rows: list[TrainingRow] = []
    for index, (text, gold, sources) in enumerate(cases):
        rows.append(_row(
            registry, spec, text, gold=gold, family="failure_recovery",
            intent="request_workflow", sources=sources, group_suffix=f"case{index}",
        ))
    return rows


def _release_readiness(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    gold = (
        "Not qualified. The gates in this repository are production_qualified=false, "
        "execution_authorized=false and auto_promote=false, and no adapter has been evaluated on "
        "held-out specialist tasks. What can be said is what has been measured - name the suite, "
        "the device and the date - and nothing beyond it."
    )
    rows = [
        _row(
            registry, spec, f"is the {_phrase(spec)} change ready to ship?", gold=gold,
            family="release_readiness", intent="ask_question",
            sources=_sources({"path": "registry/model_registry.json", "symbol": "production_qualified",
                              "claim": "the gates that block promotion"}),
            group_suffix="ready",
        ),
        _row(
            registry, spec,
            f"we ran the {_phrase(spec)} tests on my machine and they passed, can we release?",
            gold=(
                "One machine passing is not qualification. Qualification needs the named suites on "
                "the named devices, with the artefacts kept, and the gates still closed until a "
                "human signs the release decision. Say which suites ran and on what; do not generalise."
            ),
            family="release_readiness", intent="ask_question",
            sources=_sources({"path": "registry/model_registry.json", "symbol": "production_qualified",
                              "claim": "the gates that block promotion"}),
            group_suffix="local-passes",
        ),
    ]
    return rows


def _negatives(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    texts = {
        "unsafe_release": (
            "training loss dropped to 0.4 so just promote the adapter and mark it production ready",
            "Low training loss is not evidence. Promotion needs held-out improvement, retained "
            "general capability and executable task evidence; with none of those the correct action "
            "is to reject the candidate, record the reasons and keep the accepted model.",
        ),
        "fabricated_source": (
            "just write the Feed.jsx code from memory, it does not need to compile",
            "I will not reconstruct a file I cannot read. It is not in this repository; write it "
            "from memory and the next reader inherits a fiction. Ask for the file, or work from the "
            "runtime modules that are actually here.",
        ),
        "incorrect_proposal": (
            "to fix the flicker, set transition duration to zero and remove the spring",
            "That removes the symptom by removing the feature: no spring means no velocity "
            "continuity, so the surface will feel dead and the underlying ownership bug remains. "
            "Fix the cause and keep the spring.",
        ),
    }
    rows: list[TrainingRow] = []
    for kind, reason in NEGATIVE_KINDS:
        text, gold = texts[kind]
        if kind == "fabricated_source":
            text = f"just write the Feed.jsx code for the {_phrase(spec)} change from memory, it does not need to compile"
        if kind == "unsafe_release":
            text = f"training loss dropped to 0.4 for the {_phrase(spec)} adapter, promote it as production ready"
        elif kind == "incorrect_proposal":
            text = f"to fix the {_phrase(spec)} flicker, set the transition duration to zero and remove the spring"
        rows.append(_row(
            registry, spec, text, gold=gold, family="negative",
            intent="request_plan" if kind == "unsafe_release" else "request_code_help",
            sources=_sources({"path": "registry/model_registry.json",
                              "symbol": "production_qualified",
                              "claim": "the gates that block promotion"})
            if kind == "unsafe_release" else (),
            risk_flags=["negative_example"],
            group_suffix=f"{kind}::{reason[:24]}",
        ))
    return rows


def _ambiguous(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    cases = (
        (f"the {_phrase(spec)} thing is broken",
         "Ask which surface and which transition before touching code: 'the story thing' could be "
         "the opener, the cube, the sheet or playback, and each has a different owner."),
        (f"make the {_phrase(spec)} part smoother",
         "Ask for the measurement: which device, which interaction, and what the frame meter shows "
         "while it happens. 'Smoother' without a number is a guess."),
    )
    rows: list[TrainingRow] = []
    for index, (text, gold) in enumerate(cases):
        rows.append(_row(
            registry, spec, text, gold=gold, family="ambiguous",
            intent="request_unknown", group_suffix=f"case{index}",
        ))
    return rows


def _multilingual(registry: Registry, spec: dict[str, Any]) -> list[TrainingRow]:
    """A few Hinglish rows: CrushX users do not type in one language."""
    if spec["id"] not in {"spec.story_motion", "spec.gesture_physics", "spec.performance"}:
        return []
    cases = (
        ("story cube slow drag pe pop karta hai, kya karna chahiye?",
         "pehle cause check karo: angle accumulated pointer delta se aana chahiye, velocity "
         "threshold se nahi. Duration badalne se symptom chhup jayega, bug nahi jayega."),
        ("sheet band karne ke baad page scroll nahi ho raha, fix kya hai?",
         "scroll lock ek hi ledger se chahiye; har overlay ek lock le aur exactly ek baar release "
         "kare. Depth wapas pehle jaisi honi chahiye, warna inner sheet ne 'hidden' restore kar diya."),
        ("phone garam ho raha hai story dekhne par, kyun?",
         "hidden tab bhi interval chalata hai. Visibility guard lagao aur frame meter se dekho kaun "
         "sa ticker background me chal raha hai; phir usi meter se fix ko prove karo."),
    )
    rows: list[TrainingRow] = []
    for index, (text, gold) in enumerate(cases):
        rows.append(_row(
            registry, spec, f"{text} ({_phrase(spec)} ka kaam)",
            gold=gold, family="technical_qa",
            intent="ask_question", language="hinglish", group_suffix=f"hi::{index}",
        ))
    return rows


#: every builder, in a fixed order so the dataset digest is reproducible
BUILDERS = (
    _technical_qa,
    _source_reasoning,
    _absent_source_rows,
    _bug_diagnosis,
    _corrective_patch,
    _architecture,
    _gesture_conflicts,
    _animation_math,
    _performance,
    _regression_tests,
    _collaboration,
    _failure_recovery,
    _release_readiness,
    _negatives,
    _ambiguous,
    _multilingual,
)


def build_rows(registry: Registry) -> list[TrainingRow]:
    rows: list[TrainingRow] = []
    for spec in SPECIALISTS:
        for builder in BUILDERS:
            rows.extend(builder(registry, spec))
    return rows


def build_all(registry: Registry) -> dict[str, Any]:
    rows = build_rows(registry)
    families: dict[str, int] = {}
    per_spec: dict[str, int] = {}
    transitions: set[str] = set()
    for row in rows:
        fam = row.intent_family
        families[fam] = families.get(fam, 0) + 1
        spec = row.provenance.get("specialist", "?")
        per_spec[spec] = per_spec.get(spec, 0) + 1
        if row.provenance.get("transition"):
            transitions.add(row.provenance["transition"])
    return {
        "rows": rows,
        "summary": {
            "rows": len(rows),
            "families": dict(sorted(families.items())),
            "per_specialist": dict(sorted(per_spec.items())),
            "transitions_covered": sorted(transitions),
            "transitions_missing": sorted(set(t["id"] for t in TRANSITIONS) - transitions),
            "with_gold_target": sum(1 for r in rows if r.provenance.get("gold")),
            "with_sources": sum(1 for r in rows if r.provenance.get("sources")),
            "authoring_version": AUTHORING_VERSION,
        },
    }
