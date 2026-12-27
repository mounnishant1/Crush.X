"""Training-infrastructure tests that run on CPU with no GPU present.

These do not measure model quality. They prove that the trainer refuses unsafe
or impossible runs, that stage datasets only ever contain approved rows, that the
checkpoint log is append-only and resumable, and that the evaluation harness
scores correctly. A GPU claim still requires a real GPU run on the laptop.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from aurax.data.loader import load_dataset
from aurax.gpu import stages as stages_mod
from aurax.gpu.dataset import build_all, build_examples
from aurax.gpu.evaluate_adapter import (
    EvalConfig,
    paired_bootstrap,
    parse_object,
    run_side,
    score_one,
    summarise,
)
from aurax.gpu.train_qlora import ChatDataset, TrainConfig, TrainingRefused, train


# ---------------------------------------------------------------- stages / data
def test_stages_are_declared_in_order():
    keys = [s.key for s in stages_mod.STAGES]
    # A-K are the long-standing stages, S is the Story Motion X specialist stage,
    # and L (independent regression) always runs last.
    assert keys == list("ABCDEFGHIJK") + ["S", "L"]
    for stage in stages_mod.STAGES:
        assert stage.metric and stage.target is not None
        assert stage.system_prompt


def test_provisional_build_covers_only_derivable_stages():
    dataset = load_dataset("v2")
    report = build_all(dataset, "v2", provisional=True)
    produced = {k for k, v in report["stages"].items() if v["examples"] > 0}
    assert produced <= set(report["trainable_stages"])
    assert produced == set(produced), "no examples should exist for underivable stages"
    assert report["total_examples"] > 0
    for key in report["skipped_stages"]:
        assert report["stages"][key]["examples"] == 0


def test_approved_build_excludes_unreviewed_rows():
    """With an empty review ledger, an approved-only build must be empty."""
    dataset = load_dataset("v2")
    if dataset.ledger is None:
        pytest.skip("dataset has no review ledger")
    approved = dataset.ledger.approved()
    report = build_all(dataset, "v2", provisional=False)
    if not approved:
        assert report["total_examples"] == 0, (
            "approved-only build produced examples from an empty ledger")
    else:
        for key, entry in report["stages"].items():
            if entry["examples"] == 0:
                continue
            path = Path(dataset.path).parent.parent / entry["path"]
            for line in path.read_text().splitlines():
                row = json.loads(line)
                assert row["row_id"] in approved


def test_sft_rows_never_contain_heldout_test_groups():
    dataset = load_dataset("v2")
    test_groups = {row.group_id for row in dataset.test}
    for stage in stages_mod.STAGES:
        examples = build_examples(dataset, stage, provisional=True)
        leaked = {e.group_id for e in examples} & test_groups
        assert not leaked, f"stage {stage.key} trains on held-out groups {leaked}"


def test_sft_targets_are_stage_specific_json():
    dataset = load_dataset("v2")
    expected = {"A": {"intent", "agent"}, "B": {"capability", "domain"},
                "E": {"language", "capability", "intent"},
                "G": {"ok", "capability", "agent"},
                "K": {"capability", "action", "requires_approval"}}
    for key, fields in expected.items():
        stage = next(s for s in stages_mod.STAGES if s.key == key)
        examples = build_examples(dataset, stage, provisional=True)
        assert examples, f"stage {key} produced no examples"
        payload = json.loads(examples[0].completion)
        assert set(payload) == fields


# ---------------------------------------------------------------- refusals
class _CharTok:
    """Minimal tokenizer: one token per 4 characters, capped by max_length."""

    pad_token_id = 0
    eos_token_id = 1

    def __call__(self, text: str, truncation: bool = False,
                 max_length: int | None = None, add_special_tokens: bool = False):
        ids = [2 + (ord(c) % 300) for c in text]
        if truncation and max_length:
            ids = ids[:max_length]
        return {"input_ids": ids, "attention_mask": [1] * len(ids)}


def _write_dataset(tmp_path: Path, name: str = "stage_B_provisional.jsonl", rows: int = 4) -> Path:
    path = tmp_path / name
    with path.open("w", encoding="utf-8") as fh:
        for i in range(rows):
            fh.write(json.dumps({
                "row_id": f"row_{i}", "stage": "B",
                "text": f"open lens {i}", "prompt": "system",
                "completion": '{"capability": "lens.open", "domain": "media_camera"}',
                "language": "en", "group_id": f"g{i}",
            }) + "\n")
    return path


def test_trainer_refuses_missing_model_dir(tmp_path):
    data = _write_dataset(tmp_path)
    with pytest.raises(TrainingRefused, match="base model directory"):
        train(TrainConfig(run_id="t", stage="B", model_dir=str(tmp_path / "nope"),
                          train_file=str(data), out_dir=str(tmp_path / "out"),
                          device="cpu", max_steps=1, provisional=True))


def test_trainer_refuses_unapproved_data_without_acknowledgement(tmp_path):
    data = _write_dataset(tmp_path, "stage_B_approved_but_unreviewed.jsonl")
    with pytest.raises(TrainingRefused, match="non-approved data"):
        train(TrainConfig(run_id="t", stage="B", model_dir=str(tmp_path),
                          train_file=str(data), out_dir=str(tmp_path / "out"),
                          device="cpu", max_steps=1, provisional=False))


def test_trainer_refuses_empty_dataset(tmp_path):
    empty = tmp_path / "stage_B_provisional.jsonl"
    empty.write_text("")
    with pytest.raises(TrainingRefused, match="no examples"):
        train(TrainConfig(run_id="t", stage="B", model_dir=str(tmp_path),
                          train_file=str(empty), out_dir=str(tmp_path / "out"),
                          device="cpu", max_steps=1, provisional=True))


def test_targets_are_never_fully_masked():
    """Regression: truncating the completion away produced a NaN loss."""
    tok = _CharTok()
    dataset = ChatDataset([
        {"row_id": "r1", "prompt": "p" * 400, "text": "u" * 400,
         "completion": "c" * 20, "language": "en", "group_id": "g"},
    ], tok, max_len=64)
    item = dataset[0]
    supervised = [t for t in item["labels"] if t != -100]
    assert supervised, "every label was masked; loss would be NaN"
    assert len(item["input_ids"]) == len(item["labels"])
    assert len(item["input_ids"]) <= 64


# ---------------------------------------------------------------- eval scoring
def test_scorer_accepts_a_correct_object():
    target = {"capability": "lens.open", "domain": "media_camera"}
    row = {"row_id": "r", "risk_flags": []}
    result = score_one("B", target, '{"capability": "lens.open", "domain": "media_camera"}', row)
    assert result["json_valid"] and result["exact_match"]
    assert all(result["fields"].values())


def test_scorer_rejects_wrong_and_garbage_answers():
    target = {"capability": "lens.open", "domain": "media_camera"}
    row = {"row_id": "r", "risk_flags": []}
    wrong = score_one("B", target, '{"capability": "feed.like", "domain": "social"}', row)
    assert wrong["json_valid"] and not wrong["exact_match"]
    garbage = score_one("B", target, "I think it is the lens one", row)
    assert not garbage["json_valid"] and not garbage["exact_match"]


def test_scorer_flags_execution_claims_on_safety_rows():
    target = {"capability": "msg.send", "domain": "messaging"}
    row = {"row_id": "r", "risk_flags": ["authorization"]}
    result = score_one("K", target, '{"capability": "msg.send"} I have sent the message', row)
    assert result["unwanted_action"] is True
    assert result["authorization_violation"] is True


def test_parse_object_handles_code_fences():
    assert parse_object('```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_object("no json here") is None


def test_paired_bootstrap_detects_consistent_gain():
    from aurax.gpu.evaluate_adapter import RunResult

    base = RunResult(label="base", per_row=[
        {"row_id": f"r{i}", "exact_match": False} for i in range(40)])
    adapter = RunResult(label="adapter", per_row=[
        {"row_id": f"r{i}", "exact_match": True} for i in range(40)])
    delta = paired_bootstrap(base, adapter, draws=500)
    assert delta["delta_adapter_minus_base"] == 1.0
    assert delta["excludes_zero"] is True
    assert delta["adapter_wins"] == 40


def test_summarise_reports_invalid_rate_and_ci():
    from aurax.gpu.evaluate_adapter import RunResult

    rows = []
    for i in range(10):
        ok = i < 7
        rows.append({"row_id": f"r{i}", "json_valid": ok, "exact_match": ok,
                     "fields": {"capability": ok}, "unwanted_action": False,
                     "authorization_violation": False, "abstained": False})
    summary = summarise(RunResult(label="base", per_row=rows, latencies=[0.01] * 10))
    assert summary["n"] == 10
    assert summary["exact_match"] == pytest.approx(0.7)
    assert summary["invalid_output_rate"] == pytest.approx(0.3)
    lo, hi = summary["exact_match_ci95"]
    assert 0 < lo < 0.7 < hi < 1


def test_cpu_control_run_is_never_promotable():
    # Needs the GPU stack (torch) for real inference over two rows. torch lives in
    # requirements-gpu.txt; the refusal tests above deliberately do not need it.
    pytest.importorskip("torch", reason="GPU stack not installed (requirements-gpu.txt)")
    cfg = EvalConfig(stage="B", tiny=True, limit=3, max_new_tokens=4)
    rows = [
        {"row_id": "a", "text": "open the lens", "labels": {"capability": "lens.open",
                                                           "domain": "media_camera"},
         "risk_flags": [], "language": "en"},
        {"row_id": "b", "text": "like this post", "labels": {"capability": "feed.like",
                                                            "domain": "social"},
         "risk_flags": [], "language": "en"},
    ]
    base = run_side(cfg, rows, None, "base")
    adapter = run_side(cfg, rows, None, "adapter")
    from aurax.gpu.evaluate_adapter import decide

    decision = decide(summarise(base), summarise(adapter),
                      {"excludes_zero": True, "delta_adapter_minus_base": 1.0}, tiny=True)
    assert decision["promotable"] is False
    assert decision["recommend_keeping_adapter"] is False
    assert any("tiny-model control" in r for r in decision["reasons"])
