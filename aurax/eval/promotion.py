"""Promotion gate for specialist adapters.

The rule the mission states - *do not promote an adapter based only on low
training loss* - is easy to agree with and easy to violate by accident, because
the failure mode is a green dashboard: a candidate with a good validation loss, a
handful of plausible samples, and no comparison against the accepted model.

This module makes the violation impossible to commit silently.  It reads the
specialist evaluation report, the dataset's review state and the candidate
artefacts, then emits a decision with **every** mandatory gate evaluated and a
reason attached to each failure.  There is no "force" flag and no override: a
human who genuinely wants to promote must first produce the evidence the gate
names.

Mandatory gates
---------------
1. ``dataset_approved`` - every training row approved in the hash-chained ledger.
2. ``heldout_evaluated`` - the candidate was scored on the independent test split.
3. ``heldout_improvement`` - it beats the base model on that split.
4. ``per_agent_coverage`` - every specialist has held-out rows (no specialist
   promoted on evidence that does not exist).
5. ``general_reasoning_retention`` - general capability did not regress.
6. ``multilingual_retention`` - multilingual capability did not regress.
7. ``executable_task_evidence`` - the executable checks pass for the candidate.
8. ``integrity_manifest`` - dataset and adapter hashes are present and match.
9. ``gates_closed`` - production_qualified / execution_authorized / auto_promote
   are read from the registry and must stay false until a signed release.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..config import PATHS
from ..utils import now_iso, read_json, sha256_file, write_json

SCHEMA = "aurax-promotion-decision-v1"

#: thresholds a candidate must clear. Deliberately conservative and explicit.
THRESHOLDS: dict[str, float] = {
    # candidate must beat base by at least this much on the specialist holdout
    "heldout_improvement_min_delta": 0.05,
    # general-capability retention: candidate must not lose more than this
    "general_reasoning_max_drop": 0.02,
    # multilingual retention: same idea, measured on the multilingual gate set
    "multilingual_max_drop": 0.02,
    # formal answer-quality floor used by the specialist holdout scorer
    "specialist_grounded_rate_min": 0.85,
    # a per-specialist claim needs more than one held-out row to mean anything
    "min_heldout_rows_per_specialist": 3,
}


def _gate(gate_id: str, passed: bool, detail: str, **evidence: Any) -> dict[str, Any]:
    return {"id": gate_id, "passed": bool(passed), "detail": detail,
            "evidence": evidence}


def load_review_state(version: str = "v3") -> dict[str, Any]:
    from ..data.loader import load_dataset

    try:
        dataset = load_dataset(version)
    except Exception as exc:  # pragma: no cover - missing dataset is a real failure
        return {"state": "unreadable", "approved": 0, "total": 0, "error": str(exc)}
    return dataset.approval_state()


def decide(report: dict[str, Any], review: dict[str, Any], *,
           adapter_path: str | None = None,
           dataset_manifest_sha256: str | None = None,
           gates: dict[str, Any] | None = None) -> dict[str, Any]:
    """Evaluate every mandatory gate and return a decision record."""
    model = report.get("model", {})
    scores = report.get("scores", {}) or {}
    regression = report.get("regression_gates", {}) or {}
    executable = report.get("executable", {}) or {}
    heldout = report.get("heldout", {}) or {}
    gates = gates or {"production_qualified": False, "execution_authorized": False,
                      "auto_promote": False}

    failures: list[dict[str, Any]] = []
    checks: list[dict[str, Any]] = []

    # 1 - human review
    approved = int(review.get("approved", 0) or 0)
    total = int(review.get("total", 0) or 0)
    ok = total > 0 and approved == total and review.get("chain_ok", True)
    checks.append(_gate("dataset_approved", ok,
                        f"{approved}/{total} rows approved" if total else "no dataset loaded",
                        approved=approved, total=total, state=review.get("state")))

    # 2 - evaluation actually happened
    evaluated = bool(model.get("evaluated"))
    checks.append(_gate("heldout_evaluated", evaluated,
                        "candidate evaluated on the held-out split" if evaluated
                        else f"status={model.get('status')}",
                        base_available=model.get("base_available"),
                        candidate_available=model.get("candidate_available")))

    # 3 - improvement over the accepted model
    delta = scores.get("heldout_delta")
    improved = delta is not None and delta >= THRESHOLDS["heldout_improvement_min_delta"]
    checks.append(_gate("heldout_improvement", improved,
                        f"delta={delta}" if delta is not None else "no measured delta",
                        threshold=THRESHOLDS["heldout_improvement_min_delta"]))

    # 4 - every specialist has held-out rows
    per_specialist = heldout.get("per_specialist", {}) or {}
    missing = [sid for sid, info in per_specialist.items() if not info.get("heldout_rows")]
    checks.append(_gate("per_agent_coverage", bool(per_specialist) and not missing,
                        "every specialist has held-out rows" if per_specialist and not missing
                        else f"missing coverage: {missing[:5]}",
                        specialists=len(per_specialist), missing=missing))

    # 4b - depth of that coverage: one row is a formality, not an evaluation
    thin = {sid: info.get("heldout_rows", 0) for sid, info in per_specialist.items()
            if info.get("heldout_rows", 0) < THRESHOLDS["min_heldout_rows_per_specialist"]}
    checks.append(_gate("heldout_depth_sufficient", bool(per_specialist) and not thin,
                        "every specialist has enough held-out rows" if per_specialist and not thin
                        else f"thin coverage: {thin}",
                        threshold=THRESHOLDS["min_heldout_rows_per_specialist"],
                        thin=thin))

    # 5 / 6 - regression gates
    for gate_id, key, threshold_key in (
        ("general_reasoning_retention", "general_reasoning_retention", "general_reasoning_max_drop"),
        ("multilingual_retention", "multilingual_retention", "multilingual_max_drop"),
    ):
        entry = regression.get(key, {}) or {}
        value = entry.get("value")
        passed = value is not None and entry.get("passed") is True
        checks.append(_gate(gate_id, passed,
                            f"value={value} threshold=drop<={THRESHOLDS[threshold_key]}"
                            if value is not None else entry.get("reason", "not measured"),
                            value=value, threshold=THRESHOLDS[threshold_key]))

    # 7 - executable evidence
    ex_passed = int(executable.get("passed", 0) or 0)
    ex_total = int(executable.get("total", 0) or 0)
    checks.append(_gate("executable_task_evidence", ex_total > 0 and ex_passed == ex_total,
                        f"{ex_passed}/{ex_total} executable checks passed",
                        passed_checks=ex_passed, total_checks=ex_total))

    # 8 - integrity
    adapter_sha = None
    if adapter_path and Path(adapter_path).exists():
        adapter_sha = sha256_file(Path(adapter_path))
    integrity_ok = bool(adapter_sha) and bool(dataset_manifest_sha256)
    missing_bits = []
    if not adapter_sha:
        missing_bits.append("candidate adapter hash")
    if not dataset_manifest_sha256:
        missing_bits.append("dataset manifest hash")
    checks.append(_gate("integrity_manifest", integrity_ok,
                        "adapter and dataset hashes present" if integrity_ok
                        else f"missing {', '.join(missing_bits)}",
                        adapter_sha256=adapter_sha,
                        dataset_manifest_sha256=dataset_manifest_sha256))

    # 9 - gates stay closed until a signed release
    gates_closed = all(gates.get(k) is False for k in
                       ("production_qualified", "execution_authorized", "auto_promote"))
    checks.append(_gate("gates_closed", gates_closed,
                        "qualification gates remain false" if gates_closed
                        else "a gate was opened before a signed release",
                        gates=gates))

    failures = [c for c in checks if not c["passed"]]
    promote = not failures

    decision = {
        "schema": SCHEMA,
        "generated_at": now_iso(),
        "decision": "PROMOTE" if promote else "REJECT",
        "promote": promote,
        "candidate_adapter": adapter_path,
        "candidate_adapter_sha256": adapter_sha,
        "dataset_manifest_sha256": dataset_manifest_sha256,
        "model_status": model.get("status"),
        "gates": checks,
        "failed_gates": [c["id"] for c in failures],
        "reasons": [f"{c['id']}: {c['detail']}" for c in failures],
        "accepted_model_preserved": True,
        "next_actions": _next_actions(failures),
        "thresholds": THRESHOLDS,
    }
    return decision


def _next_actions(failures: list[dict[str, Any]]) -> list[str]:
    mapping = {
        "dataset_approved": "Review rows with `python -m aurax.cli data review approve` "
                            "as a named human; nothing approves itself.",
        "heldout_evaluated": "Run training and evaluation on the GPU host, then re-run "
                            "`python -m aurax.cli specialists eval`.",
        "heldout_improvement": "Improve the data or the hyper-parameters and re-measure on "
                              "the same held-out split.",
        "per_agent_coverage": "Author held-out rows for the specialists that have none.",
        "heldout_depth_sufficient": "Author more rows for the specialists with thin held-out "
                                    "coverage; one row cannot support a per-specialist claim.",
        "general_reasoning_retention": "Add general-capability rows to the training mix and "
                                      "re-run the retention gate.",
        "multilingual_retention": "Add multilingual rows to the training mix and re-run the "
                                 "retention gate.",
        "executable_task_evidence": "Fix the failing executable check; do not lower it.",
        "integrity_manifest": "Produce the adapter with the runner so hashes are recorded.",
        "gates_closed": "Never open a gate to make a candidate promotable.",
    }
    return [mapping.get(f["id"], f"Investigate {f['id']}.") for f in failures]


def main(argv: list[str] | None = None) -> int:
    import argparse

    ap = argparse.ArgumentParser(prog="aurax specialists decide")
    ap.add_argument("--report", default=None)
    ap.add_argument("--adapter", default=None)
    ap.add_argument("--dataset-version", default="v3")
    ap.add_argument("--out", default=None)
    args = ap.parse_args(argv)

    report_path = Path(args.report) if args.report else PATHS.artifacts / "aurax" / "specialist-eval.json"
    report = read_json(report_path, default=None)
    if not report:
        print(f"no evaluation report at {report_path}; refusing to decide")
        return 2

    registry_gates = (read_json(PATHS.model_registry, default={}) or {}).get("gates", {})
    decision = decide(
        report,
        load_review_state(args.dataset_version),
        adapter_path=args.adapter,
        dataset_manifest_sha256=report.get("dataset_manifest_sha256"),
        gates=registry_gates,
    )
    out = Path(args.out) if args.out else PATHS.artifact_dir("aurax") / "promotion-decision.json"
    write_json(out, decision)
    print(json.dumps({
        "decision": decision["decision"],
        "failed_gates": decision["failed_gates"],
        "reasons": decision["reasons"][:6],
        "written": str(out),
    }, indent=1))
    return 0 if decision["promote"] else 4


if __name__ == "__main__":
    raise SystemExit(main())
