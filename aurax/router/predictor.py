"""Inference wrapper around the trained CPU routers.

The predictor is deliberately thin and boring: load artefacts, transform, predict,
report calibrated confidence, and say when it does not know.  It never executes
anything and never decides authorisation.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Sequence

import joblib
import numpy as np

from ..config import PATHS
from ..registry.store import Registry
from ..utils import read_json
from .calibration import apply_temperature


class PredictorNotReady(RuntimeError):
    pass


@dataclass
class Prediction:
    label: str
    confidence: float
    ranking: list[tuple[str, float]] = field(default_factory=list)
    abstained: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "confidence": round(self.confidence, 4),
            "ranking": [(label, round(score, 4)) for label, score in self.ranking[:5]],
            "abstained": self.abstained,
        }


class RouterPredictor:
    """Loads one artefact per label space and answers routing questions."""

    SPACES = ("agent", "capability", "domain", "intent")

    def __init__(
        self,
        registry: Registry,
        run_id: str | None = None,
        artifacts_root: Path | None = None,
    ) -> None:
        self.registry = registry
        self.root = artifacts_root or (PATHS.artifacts / "router")
        self.run_id = run_id or self._latest_run()
        self.run_dir = self.root / self.run_id
        self.manifest = read_json(self.run_dir / "MANIFEST.json")
        self._artifacts: dict[str, dict[str, Any]] = {}
        for space in self.SPACES:
            path = self.run_dir / space / "model.joblib"
            if path.exists():
                self._artifacts[space] = joblib.load(path)
        if "capability" not in self._artifacts:
            raise PredictorNotReady(f"no capability model in {self.run_dir}")
        self._latencies: list[float] = []

    # -- loading ---------------------------------------------------------
    def _latest_run(self) -> str:
        latest = self.root / "LATEST.json"
        if latest.exists():
            return read_json(latest)["run_id"]
        runs = sorted(
            p.name for p in self.root.iterdir()
            if p.is_dir() and (p / "MANIFEST.json").exists()
        )
        if not runs:
            raise PredictorNotReady(f"no router artefacts under {self.root}")
        return runs[-1]

    @property
    def promotable(self) -> bool:
        return bool(self.manifest.get("promotable", False))

    @property
    def label_threshold(self) -> float:
        """Confidence at or above which the predicted *label* is worth using."""
        return float(self._artifacts["capability"].get("abstain_threshold",
                    self._artifacts["capability"].get("threshold", 0.5)))

    @property
    def accept_threshold(self) -> float:
        """Confidence at or above which a route may act without asking the user.

        Taken from the gate that was selected on dev evidence
        (``MANIFEST.unknown_gate.selected_threshold``). Falls back to the label
        threshold when a run predates the gate record.
        """
        gate = (self.manifest.get("unknown_gate") or {})
        selected = gate.get("selected_threshold")
        return float(selected) if selected is not None else self.label_threshold

    @property
    def threshold(self) -> float:
        """Backwards-compatible name for the accept threshold."""
        return self.accept_threshold

    @property
    def abstain_threshold(self) -> float:
        """Below this the router declines: the request is out of scope or unclear."""
        return self.label_threshold

    # -- core ------------------------------------------------------------
    def _proba(self, space: str, text: str) -> tuple[np.ndarray, list[str], float]:
        artifact = self._artifacts[space]
        model = artifact["model"]
        classes = list(artifact["classes"])
        started = time.perf_counter()
        proba = model.predict_proba([text])[0]
        elapsed = (time.perf_counter() - started) * 1000.0
        calibrated = apply_temperature(np.asarray([proba]), artifact.get("temperature", 1.0))[0]
        self._latencies.append(elapsed)
        return calibrated, classes, elapsed

    def _rank(self, space: str, text: str) -> list[tuple[str, float]]:
        proba, classes, _ = self._proba(space, text)
        order = np.argsort(-proba)
        return [(classes[int(i)], float(proba[int(i)])) for i in order]

    def predict(self, space: str, text: str) -> Prediction:
        ranking = self._rank(space, text)
        if not ranking:
            return Prediction(label="", confidence=0.0, abstained=True)
        label, confidence = ranking[0]
        threshold = self.label_threshold if space == "capability" else 0.0
        return Prediction(label=label, confidence=confidence, ranking=ranking,
                          abstained=confidence < threshold)

    # -- public API (names are registry-verified capabilities) -----------
    def predict_agent(self, text: str) -> Prediction:
        return self.predict("agent", text)

    def predict_agent_multilabel(self, text: str, k: int = 3, relative: float = 0.5) -> list[dict[str, Any]]:
        """Top-k agents above ``relative`` x the top score.

        Trained on single-label data, so this is a calibrated top-k cut, not an
        independently trained multi-label model.  Used only to *propose*
        candidates for multi-intent decomposition, which the planner then re-routes
        clause by clause.
        """
        ranking = self._rank("agent", text)
        if not ranking:
            return []
        top = ranking[0][1]
        out = []
        for label, score in ranking[: max(1, k)]:
            if top > 0 and score / top >= relative:
                out.append({"agent": label, "confidence": round(score, 4)})
        return out

    def explain_agent(self, text: str, top_n: int = 8) -> dict[str, Any]:
        """Token-level evidence for the agent prediction, when the model exposes weights."""
        artifact = self._artifacts["agent"]
        model = artifact["model"]
        ranking = self._rank("agent", text)
        if not ranking:
            return {"top_agent": None, "terms": [], "method": "unavailable"}
        label, confidence = ranking[0]

        pipeline = model
        if not hasattr(pipeline, "named_steps"):
            return {"top_agent": label, "confidence": confidence, "terms": [],
                    "method": "unavailable: calibrated wrapper hides weights"}
        vec = pipeline.named_steps.get("vec")
        clf = pipeline.named_steps.get("clf")
        if vec is None or clf is None:
            return {"top_agent": label, "confidence": confidence, "terms": [], "method": "unavailable"}

        classes = list(getattr(clf, "classes_", artifact["classes"]))
        class_index = classes.index(label)
        names: list[str] = []
        weights = None
        if hasattr(vec, "transformer_list"):
            for name, transformer in vec.transformer_list:
                names.extend(f"{name}:{f}" for f in transformer.get_feature_names_out())
        else:
            names = [str(f) for f in vec.get_feature_names_out()]

        if hasattr(clf, "coef_"):
            weights = clf.coef_[class_index]
        elif hasattr(clf, "feature_log_prob_"):
            weights = clf.feature_log_prob_[class_index] - clf.feature_log_prob_.mean(axis=0)
        if weights is None:
            return {"top_agent": label, "confidence": confidence, "terms": [], "method": "unavailable"}

        x = vec.transform([text])
        present = x.nonzero()[1]
        contributions = [
            (names[int(i)] if int(i) < len(names) else str(i), float(weights[int(i)] * x[0, int(i)]))
            for i in present
        ]
        contributions.sort(key=lambda kv: -abs(kv[1]))
        return {
            "top_agent": label,
            "confidence": round(confidence, 4),
            "terms": [{"term": t, "weight": round(w, 4)} for t, w in contributions[:top_n]],
            "method": "linear_weight_x_tfidf",
        }

    def predict_capability(self, text: str) -> Prediction:
        return self.predict("capability", text)

    def predict_domain(self, text: str) -> Prediction:
        return self.predict("domain", text)

    def predict_intent(self, text: str) -> Prediction:
        return self.predict("intent", text)

    def confidence(self, text: str, space: str = "capability") -> dict[str, Any]:
        prediction = self.predict(space, text)
        cap = None
        if space == "capability" and self.registry.has_capability(prediction.label):
            cap = self.registry.capability(prediction.label)
        return {
            "space": space,
            "label": prediction.label,
            "confidence": round(prediction.confidence, 4),
            "threshold": self.label_threshold,
            "accept_threshold": self.accept_threshold,
            "abstain": prediction.abstained,
            "capability_available": bool(cap.is_available) if cap else None,
            "capability_status": cap.status if cap else None,
            "capability_routable": bool(cap.routable) if cap else None,
        }

    def tier(self, confidence: float) -> str:
        """Three-way gate: abstain < confirm < accept.

        ``confirm`` exists so that a moderately confident route can be proposed
        to the user without acting on it.
        """
        if confidence < self.abstain_threshold:
            return "abstain"
        if confidence < self.accept_threshold:
            return "confirm"
        return "accept"

    def route(self, text: str) -> dict[str, Any]:
        """One call that returns all label spaces plus the abstention decision."""
        agent = self.predict_agent(text)
        capability = self.predict_capability(text)
        domain = self.predict_domain(text)
        intent = self.predict_intent(text)
        cap_available = None
        if self.registry.has_capability(capability.label):
            cap = self.registry.capability(capability.label)
            cap_available = cap.is_available
        tier = self.tier(capability.confidence)
        return {
            "tier": tier,
            "abstain_threshold": self.abstain_threshold,
            "accept_threshold": self.accept_threshold,
            "agent": agent.as_dict(),
            "capability": capability.as_dict(),
            "domain": domain.as_dict(),
            "intent": intent.as_dict(),
            "abstain": tier == "abstain" or cap_available is False,
            "capability_available": cap_available,
            "run_id": self.run_id,
            "promotable": self.promotable,
        }

    # -- diagnostics -----------------------------------------------------
    def latency_stats(self) -> dict[str, float]:
        if not self._latencies:
            return {}
        values = sorted(self._latencies)
        return {
            "calls": len(values),
            "mean_ms": round(sum(values) / len(values), 3),
            "p50_ms": round(values[len(values) // 2], 3),
            "p95_ms": round(values[int(len(values) * 0.95)], 3),
            "max_ms": round(values[-1], 3),
        }

    def warmup(self) -> None:
        for space in self._artifacts:
            self._proba(space, "open the cat ears lens")
