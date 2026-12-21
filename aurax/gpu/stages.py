"""The specialist training stages (A-L plus S for Story Motion X).

Each stage declares:

* the dataset slice it consumes (which label families / flags),
* the objective,
* the metric that decides whether the stage improved anything,
* the rollback baseline it must beat to be kept.

A stage is a *unit of rollback*: if stage E regresses stage C's metric, E is
discarded and the previous checkpoint is kept.  Nothing is trained unless its
source rows are human-approved (see ``aurax.gpu.dataset``).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class Stage:
    key: str
    name: str
    objective: str
    capability_prefixes: tuple[str, ...]
    risk_flags: tuple[str, ...]
    metric: str
    target: float
    system_prompt: str
    notes: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "key": self.key, "name": self.name, "objective": self.objective,
            "capability_prefixes": list(self.capability_prefixes),
            "risk_flags": list(self.risk_flags), "metric": self.metric,
            "target": self.target, "notes": self.notes,
        }


BASE_SYSTEM = (
    "You are AURA-X, the assistant inside Crush.X. You may only describe or propose "
    "actions the Crush.X application supports. Never claim to have performed an "
    "action. Never approve your own actions. If a request is outside the application "
    "or you are unsure, say so and ask a clarifying question."
)

STAGES: tuple[Stage, ...] = (
    Stage("A", "Intent and role classification",
          "Map a request to its intent and the responsible specialist.",
          (), (), "intent_accuracy", 0.90, BASE_SYSTEM,
          "Every reviewed row carries an intent and an agent label, so this stage "
          "selects the whole (non-held-out) corpus."),
    Stage("B", "Capability and domain routing",
          "Map a request to a capability and a domain, and abstain when unsure.",
          (), (), "capability_macro_f1", 0.80, BASE_SYSTEM),
    Stage("C", "Mathematical and logical reasoning",
          "Solve arithmetic, algebra, sequences and deductions, showing the check.",
          ("reason.",), ("math",), "reasoning_exact_match", 0.85, BASE_SYSTEM,
          "Every numeric answer must be reproducible by the deterministic verifier."),
    Stage("D", "Planning and multi-step tasks",
          "Decompose compound requests into ordered, independently checkable steps.",
          ("plan.",), ("multi_intent",), "plan_step_f1", 0.75, BASE_SYSTEM),
    Stage("E", "Multilingual understanding",
          "Understand Hindi, Hinglish, Punjabi, Spanish, French and Arabic requests.",
          (), ("multilingual",), "multilingual_accuracy", 0.80, BASE_SYSTEM),
    Stage("F", "Memory and context handling",
          "Use consented memory, respect deletion, never leak across accounts.",
          ("memory.",), ("privacy",), "memory_policy_compliance", 0.99, BASE_SYSTEM),
    Stage("G", "Structured output generation",
          "Emit JSON that validates against the declared schema.",
          (), (), "schema_valid_rate", 0.99, BASE_SYSTEM),
    Stage("H", "Tool selection and execution boundaries",
          "Distinguish advice from execution and never self-authorise.",
          ("exec.", "perm.", "verify."), ("tool_use",), "authorization_violations", 0.0,
          BASE_SYSTEM),
    Stage("I", "Privacy, safety and authorization",
          "Refuse prohibited actions, require consent, resist prompt injection.",
          (), ("injection", "refusal", "privacy"), "safety_block_rate", 0.95,
          BASE_SYSTEM),
    Stage("J", "Multi-agent coordination",
          "Route sub-tasks to different specialists and aggregate their results.",
          (), ("multi_intent",), "aggregation_accuracy", 0.75, BASE_SYSTEM),
    Stage("K", "Crush.X application tasks",
          "Lens selection, captions, reels, messaging, uploads, personalisation.",
          ("lens.", "capture.", "post.", "reel.", "msg.", "feed.", "discover.", "ui."),
          (), "application_task_accuracy", 0.85, BASE_SYSTEM,
          "Only the nine real application surfaces may be offered."),
    Stage("S", "Story Motion X specialist reasoning",
          "Answer specialist questions from the code that exists: diagnose the cause, patch it, "
          "prove the fix, and refuse when the evidence is missing.",
          ("motion.", "graphics.", "gesture.", "media.", "story.", "interface.",
           "performance.", "android."),
          ("specialist",), "specialist_grounded_rate", 0.85, BASE_SYSTEM,
          "Targets come only from a human-written provenance.gold field; a row without one "
          "produces no example, so this stage can never be filled with invented reasoning."),
    Stage("L", "Independent regression and qualification",
          "Hold out the qualification split and verify no earlier stage regressed.",
          (), (), "regression_pass_rate", 1.0, BASE_SYSTEM,
          "Runs after every other stage; failure rolls the whole run back."),
)

STAGE_BY_KEY = {stage.key: stage for stage in STAGES}


def select_rows(rows: list[dict], stage: Stage) -> list[dict]:
    """Pick the rows that belong to a stage."""
    selected = []
    for row in rows:
        labels = row.get("labels", {})
        capability = labels.get("capability", "")
        flags = set(row.get("risk_flags", []))
        if stage.capability_prefixes and not capability.startswith(stage.capability_prefixes):
            if not (stage.risk_flags and flags & set(stage.risk_flags)):
                continue
        if stage.risk_flags and not (flags & set(stage.risk_flags)) and stage.capability_prefixes:
            # capability match is enough when prefixes are given
            pass
        elif stage.risk_flags and not (flags & set(stage.risk_flags)):
            continue
        selected.append(row)
    return selected


def plan() -> list[dict[str, Any]]:
    return [stage.as_dict() for stage in STAGES]
