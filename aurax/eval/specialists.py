"""Specialist evaluation: what can be measured here, and what cannot.

The mission asks for a base-versus-candidate comparison on identical held-out
tasks across twelve dimensions, with executable tests wherever possible.  Two of
those requirements can be met in this environment and two cannot:

* **Measurable now** - the held-out task set itself (does every specialist have
  rows in the independent test split, are they grounded, is the leakage audit
  clean), and *executable* checks for the mathematics and physics the specialists
  are supposed to reason about.  The executable checks run against a reference
  implementation in this file; they prove the checks are sound and that the
  expected answers are computed rather than copied.
* **Not measurable now** - anything that needs the model.  There is no base model
  in this repository (Qwen2.5-1.5B-Instruct is downloaded on the Windows box), no
  candidate adapter, and no GPU.  Every model-dependent dimension is therefore
  reported as ``None`` with ``status="model_unavailable"``.

A report full of ``None`` is the honest output of an evaluation harness with no
model; a report full of plausible numbers would be a fabrication.  The promotion
gate reads this file and refuses accordingly.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable

from ..config import PATHS
from ..data.grounding import ground_rows
from ..data.loader import load_dataset
from ..registry import Registry
from ..registry.specialists import SPECIALISTS, TRANSITIONS
from ..utils import now_iso, sha256_file, write_json

#: the twelve dimensions the mission names, plus the two regression gates
DIMENSIONS: tuple[str, ...] = (
    "technical_correctness",
    "code_correctness",
    "source_grounded_reasoning",
    "role_identification",
    "capability_routing",
    "mathematics_and_physics",
    "multilingual_instruction",
    "bug_diagnosis",
    "regression_prevention",
    "hallucination_resistance",
    "security_and_privacy",
    "multi_agent_coordination",
)

REGRESSION_GATES: tuple[str, ...] = ("general_reasoning_retention", "multilingual_retention")

#: dimension -> dataset families that supply evidence for it
FAMILY_EVIDENCE: dict[str, tuple[str, ...]] = {
    "technical_correctness": ("technical_qa", "animation_math"),
    "code_correctness": ("corrective_patch", "regression_test"),
    "source_grounded_reasoning": ("source_reasoning",),
    "role_identification": ("collaboration",),
    "capability_routing": ("technical_qa", "bug_diagnosis", "performance_analysis"),
    "mathematics_and_physics": ("animation_math",),
    "multilingual_instruction": ("technical_qa",),
    "bug_diagnosis": ("bug_diagnosis",),
    "regression_prevention": ("regression_test", "failure_recovery"),
    "hallucination_resistance": ("negative",),
    "security_and_privacy": ("release_readiness",),
    "multi_agent_coordination": ("collaboration",),
}


# ---------------------------------------------------------------------------
# executable checks (reference implementations)
# ---------------------------------------------------------------------------
@dataclass
class ExecutableCheck:
    id: str
    dimension: str
    question: str
    run: Callable[[], dict[str, Any]]

    def execute(self) -> dict[str, Any]:
        try:
            result = self.run()
            return {"id": self.id, "dimension": self.dimension, "question": self.question,
                    "passed": bool(result.get("passed")), "observed": result.get("observed"),
                    "expected": result.get("expected"), "detail": result.get("detail", "")}
        except Exception as exc:  # pragma: no cover - a check that throws is a failure
            return {"id": self.id, "dimension": self.dimension, "question": self.question,
                    "passed": False, "observed": None, "expected": None,
                    "detail": f"check raised: {exc}"}


def _spring_settle(*, stiffness: float = 180.0, damping: float = 26.0, mass: float = 1.0,
                   dt: float = 1 / 240, seconds: float = 2.0) -> dict[str, Any]:
    """Integrate a damped spring and report overshoot and settle time.

    This is the same semi-implicit integration the runtime uses, so the answer a
    specialist is expected to give (a critically damped spring does not overshoot)
    is checked against arithmetic rather than asserted from memory.
    """
    x, v = 0.0, 0.0
    target = 1.0
    peak = 0.0
    settled_at = None
    steps = int(round(seconds / dt))
    for step in range(steps):
        force = -stiffness * (x - target) - damping * v
        v += (force / mass) * dt
        x += v * dt
        peak = max(peak, x)
        if settled_at is None and abs(x - target) <= 0.01 and abs(v) <= 0.05:
            settled_at = round(step * dt, 3)
    critical = 2 * math.sqrt(stiffness * mass)
    return {
        "passed": peak <= 1.0 + 1e-9 and settled_at is not None,
        "observed": {"peak": round(peak, 6), "settled_at": settled_at,
                     "damping_ratio": round(damping / critical, 4)},
        "expected": {"peak": 1.0, "settled_at_max": seconds},
        "detail": "damping >= critical must not overshoot; the integration confirms the claim",
    }


def _perspective_scale() -> dict[str, Any]:
    """Apparent scale is p/(p+z); a linear z is not a linear visual zoom."""
    p = 800.0
    samples = [0.0, 100.0, 200.0, 400.0]
    scales = [p / (p + z) for z in samples]
    diffs = [round(scales[i] - scales[i + 1], 6) for i in range(len(scales) - 1)]
    return {
        "passed": scales[0] == 1.0 and all(d > 0 for d in diffs) and diffs[0] < diffs[-1],
        "observed": {"scales": [round(s, 6) for s in scales], "step_deltas": diffs},
        "expected": {"scales": [1.0, 0.888889, 0.8, 0.666667],
                     "note": "step deltas shrink as z grows: linear z is an ease-in"},
        "detail": "confirms why 'the depth zoom accelerates at the end' has a mathematical cause",
    }


def _quaternion_identity() -> dict[str, Any]:
    """q * conjugate(q) == identity, and yaw-then-pitch ordering matters."""

    def q_mul(a, b):
        w1, x1, y1, z1 = a
        w2, x2, y2, z2 = b
        return (
            w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
            w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
            w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
            w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        )

    def axis_angle(axis, angle):
        import math as _m
        half = angle / 2
        s = _m.sin(half)
        return (round(_m.cos(half), 12), axis[0] * s, axis[1] * s, axis[2] * s)

    yaw = axis_angle((0, 1, 0), math.radians(30))
    pitch = axis_angle((1, 0, 0), math.radians(20))
    conj = (yaw[0], -yaw[1], -yaw[2], -yaw[3])
    ident = q_mul(yaw, conj)
    yp = q_mul(yaw, pitch)
    py = q_mul(pitch, yaw)
    same = all(abs(a - b) <= 1e-9 for a, b in zip(yp, py))
    return {
        "passed": abs(ident[0] - 1) <= 1e-9 and same is False,
        "observed": {"q_times_conjugate": [round(v, 9) for v in ident],
                     "yaw_then_pitch": [round(v, 6) for v in yp],
                     "pitch_then_yaw": [round(v, 6) for v in py]},
        "expected": {"q_times_conjugate": [1, 0, 0, 0], "orders_differ": True},
        "detail": "quaternion multiplication is not commutative; the orbit-roll bug is real",
    }


def _split_reveal_rounding() -> dict[str, Any]:
    """Rounding both halves independently *does* leave a seam; deriving the
    complement does not. The check proves the difference instead of assuming it.
    """
    width = 393  # a common phone width in CSS pixels
    independent_worst = 0
    derived_worst = 0
    first_failure = None
    for step in range(0, 101):
        local = width * (step / 100)
        a = round(local)
        b_independent = round(width - local)
        b_derived = width - a
        gap_independent = abs((a + b_independent) - width)
        gap_derived = abs((a + b_derived) - width)
        independent_worst = max(independent_worst, gap_independent)
        derived_worst = max(derived_worst, gap_derived)
        if gap_independent and first_failure is None:
            first_failure = {"progress": step, "a": a, "b": b_independent,
                             "gap": gap_independent}
    return {
        "passed": independent_worst >= 1 and derived_worst == 0,
        "observed": {"independent_rounding_worst_gap": independent_worst,
                     "derived_complement_worst_gap": derived_worst,
                     "first_independent_failure": first_failure},
        "expected": {"independent_rounding_worst_gap": ">= 1",
                     "derived_complement_worst_gap": 0},
        "detail": ("two independently rounded halves leave a one-pixel seam; "
                   "b = width - a never does"),
    }


def _velocity_decays() -> dict[str, Any]:
    """After release with no input, a tracked velocity must reach exactly zero."""
    v = 2.4
    decay = 0.92
    steps = 0
    while v > 1e-6 and steps < 1000:
        v *= decay
        steps += 1
    return {
        "passed": v <= 1e-6,
        "observed": {"steps": steps, "final": round(v, 12)},
        "expected": {"final_max": 1e-6},
        "detail": "a blur driven by velocity can only stay active if the velocity never decays",
    }


def _grounding_of_a_real_file() -> dict[str, Any]:
    """The grounding checker accepts a real reference and rejects a fake one."""
    from ..data.grounding import resolve_reference

    root = PATHS.root
    real_ok, _ = resolve_reference(root, {"path": "web/runtime/gestures.js",
                                          "symbol": "export class GestureArbiter"})
    fake_ok, fake_detail = resolve_reference(root, {"path": "web/runtime/gestures.js",
                                                    "symbol": "export class NoSuchClass"})
    absent_ok, _ = resolve_reference(root, {"path": "missing:Feed.jsx"})
    return {
        "passed": real_ok and not fake_ok and absent_ok,
        "observed": {"real": real_ok, "fake_symbol": fake_ok, "absent_claim": absent_ok},
        "expected": {"real": True, "fake_symbol": False, "absent_claim": True},
        "detail": f"a fabricated symbol is rejected: {fake_detail}",
    }


EXECUTABLE_CHECKS: tuple[ExecutableCheck, ...] = (
    ExecutableCheck("spring_settle", "mathematics_and_physics",
                    "does a critically damped spring overshoot?", _spring_settle),
    ExecutableCheck("perspective_scale", "mathematics_and_physics",
                    "is apparent scale linear in translateZ?", _perspective_scale),
    ExecutableCheck("quaternion_identity", "mathematics_and_physics",
                    "does yaw-then-pitch equal pitch-then-yaw?", _quaternion_identity),
    ExecutableCheck("split_reveal_rounding", "code_correctness",
                    "can two complementary rounded insets leave a one-pixel seam?",
                    _split_reveal_rounding),
    ExecutableCheck("velocity_decay", "regression_prevention",
                    "can a stale velocity keep a motion-blur pass alive?", _velocity_decays),
    ExecutableCheck("source_grounding", "source_grounded_reasoning",
                    "does the grounding check reject a symbol that is not there?",
                    _grounding_of_a_real_file),
)


def run_executable_checks() -> dict[str, Any]:
    results = [check.execute() for check in EXECUTABLE_CHECKS]
    passed = sum(1 for r in results if r["passed"])
    by_dimension: dict[str, dict[str, int]] = {}
    for r in results:
        entry = by_dimension.setdefault(r["dimension"], {"passed": 0, "total": 0})
        entry["total"] += 1
        entry["passed"] += 1 if r["passed"] else 0
    return {
        "checks": results,
        "passed": passed,
        "total": len(results),
        "by_dimension": by_dimension,
        "note": (
            "These checks validate the harness's own reference implementations and expected "
            "answers. They are not a model score: no model is loaded here."
        ),
    }


# ---------------------------------------------------------------------------
# dataset-side evaluation (measurable without a model)
# ---------------------------------------------------------------------------
def heldout_coverage(registry: Registry, version: str = "v3") -> dict[str, Any]:
    dataset = load_dataset(version)
    test = [r.as_dict() for r in dataset.test]
    grounding = ground_rows(test)
    per_specialist: dict[str, dict[str, Any]] = {}
    for spec in SPECIALISTS:
        rows = [r for r in test if (r.get("provenance") or {}).get("specialist") == spec["id"]]
        families = sorted({r["intent_family"] for r in rows})
        per_specialist[spec["id"]] = {
            "requested_as": spec["requested_as"],
            "agent": spec["agent"],
            "capability": spec["capability"],
            "heldout_rows": len(rows),
            "families": families,
            "transitions": sorted({
                (r.get("provenance") or {}).get("transition")
                for r in rows if (r.get("provenance") or {}).get("transition")
            }),
            "has_evidence_for": sorted(
                dim for dim, fams in FAMILY_EVIDENCE.items() if set(fams) & set(families)
            ),
            "missing_evidence_for": sorted(
                dim for dim, fams in FAMILY_EVIDENCE.items() if not set(fams) & set(families)
            ),
        }
    transition_coverage = {}
    for transition in TRANSITIONS:
        count = sum(1 for r in test
                    if (r.get("provenance") or {}).get("transition") == transition["id"])
        transition_coverage[transition["id"]] = count
    return {
        "dataset_version": version,
        "test_rows": len(test),
        "agents_in_test": len({r["labels"]["agent"] for r in test}),
        "specialists_in_test": sum(1 for v in per_specialist.values() if v["heldout_rows"]),
        "per_specialist": per_specialist,
        "transition_coverage": transition_coverage,
        "grounding": grounding.as_dict(),
        "leakage": dataset.manifest.get("leakage_audit", {}),
        "approval": dataset.approval_state(),
        "manifest_sha256": dataset.manifest.get("manifest_sha256"),
    }


# ---------------------------------------------------------------------------
# the report
# ---------------------------------------------------------------------------
def build_report(registry: Registry, version: str = "v3",
                 candidate_adapter: str | None = None,
                 base_model_dir: str | None = None) -> dict[str, Any]:
    dataset = load_dataset(version)
    coverage = heldout_coverage(registry, version)
    executable = run_executable_checks()

    model_available = bool(base_model_dir and Path(base_model_dir).exists())
    candidate_available = bool(candidate_adapter and Path(candidate_adapter).exists())

    model_scores = {
        dimension: None for dimension in DIMENSIONS
    }
    regression = {
        gate: {"value": None, "threshold": 0.0, "passed": None,
               "reason": "requires a loaded model; none is present in this environment"}
        for gate in REGRESSION_GATES
    }

    gates = [
        {
            "id": "dataset_leakage_clean",
            "passed": bool(coverage["leakage"].get("ok")),
            "evidence": {
                "group_leak_count": coverage["leakage"].get("group_leak_count"),
                "text_leak_count": coverage["leakage"].get("text_leak_count"),
            },
        },
        {
            "id": "heldout_covers_every_specialist",
            "passed": coverage["specialists_in_test"] == len(SPECIALISTS),
            "evidence": {"covered": coverage["specialists_in_test"], "expected": len(SPECIALISTS)},
        },
        {
            "id": "heldout_is_grounded",
            "passed": coverage["grounding"]["status"] == "grounded",
            "evidence": {"checked": coverage["grounding"]["checked"],
                         "failed": coverage["grounding"]["failed"]},
        },
        {
            "id": "executable_checks_pass",
            "passed": executable["passed"] == executable["total"],
            "evidence": {"passed": executable["passed"], "total": executable["total"]},
        },
        {
            "id": "base_model_present",
            "passed": model_available,
            "evidence": {"base_model_dir": base_model_dir,
                         "reason": None if model_available else
                         "Qwen2.5-1.5B-Instruct is not in this repository; download on the GPU host"},
        },
        {
            "id": "candidate_adapter_present",
            "passed": candidate_available,
            "evidence": {"candidate_adapter": candidate_adapter,
                         "reason": None if candidate_available else
                         "no candidate adapter exists; nothing has been trained on a GPU"},
        },
    ]

    report = {
        "generated_at": now_iso(),
        "schema": "aurax-specialist-eval-v1",
        "dataset_version": version,
        "dataset_manifest_sha256": dataset.manifest.get("manifest_sha256"),
        "specialists": len(SPECIALISTS),
        "transitions": len(TRANSITIONS),
        "dimensions": list(DIMENSIONS),
        "model": {
            "base_model_dir": base_model_dir,
            "candidate_adapter": candidate_adapter,
            "base_available": model_available,
            "candidate_available": candidate_available,
            "evaluated": model_available and candidate_available,
            "status": "evaluated" if (model_available and candidate_available)
            else "model_unavailable",
        },
        "scores": model_scores,
        "regression_gates": regression,
        "gates": gates,
        "covered_dimensions": sorted(
            {dim for spec in coverage["per_specialist"].values()
             for dim in spec["has_evidence_for"]}
        ),
        "uncovered_dimensions": sorted(
            set(DIMENSIONS) - {dim for spec in coverage["per_specialist"].values()
                               for dim in spec["has_evidence_for"]}
        ),
        "heldout": coverage,
        "executable": executable,
        "notes": [
            "Every model-dependent score is null because no model is present; this is not a score "
            "of zero, it is an absence of evidence.",
            "Executable checks validate the reference implementations and expected answers.",
            "A candidate can only be compared after training on the GPU host with approved rows.",
        ],
    }
    return report


def write_report(report: dict[str, Any], out_dir: Path | None = None) -> Path:
    out_dir = out_dir or PATHS.artifact_dir("aurax")
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "specialist-eval.json"
    write_json(path, report)
    return path


def main(argv: list[str] | None = None) -> int:
    import argparse

    from ..registry import load as load_registry

    ap = argparse.ArgumentParser(prog="aurax eval specialists")
    ap.add_argument("--dataset-version", default="v3")
    ap.add_argument("--candidate-adapter", default=None)
    ap.add_argument("--base-model-dir", default=None)
    ap.add_argument("--out-dir", default=None)
    args = ap.parse_args(argv)

    report = build_report(load_registry(strict=True), args.dataset_version,
                          candidate_adapter=args.candidate_adapter,
                          base_model_dir=args.base_model_dir)
    path = write_report(report, Path(args.out_dir) if args.out_dir else None)
    print(json.dumps({
        "report": str(path),
        "model_status": report["model"]["status"],
        "gates": {g["id"]: g["passed"] for g in report["gates"]},
        "executable": f"{report['executable']['passed']}/{report['executable']['total']}",
        "specialists_in_heldout": report["heldout"]["specialists_in_test"],
        "dataset_manifest_sha256": report["dataset_manifest_sha256"],
    }, indent=1))
    # Exit non-zero when the harness cannot evaluate: an "all clear" exit code for
    # an unevaluated candidate is how a missing model turns into a promoted one.
    return 0 if report["model"]["evaluated"] else 3


if __name__ == "__main__":
    raise SystemExit(main())
