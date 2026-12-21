"""Post-hoc confidence calibration and gate-threshold selection.

Routing models are selected on accuracy, but accuracy is not what a gate needs.
A gate needs *trustworthy confidence*.  Two deterministic steps fix that:

1. **temperature scaling** - one scalar T fitted on the validation split by
   minimising negative log-likelihood.  It does not change the ranking of
   predictions, so accuracy is untouched; it only makes the confidence numbers
   mean something.
2. **threshold selection** - the smallest threshold that keeps abstention on
   validated requests at or below a target budget, chosen on validation only.
"""
from __future__ import annotations

from typing import Sequence

import numpy as np


def _nll(probs: np.ndarray, y_index: np.ndarray) -> float:
    picked = np.clip(probs[np.arange(len(y_index)), y_index], 1e-12, 1.0)
    return float(-np.mean(np.log(picked)))


def apply_temperature(probs: np.ndarray, temperature: float) -> np.ndarray:
    """Power scaling: p^(1/T), renormalised. Monotone, so argmax is unchanged."""
    if temperature <= 0:
        raise ValueError("temperature must be positive")
    scaled = np.power(np.clip(probs, 1e-12, 1.0), 1.0 / temperature)
    return scaled / scaled.sum(axis=1, keepdims=True)


def fit_temperature(
    probs: np.ndarray,
    y_true: Sequence[str],
    classes: Sequence[str],
    grid: Sequence[float] = (0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0),
    *,
    min_temperature: float = 0.5,
) -> dict:
    """Grid-search T minimising NLL on the validation split.

    ``min_temperature`` guards against degenerate sharpening. An unconstrained
    NLL-optimal T can be far below 1 (ComplementNB wanted 0.25), which makes every
    request look confident and destroys the out-of-distribution separation the
    abstention gate depends on. We bound T at 0.5 and report the small NLL cost.
    """
    class_index = {label: i for i, label in enumerate(classes)}
    rows = [(i, class_index[y]) for i, y in enumerate(y_true) if y in class_index]
    if not rows:
        return {"temperature": 1.0, "nll_before": None, "nll_after": None, "n": 0}
    idx = np.array([r[0] for r in rows])
    y_idx = np.array([r[1] for r in rows])
    sub = probs[idx]
    before = _nll(sub, y_idx)
    scored = []
    for temperature in [g for g in grid if g >= min_temperature]:
        after = _nll(apply_temperature(sub, temperature), y_idx)
        scored.append((after, temperature))
    scored.sort()
    return {
        "temperature": float(scored[0][1]),
        "nll_before": round(before, 6),
        "nll_after": round(scored[0][0], 6),
        "n": len(rows),
        "grid": [{"temperature": t, "nll": round(v, 6)} for v, t in scored],
    }


def select_threshold(
    calibration_confidences: Sequence[float],
    max_abstention: float = 0.10,
    candidates: Sequence[float] = tuple(round(0.05 * i, 2) for i in range(1, 20)),
) -> dict:
    """Smallest threshold whose abstention on validated rows stays in budget."""
    conf = np.sort(np.asarray(list(calibration_confidences), dtype=float))
    n = len(conf)
    if n == 0:
        return {"threshold": 0.5, "abstention_rate": 0.0, "n": 0}
    # Walk from the strictest threshold downwards and take the first one that
    # still fits the abstention budget. That maximises precision at a fixed
    # coverage, which is the operating point a gate actually wants.
    ordered = sorted(candidates, reverse=True)
    for threshold in ordered:
        abstention = float(np.mean(conf < threshold))
        if abstention <= max_abstention:
            return {"threshold": float(threshold), "abstention_rate": round(abstention, 4), "n": n}
    return {"threshold": float(min(candidates)), "abstention_rate": 1.0, "n": n}


def separation_auc(known_scores: Sequence[float], unknown_scores: Sequence[float]) -> float | None:
    """Probability a known request scores higher than an unknown one (Mann-Whitney)."""
    known = list(known_scores)
    unknown = list(unknown_scores)
    if not known or not unknown:
        return None
    wins = 0.0
    for k in known:
        for u in unknown:
            if k > u:
                wins += 1
            elif k == u:
                wins += 0.5
    return round(wins / (len(known) * len(unknown)), 4)
