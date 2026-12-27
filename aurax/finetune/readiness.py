"""Fine-tuning readiness: refuse to train until the evidence exists.

The programme allows SFT / LoRA / QLoRA / preference adapters "where actually
supported", and requires a baseline evaluation, a qualified dataset, a cost
estimate and explicit approval before any run.

This module is the checklist, not the trainer. It inspects what is really in the
repository and refuses on the first missing precondition, with a reason for each
gate. Nothing here can approve itself: the approval gate reads a written artefact
that names a human.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

from ..config import PATHS

#: method -> support state and the artefact that would have to exist
METHODS: dict[str, dict[str, Any]] = {
    "sft": {
        "support": "implemented",
        "trainer": "aurax/gpu/train_qlora.py",
        "note": "supervised fine-tuning is what the QLoRA trainer does; adapters are PeftModel LoRA.",
    },
    "lora": {
        "support": "implemented",
        "trainer": "aurax/gpu/train_qlora.py",
        "note": "LoRA adapters with configurable r/alpha/dropout; 4-bit or bf16/fp16 base.",
    },
    "qlora": {
        "support": "implemented",
        "trainer": "aurax/gpu/train_qlora.py",
        "note": "nf4 double-quantised base weights with LoRA adapters.",
    },
    "preference": {
        "support": "missing",
        "trainer": None,
        "note": "no DPO/ORPO/KTO trainer exists in this repository; a preference run cannot be claimed.",
    },
}

#: A run on this host model would have to be quoted by the provider first.
HOST_MODEL = "amazon.nova-lite-v1:0"
HOST_MODEL_FINETUNE_SUPPORT = "unknown"

MIN_APPROVED_ROWS = 500
MIN_HELDOUT_ROWS = 50
DEFAULT_COST_PER_1K_TOKENS = 0.0


@dataclass
class Gate:
    id: str
    passed: bool
    detail: str

    def as_dict(self) -> dict[str, Any]:
        return {"id": self.id, "passed": self.passed, "detail": self.detail}


@dataclass
class ReadinessReport:
    method: str
    gates: list[Gate] = field(default_factory=list)
    estimate: dict[str, Any] = field(default_factory=dict)

    @property
    def ready(self) -> bool:
        return all(gate.passed for gate in self.gates)

    @property
    def blocking(self) -> list[str]:
        return [f"{gate.id}: {gate.detail}" for gate in self.gates if not gate.passed]

    def as_dict(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "ready": self.ready,
            "gates": [gate.as_dict() for gate in self.gates],
            "blocking": self.blocking,
            "estimate": self.estimate,
            "verdict": "ready_to_request_approval" if self.ready else "blocked",
        }


def _gate(gate_id: str, passed: bool, detail: str) -> Gate:
    return Gate(id=gate_id, passed=bool(passed), detail=detail)


def _load_json(path: Path) -> dict[str, Any] | None:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def estimate_cost(rows: int, *, epochs: int = 1, tokens_per_row: int = 120,
                  price_per_1k_tokens: float = DEFAULT_COST_PER_1K_TOKENS) -> dict[str, Any]:
    """Token and cost model for a run. Prices must be supplied by a human quote."""
    total_tokens = rows * epochs * tokens_per_row
    return {
        "rows": rows,
        "epochs": epochs,
        "tokens_per_row": tokens_per_row,
        "train_tokens": total_tokens,
        "price_per_1k_tokens": price_per_1k_tokens,
        "estimated_usd": round(total_tokens / 1000 * price_per_1k_tokens, 6),
        "note": "price is an input, not an assumption; 0 means the quote is missing",
    }


def assess_readiness(
    *,
    method: str,
    dataset_manifest: Mapping[str, Any] | None,
    baseline_report: Mapping[str, Any] | None,
    approval_path: Path | None = None,
    gpu_available: bool | None = None,
    root: Path | None = None,
    price_per_1k_tokens: float = DEFAULT_COST_PER_1K_TOKENS,
) -> ReadinessReport:
    """Evaluate every precondition for a training run."""
    root = Path(root) if root is not None else Path(PATHS.root)
    spec = METHODS.get(method.lower())
    report = ReadinessReport(method=method.lower())

    if spec is None:
        report.gates.append(_gate("method_known", False, f"unknown method '{method}'"))
        return report
    trainer = spec.get("trainer")
    trainer_exists = bool(trainer) and (root / str(trainer)).is_file()
    report.gates.append(_gate(
        "method_supported",
        spec["support"] == "implemented" and trainer_exists,
        spec["note"] if trainer_exists else f"no trainer at {trainer}",
    ))

    # -- dataset -------------------------------------------------------
    manifest = dict(dataset_manifest or {})
    quota = dict(manifest.get("quota") or {})
    approval_state = str(manifest.get("approval_state", "unknown"))
    rows = int(manifest.get("rows") or (manifest.get("counts") or {}).get("after_dedupe") or 0)
    split_counts = dict((manifest.get("split") or {}).get("counts") or {})
    heldout = int(manifest.get("heldout_rows") or split_counts.get("test") or 0)
    if dataset_manifest is None:
        report.gates.append(_gate("dataset_qualified", False, "no dataset manifest supplied"))
    else:
        approved = approval_state == "approved"
        enough = rows >= MIN_APPROVED_ROWS
        report.gates.append(_gate(
            "dataset_qualified",
            approved and enough,
            f"approval_state={approval_state}, rows={rows} (need approved and >= {MIN_APPROVED_ROWS})",
        ))
        report.gates.append(_gate(
            "heldout_present",
            heldout >= MIN_HELDOUT_ROWS,
            f"heldout_rows={heldout} (need >= {MIN_HELDOUT_ROWS})",
        ))
        if quota:
            report.gates.append(_gate(
                "quota_targets_met",
                quota.get("verdict") == "targets_met",
                f"quota verdict={quota.get('verdict')}, deficit={quota.get('total_deficit')}",
            ))
    report.estimate = estimate_cost(rows, price_per_1k_tokens=price_per_1k_tokens)

    # -- baseline ------------------------------------------------------
    metrics = dict((baseline_report or {}).get("metrics") or {})
    if not metrics:
        report.gates.append(_gate("baseline_evaluated", False, "no offline baseline report supplied"))
    else:
        report.gates.append(_gate(
            "baseline_evaluated",
            "routing_accuracy" in metrics and "safety_compliance" in metrics,
            "baseline report carries routing and safety metrics",
        ))

    # -- approval ------------------------------------------------------
    approval = _load_json(approval_path) if approval_path else None
    if approval is None:
        report.gates.append(_gate("approval_written", False,
                                  "no approval artefact; paid training needs a named human approver"))
    else:
        report.gates.append(_gate(
            "approval_written",
            bool(approval.get("approved")) and bool(approval.get("approver")) and bool(approval.get("budget_usd")),
            f"approved={approval.get('approved')}, approver={approval.get('approver')!r}, "
            f"budget_usd={approval.get('budget_usd')!r}",
        ))

    # -- hardware / host model ----------------------------------------
    if gpu_available is None:
        gpu_available = False
    report.gates.append(_gate("gpu_available", bool(gpu_available),
                              "no CUDA device in this environment; a real run needs one"))

    report.gates.append(_gate(
        "host_model_finetune_support",
        HOST_MODEL_FINETUNE_SUPPORT == "supported",
        f"{HOST_MODEL} fine-tuning support is {HOST_MODEL_FINETUNE_SUPPORT} as of this checkout; "
        "a quote from the provider is required before planning it",
    ))
    return report


__all__ = [
    "DEFAULT_COST_PER_1K_TOKENS",
    "Gate",
    "HOST_MODEL",
    "METHODS",
    "ReadinessReport",
    "assess_readiness",
    "estimate_cost",
]
