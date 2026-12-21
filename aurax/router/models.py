"""Candidate routing architectures.

Every candidate exposes the same ``fit`` / ``predict`` / ``predict_proba``
interface so they can be compared on identical inputs.
"""
from __future__ import annotations

from collections import Counter
from typing import Any, Sequence

import numpy as np
from sklearn.base import BaseEstimator, ClassifierMixin
from sklearn.calibration import CalibratedClassifierCV
from sklearn.linear_model import LogisticRegression
from sklearn.naive_bayes import ComplementNB
from sklearn.pipeline import Pipeline
from sklearn.svm import LinearSVC

from .features import build_vectorizer


def _calibration_folds(y: Sequence[str], max_folds: int = 3) -> int:
    counts = Counter(y)
    smallest = min(counts.values()) if counts else 0
    return max(1, min(max_folds, smallest))


def build_candidates(seed: int = 20261219) -> dict[str, Any]:
    return {
        "tfidf_logreg": Pipeline([
            ("vec", build_vectorizer("word+char")),
            ("clf", LogisticRegression(
                C=10.0, max_iter=3000, class_weight="balanced", random_state=seed,
            )),
        ]),
        "tfidf_logreg_calibrated": Pipeline([
            ("vec", build_vectorizer("word+char")),
            ("clf", LogisticRegression(
                C=10.0, max_iter=3000, class_weight="balanced", random_state=seed,
            )),
        ]),
        "tfidf_linearsvm": Pipeline([
            ("vec", build_vectorizer("word+char")),
            ("clf", LinearSVC(C=1.0, class_weight="balanced", random_state=seed)),
        ]),
        "tfidf_char_logreg": Pipeline([
            ("vec", build_vectorizer("char")),
            ("clf", LogisticRegression(
                C=10.0, max_iter=3000, class_weight="balanced", random_state=seed,
            )),
        ]),
        "tfidf_complementnb": Pipeline([
            ("vec", build_vectorizer("word")),
            ("clf", ComplementNB(alpha=0.3)),
        ]),
        "hierarchical_logreg": None,  # built per label space by build_hierarchical()
        "ensemble_logreg_svm": None,  # built per label space by build_ensemble()
    }


class EnsembleClassifier(BaseEstimator, ClassifierMixin):
    """Probability-average ensemble of calibrated base models."""

    def __init__(self, models: Sequence[Any] | None = None) -> None:
        self.models = list(models or [])

    def fit(self, X, y):
        self.classes_ = np.array(sorted(set(y)))
        for model in self.models:
            model.fit(X, y)
        return self

    def predict_proba(self, X) -> np.ndarray:
        probs = []
        for model in self.models:
            if hasattr(model, "predict_proba"):
                p = model.predict_proba(X)
                # align to the union of classes
                aligned = np.zeros((len(X), len(self.classes_)))
                model_classes = list(getattr(model, "classes_", []))
                for j, label in enumerate(model_classes):
                    if label in self.classes_:
                        aligned[:, int(np.where(self.classes_ == label)[0][0])] = p[:, j]
                probs.append(aligned)
        return np.mean(probs, axis=0)

    def predict(self, X):
        return self.classes_[np.argmax(self.predict_proba(X), axis=1)]


class HierarchicalRouter(BaseEstimator, ClassifierMixin):
    """Two-level router: predict the group (e.g. domain) first, then the class.

    The composite distribution is ``p(class) = p(group) * p(class | group)``,
    which keeps the output a proper distribution over the fine-grained label
    space and lets the coarse level absorb mistakes gracefully.
    """

    def __init__(self, seed: int = 20261219, group_of: dict[str, str] | None = None) -> None:
        self.seed = seed
        self.group_of = dict(group_of or {})

    def _base(self):
        return Pipeline([
            ("vec", build_vectorizer("word+char")),
            ("clf", LogisticRegression(C=10.0, max_iter=3000, class_weight="balanced",
                                       random_state=self.seed)),
        ])

    def fit(self, X, y):
        X = list(X)
        y = list(y)
        groups = [self.group_of.get(label, "ungrouped") for label in y]
        if len(set(groups)) < 2:
            raise ValueError(
                "hierarchical routing needs at least two groups; "
                f"got {sorted(set(groups))}"
            )
        self.classes_ = np.array(sorted(set(y)))
        self.groups_ = np.array(sorted(set(groups)))
        self.group_model_ = self._base().fit(X, groups)
        self.class_models_: dict[str, Any] = {}
        for group in self.groups_:
            mask = [i for i, g in enumerate(groups) if g == group]
            subset_y = [y[i] for i in mask]
            if len(set(subset_y)) == 1:
                self.class_models_[group] = None
                continue
            self.class_models_[group] = self._base().fit([X[i] for i in mask], subset_y)
        return self

    def predict_proba(self, X) -> np.ndarray:
        X = list(X)
        group_probs = self.group_model_.predict_proba(X)
        group_classes = list(self.group_model_.classes_)
        out = np.zeros((len(X), len(self.classes_)))
        class_index = {label: i for i, label in enumerate(self.classes_)}
        for gi, group in enumerate(group_classes):
            members = [c for c in self.classes_ if self.group_of.get(c, "ungrouped") == group]
            model = self.class_models_.get(group)
            if model is None:
                # single-class group: all mass on that class
                if len(members) == 1:
                    out[:, class_index[members[0]]] += group_probs[:, gi]
                continue
            sub = model.predict_proba(X)
            sub_classes = list(model.classes_)
            for sj, label in enumerate(sub_classes):
                if label in class_index:
                    out[:, class_index[label]] += group_probs[:, gi] * sub[:, sj]
        row_sums = out.sum(axis=1, keepdims=True)
        row_sums[row_sums == 0] = 1.0
        return out / row_sums

    def predict(self, X):
        return self.classes_[np.argmax(self.predict_proba(X), axis=1)]


def build_hierarchical(group_of: dict[str, str], seed: int = 20261219) -> HierarchicalRouter:
    return HierarchicalRouter(seed=seed, group_of=group_of)


def build_ensemble(seed: int = 20261219, cv: int = 3) -> EnsembleClassifier:
    logreg = Pipeline([
        ("vec", build_vectorizer("word+char")),
        ("clf", LogisticRegression(C=10.0, max_iter=3000, class_weight="balanced",
                                   random_state=seed)),
    ])
    svm = Pipeline([
        ("vec", build_vectorizer("word+char")),
        ("clf", CalibratedClassifierCV(
            LinearSVC(C=1.0, class_weight="balanced", random_state=seed), cv=cv)),
    ])
    return EnsembleClassifier(models=[logreg, svm])


def calibrate(model: Any, X, y, cv: int) -> Any:
    """Wrap a pipeline in sigmoid calibration when there are enough rows."""
    if cv < 2:
        return model
    return CalibratedClassifierCV(model, cv=cv, method="sigmoid").fit(X, y)
