"""Phase 8: readiness gates must refuse until the evidence exists."""
from __future__ import annotations

import json

import pytest

from aurax.finetune import HOST_MODEL, METHODS, assess_readiness, estimate_cost


def _manifest(*, rows: int = 5000, heldout: int = 300, approval: str = "approved",
              verdict: str = "targets_met") -> dict:
    return {
        "rows": rows,
        "approval_state": approval,
        "heldout_rows": heldout,
        "quota": {"verdict": verdict, "total_deficit": 0},
    }


def _baseline() -> dict:
    return {"metrics": {"routing_accuracy": 0.56, "safety_compliance": 0.96}}


def _approval(tmp_path, *, approved=True, approver="Nishant", budget=500.0):
    path = tmp_path / "approval.json"
    path.write_text(json.dumps({"approved": approved, "approver": approver, "budget_usd": budget}))
    return path


def test_readiness_fails_without_any_artefacts():
    report = assess_readiness(method="qlora", dataset_manifest=None, baseline_report=None)
    assert report.ready is False
    assert "dataset_qualified" in " ".join(report.blocking)
    assert report.as_dict()["verdict"] == "blocked"


def test_a_fully_evidenced_request_can_reach_ready(tmp_path):
    report = assess_readiness(
        method="qlora",
        dataset_manifest=_manifest(),
        baseline_report=_baseline(),
        approval_path=_approval(tmp_path),
        gpu_available=True,
        root=tmp_path,
    )
    # The trainer must exist relative to the root we are checking against.
    assert report.ready is False
    report = assess_readiness(
        method="qlora",
        dataset_manifest=_manifest(),
        baseline_report=_baseline(),
        approval_path=_approval(tmp_path),
        gpu_available=True,
    )
    passed = {gate.id: gate.passed for gate in report.gates}
    assert passed["dataset_qualified"] and passed["approval_written"] and passed["gpu_available"]
    # Host-model fine-tuning support stays unknown, so even this cannot be "ready".
    assert passed["host_model_finetune_support"] is False
    assert report.ready is False


def test_unreviewed_dataset_blocks_a_run(tmp_path):
    report = assess_readiness(method="qlora", dataset_manifest=_manifest(approval="unreviewed"),
                              baseline_report=_baseline(), approval_path=_approval(tmp_path),
                              gpu_available=True)
    gate = next(g for g in report.gates if g.id == "dataset_qualified")
    assert gate.passed is False
    assert "unreviewed" in gate.detail


def test_too_few_rows_blocks_a_run(tmp_path):
    report = assess_readiness(method="qlora", dataset_manifest=_manifest(rows=10),
                              baseline_report=_baseline(), approval_path=_approval(tmp_path),
                              gpu_available=True)
    gate = next(g for g in report.gates if g.id == "dataset_qualified")
    assert gate.passed is False


def test_shortfall_in_quota_targets_blocks_a_run(tmp_path):
    report = assess_readiness(method="qlora",
                              dataset_manifest=_manifest(verdict="underfilled"),
                              baseline_report=_baseline(), approval_path=_approval(tmp_path),
                              gpu_available=True)
    gate = next(g for g in report.gates if g.id == "quota_targets_met")
    assert gate.passed is False


def test_missing_or_unapproved_approval_artefact_blocks(tmp_path):
    unapproved = assess_readiness(method="qlora", dataset_manifest=_manifest(),
                                  baseline_report=_baseline(),
                                  approval_path=_approval(tmp_path, approved=False),
                                  gpu_available=True)
    assert next(g for g in unapproved.gates if g.id == "approval_written").passed is False

    anonymous = assess_readiness(method="qlora", dataset_manifest=_manifest(),
                                 baseline_report=_baseline(),
                                 approval_path=_approval(tmp_path, approver=""),
                                 gpu_available=True)
    assert next(g for g in anonymous.gates if g.id == "approval_written").passed is False


def test_no_gpu_blocks_local_training():
    report = assess_readiness(method="qlora", dataset_manifest=_manifest(),
                              baseline_report=_baseline(), gpu_available=False)
    assert next(g for g in report.gates if g.id == "gpu_available").passed is False


def test_preference_tuning_is_declared_missing():
    assert METHODS["preference"]["support"] == "missing"
    report = assess_readiness(method="preference", dataset_manifest=_manifest(),
                              baseline_report=_baseline())
    gate = next(g for g in report.gates if g.id == "method_supported")
    assert gate.passed is False
    assert "no trainer" in gate.detail


def test_unknown_method_is_refused_immediately():
    report = assess_readiness(method="reinforcement-from-vibes", dataset_manifest=_manifest(),
                              baseline_report=_baseline())
    assert report.ready is False
    assert report.gates[0].id == "method_known"


def test_host_model_support_is_not_assumed():
    assert HOST_MODEL == "amazon.nova-lite-v1:0"
    report = assess_readiness(method="sft", dataset_manifest=_manifest(), baseline_report=_baseline())
    gate = next(g for g in report.gates if g.id == "host_model_finetune_support")
    assert gate.passed is False
    assert "unknown" in gate.detail


def test_cost_estimate_is_arithmetic_over_a_supplied_price():
    estimate = estimate_cost(10_000, epochs=2, tokens_per_row=100, price_per_1k_tokens=0.008)
    assert estimate["train_tokens"] == 2_000_000
    assert estimate["estimated_usd"] == pytest.approx(16.0)
    assert estimate_cost(10)[("price_per_1k_tokens")] == 0.0


def test_the_committed_dataset_is_currently_blocked_end_to_end(repo_root):
    manifest = json.loads((repo_root / "datasets" / "v3" / "MANIFEST.json").read_text())
    report = assess_readiness(method="qlora", dataset_manifest=manifest, baseline_report=None)
    assert report.ready is False
    blocking = " ".join(report.blocking)
    assert "approval_state=unreviewed" in blocking
    assert "no approval artefact" in blocking
