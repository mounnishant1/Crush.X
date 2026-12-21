"""Evaluation metrics for routing models.

Deliberately blunt about the things that matter in production routing:

* **accepted-wrong rate** - of the predictions the system chose to accept, how
  many were wrong. This is the number a user experiences.
* **coverage / abstention** - how often it declines to answer.
* **unknown false acceptance** - how often an out-of-scope request gets a
  confident, wrong route.
* **calibration (ECE)** - whether the confidence can be trusted for gating.
* **per-family** - accuracy on sentence patterns never seen in training.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Sequence

import numpy as np
from sklearn.metrics import confusion_matrix, f1_score, precision_recall_fscore_support

from ..utils import bootstrap_ci, expected_calibration_error, wilson_interval


@dataclass
class RoutingEvaluation:
    label_space: str
    n: int
    accuracy: float
    macro_f1: float
    weighted_f1: float
    top3_accuracy: float
    accuracy_ci: tuple[float, float, float]
    macro_f1_ci: tuple[float, float, float]
    ece: float
    coverage: float
    accepted_wrong_rate: float
    accepted_accuracy: float
    abstention_rate: float
    threshold: float
    per_class: dict[str, dict[str, float]] = field(default_factory=dict)
    confusion_top: list[dict[str, Any]] = field(default_factory=list)
    by_family: dict[str, dict[str, float]] = field(default_factory=dict)
    by_language: dict[str, dict[str, float]] = field(default_factory=dict)
    extra: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "label_space": self.label_space,
            "n": self.n,
            "accuracy": round(self.accuracy, 4),
            "accuracy_ci95": [round(x, 4) for x in self.accuracy_ci],
            "macro_f1": round(self.macro_f1, 4),
            "macro_f1_ci95": [round(x, 4) for x in self.macro_f1_ci],
            "weighted_f1": round(self.weighted_f1, 4),
            "top3_accuracy": round(self.top3_accuracy, 4),
            "ece": round(self.ece, 4),
            "threshold": self.threshold,
            "coverage": round(self.coverage, 4),
            "accepted_accuracy": round(self.accepted_accuracy, 4),
            "accepted_wrong_rate": round(self.accepted_wrong_rate, 4),
            "abstention_rate": round(self.abstention_rate, 4),
            "per_class": self.per_class,
            "confusion_top": self.confusion_top,
            "by_family": self.by_family,
            "by_language": self.by_language,
            "extra": self.extra,
        }


def evaluate_predictions(
    y_true: Sequence[str],
    y_pred: Sequence[str],
    confidences: Sequence[float],
    probabilities: np.ndarray | None = None,
    labels: Sequence[str] | None = None,
    probability_classes: Sequence[str] | None = None,
    *,
    label_space: str = "capability",
    threshold: float = 0.5,
    families: Sequence[str] | None = None,
    languages: Sequence[str] | None = None,
    seed: int = 20261219,
) -> RoutingEvaluation:
    y_true = list(y_true)
    y_pred = list(y_pred)
    confidences = [float(c) for c in confidences]
    n = len(y_true)
    if n == 0:
        raise ValueError("cannot evaluate on zero rows")

    correct = [1 if t == p else 0 for t, p in zip(y_true, y_pred)]
    accuracy = sum(correct) / n
    label_set = list(labels) if labels is not None else sorted(set(y_true) | set(y_pred))
    macro_f1 = f1_score(y_true, y_pred, average="macro", labels=label_set, zero_division=0)
    weighted_f1 = f1_score(y_true, y_pred, average="weighted", labels=label_set, zero_division=0)

    top3 = 0.0
    prob_classes = list(probability_classes) if probability_classes is not None else label_set
    if probabilities is not None and probabilities.shape[1] >= 3 and prob_classes:
        class_ids = np.argsort(-probabilities, axis=1)[:, :3]
        top3 = float(np.mean([
            y_true[i] in {prob_classes[j] for j in class_ids[i] if j < len(prob_classes)}
            for i in range(n)
        ]))

    accepted_mask = [c >= threshold for c in confidences]
    accepted = sum(accepted_mask)
    accepted_correct = sum(1 for i in range(n) if accepted_mask[i] and correct[i])
    accepted_accuracy = accepted_correct / accepted if accepted else 0.0
    accepted_wrong = 1.0 - accepted_accuracy if accepted else 0.0

    precision, recall, f1, support = precision_recall_fscore_support(
        y_true, y_pred, labels=label_set, zero_division=0
    )
    per_class = {}
    for idx, label in enumerate(label_set):
        if support[idx] == 0 and precision[idx] == 0:
            continue
        lo, hi = wilson_interval(int(round(recall[idx] * support[idx])), int(support[idx]))
        per_class[label] = {
            "precision": round(float(precision[idx]), 4),
            "recall": round(float(recall[idx]), 4),
            "f1": round(float(f1[idx]), 4),
            "support": int(support[idx]),
            "recall_ci95": [round(lo, 4), round(hi, 4)],
        }

    cm = confusion_matrix(y_true, y_pred, labels=label_set)
    off_diagonal = [
        (int(cm[i, j]), label_set[i], label_set[j])
        for i in range(len(label_set)) for j in range(len(label_set)) if i != j and cm[i, j] > 0
    ]
    off_diagonal.sort(reverse=True)
    confusion_top = [
        {"count": count, "true": t, "predicted": p} for count, t, p in off_diagonal[:10]
    ]

    by_family = _group_breakdown(y_true, y_pred, families, "family") if families else {}
    by_language = _group_breakdown(y_true, y_pred, languages, "language") if languages else {}

    return RoutingEvaluation(
        label_space=label_space,
        n=n,
        accuracy=accuracy,
        macro_f1=float(macro_f1),
        weighted_f1=float(weighted_f1),
        top3_accuracy=top3,
        accuracy_ci=bootstrap_ci(correct, seed=seed),
        macro_f1_ci=bootstrap_ci([1.0 if c else 0.0 for c in correct], seed=seed),
        ece=expected_calibration_error(confidences, correct),
        coverage=accepted / n,
        accepted_wrong_rate=accepted_wrong,
        accepted_accuracy=accepted_accuracy,
        abstention_rate=1.0 - accepted / n,
        threshold=threshold,
        per_class=per_class,
        confusion_top=confusion_top,
        by_family=by_family,
        by_language=by_language,
    )


def _group_breakdown(y_true: Sequence[str], y_pred: Sequence[str], groups: Sequence[str],
                     name: str) -> dict[str, dict[str, float]]:
    buckets: dict[str, list[int]] = {}
    for t, p, g in zip(y_true, y_pred, groups):
        buckets.setdefault(g, []).append(1 if t == p else 0)
    out = {}
    for group, values in sorted(buckets.items()):
        lo, hi = wilson_interval(sum(values), len(values))
        out[group] = {
            "n": len(values),
            "accuracy": round(sum(values) / len(values), 4),
            "accuracy_ci95": [round(lo, 4), round(hi, 4)],
        }
    return out


def threshold_sweep(
    confidences: Sequence[float],
    correct: Sequence[int],
    thresholds: Sequence[float] = (0.0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9),
) -> list[dict[str, float]]:
    out = []
    n = len(confidences)
    for threshold in thresholds:
        accepted = [i for i, c in enumerate(confidences) if c >= threshold]
        if not accepted:
            out.append({"threshold": threshold, "coverage": 0.0, "accepted_accuracy": 0.0,
                        "accepted_wrong_rate": 0.0, "n": n})
            continue
        acc = sum(correct[i] for i in accepted) / len(accepted)
        out.append({
            "threshold": threshold,
            "coverage": round(len(accepted) / n, 4),
            "accepted_accuracy": round(acc, 4),
            "accepted_wrong_rate": round(1 - acc, 4),
            "n": n,
        })
    return out


def unknown_detection_report(
    unknown_confidences: Sequence[float],
    known_confidences: Sequence[float],
    threshold: float,
) -> dict[str, Any]:
    """How well a confidence gate separates out-of-scope requests from real ones."""
    unknown = list(unknown_confidences)
    known = list(known_confidences)
    flagged_unknown = sum(1 for c in unknown if c < threshold)
    rejected_known = sum(1 for c in known if c < threshold)
    return {
        "threshold": threshold,
        "unknown_probes": len(unknown),
        "unknown_detected": flagged_unknown,
        "unknown_detection_rate": round(flagged_unknown / len(unknown), 4) if unknown else 0.0,
        "known_rows": len(known),
        "known_false_abstention": rejected_known,
        "known_false_abstention_rate": round(rejected_known / len(known), 4) if known else 0.0,
        "unknown_false_acceptance_rate": round(1 - flagged_unknown / len(unknown), 4) if unknown else 0.0,
    }
