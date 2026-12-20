"""Train and compare CPU routing candidates for every label space.

Rules this script enforces:

* model selection uses the **validation** split only; the test split is evaluated
  once, after the winner is chosen;
* an approved-mode run requires 100% of rows to be human-approved, otherwise the
  artefacts are marked ``promotable=false``;
* every artefact is hashed into a manifest so a deployed model can be traced to
  a dataset, a split digest and a config;
* previous runs are never overwritten: a new ``run_id`` directory is created.
"""
from __future__ import annotations

import json
import sys
import time
import traceback
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import joblib
import numpy as np

from ..config import PATHS
from ..data.loader import Dataset, load_dataset
from ..pipeline.contracts import INTENT_CAPABILITY_FAMILIES as INTENT_CAPABILITIES
from ..pipeline.contracts import intent_supports_capability
from ..pipeline.intent import DEFAULT_ANALYZER, best_intent_score
from ..registry import Registry, load as load_registry
from ..utils import sha256_file, sha256_obj, write_json
from ..utils import expected_calibration_error
from .evaluate import (
    evaluate_predictions,
    threshold_sweep,
    unknown_detection_report,
)
from .calibration import (
    apply_temperature,
    fit_temperature,
    select_threshold,
    separation_auc,
)
from .models import build_candidates, build_ensemble, build_hierarchical, calibrate

LABEL_SPACES = ("agent", "capability", "domain", "intent")
DEFAULT_RUN = "R166-cpu-r1"


@dataclass
class TrainConfig:
    run_id: str = DEFAULT_RUN
    mode: str = "provisional"  # or "approved"
    seed: int = 20261219
    threshold: float = 0.35  # replaced by the validated gate threshold
    max_val_abstention: float = 0.10
    candidates: tuple[str, ...] = (
        "tfidf_logreg", "tfidf_logreg_calibrated", "tfidf_linearsvm",
        "tfidf_char_logreg", "tfidf_complementnb", "hierarchical_logreg",
        "ensemble_logreg_svm",
    )


def _sub(rows: Sequence[Any], space: str) -> tuple[list[str], list[str]]:
    X = [r.text for r in rows]
    y = [r.labels[space] for r in rows]
    return X, y


def _proba(model: Any, X: Sequence[str]) -> np.ndarray | None:
    if hasattr(model, "predict_proba"):
        return np.asarray(model.predict_proba(list(X)))
    return None


def _fit_candidate(
    name: str,
    X_train: Sequence[str],
    y_train: Sequence[str],
    *,
    registry: Registry,
    space: str,
    seed: int,
) -> Any:
    candidates = build_candidates(seed=seed)
    if name == "hierarchical_logreg":
        # capability -> its owning agent's domain, so the coarse level is the
        # domain router and the fine level is the capability router within it.
        group_of = {
            c.id: registry.agent(c.agent).domain for c in registry.capabilities
        } if space == "capability" else {}
        if space == "capability":
            return build_hierarchical(group_of, seed=seed).fit(X_train, y_train)
        raise ValueError(f"hierarchical candidate is only defined for capability routing, not {space!r}")
    if name == "ensemble_logreg_svm":
        from collections import Counter
        cv = max(1, min(3, min(Counter(y_train).values())))
        return build_ensemble(seed=seed, cv=cv).fit(X_train, y_train)
    if name == "tfidf_logreg_calibrated":
        from collections import Counter
        cv = max(1, min(3, min(Counter(y_train).values())))
        base = build_candidates(seed=seed)["tfidf_logreg"]
        return calibrate(base, X_train, y_train, cv) if cv >= 2 else base.fit(X_train, y_train)
    if name == "tfidf_linearsvm":
        from collections import Counter
        from sklearn.calibration import CalibratedClassifierCV
        cv = max(1, min(3, min(Counter(y_train).values())))
        base = candidates["tfidf_linearsvm"]
        if cv >= 2:
            return CalibratedClassifierCV(base, cv=cv, method="sigmoid").fit(X_train, y_train)
        return base.fit(X_train, y_train)
    model = candidates[name]
    return model.fit(X_train, y_train)


def _score(model: Any, X: Sequence[str], y: Sequence[str]) -> dict[str, Any]:
    pred = list(model.predict(list(X)))
    proba = _proba(model, X)
    if proba is not None:
        conf = proba.max(axis=1).tolist()
    else:
        conf = [1.0] * len(pred)
    accuracy = sum(1 for t, p in zip(y, pred) if t == p) / max(1, len(y))
    macro = _macro_f1(y, pred)
    return {
        "accuracy": round(accuracy, 4),
        "macro_f1": round(macro, 4),
        "mean_confidence": round(float(np.mean(conf)), 4),
        "predictions": pred,
        "confidences": conf,
        "probabilities": proba,
    }


def _macro_f1(y_true: Sequence[str], y_pred: Sequence[str]) -> float:
    from sklearn.metrics import f1_score
    labels = sorted(set(y_true) | set(y_pred))
    return float(f1_score(y_true, y_pred, average="macro", labels=labels, zero_division=0))


def train_space(
    dataset: Dataset,
    registry: Registry,
    split: dict[str, list[Any]],
    space: str,
    config: TrainConfig,
    out_dir: Path,
) -> dict[str, Any]:
    X_train, y_train = _sub(split["train"], space)
    X_val, y_val = _sub(split["validation"], space)
    X_test, y_test = _sub(split["test"], space)

    comparison: dict[str, Any] = {}
    best_name, best_model = None, None
    timings: dict[str, float] = {}
    fitted: dict[str, Any] = {}

    # Selection rule, fixed in advance:
    #   among candidates whose *calibrated* validation confidence is usable
    #   (ECE <= 0.12 and at least 85% of validated requests would be accepted),
    #   take the highest validation macro-F1.  A model that cannot produce a
    #   trustworthy confidence is not deployable behind an abstention gate, no
    #   matter how accurate it is on average.
    MAX_ECE = 0.12
    MIN_COVERAGE = 0.85
    # A gate threshold below 0.10 means the model's probability scale is
    # degenerate (confidences pile up near zero). Such a model can still rank
    # correctly, but its abstention decision would rest on a threshold estimated
    # from a handful of validation rows in the tail - not deployable.
    MIN_GATE_THRESHOLD = 0.10

    for name in config.candidates:
        started = time.time()
        try:
            model = _fit_candidate(name, X_train, y_train, registry=registry, space=space,
                                   seed=config.seed)
            val = _score(model, X_val, y_val)
            timings[name] = round(time.time() - started, 2)

            val_ece = None
            val_coverage = None
            val_threshold = None
            val_temperature = 1.0
            if val["probabilities"] is not None:
                fit = fit_temperature(val["probabilities"], y_val, list(getattr(model, "classes_", [])))
                val_temperature = fit["temperature"]
                cal = apply_temperature(val["probabilities"], val_temperature).max(axis=1).tolist()
                val_ece = expected_calibration_error(
                    cal, [1 if t == p else 0 for t, p in zip(y_val, val["predictions"])]
                )
                chosen = select_threshold(cal, max_abstention=config.max_val_abstention)
                val_threshold = chosen["threshold"]
                val_coverage = 1.0 - chosen["abstention_rate"]

            eligible = (
                val_ece is not None and val_ece <= MAX_ECE
                and val_coverage is not None and val_coverage >= MIN_COVERAGE
                and val_threshold is not None and val_threshold >= MIN_GATE_THRESHOLD
            )
            comparison[name] = {
                "validation_accuracy": val["accuracy"],
                "validation_macro_f1": val["macro_f1"],
                "validation_mean_confidence": val["mean_confidence"],
                "validation_ece_calibrated": None if val_ece is None else round(val_ece, 4),
                "validation_coverage_at_gate": None if val_coverage is None else round(val_coverage, 4),
                "validation_gate_threshold": val_threshold,
                "validation_temperature": val_temperature,
                "eligible_for_selection": bool(eligible),
                "train_seconds": timings[name],
            }
            fitted[name] = model
        except Exception as exc:  # a candidate failing must not kill the run
            comparison[name] = {"error": f"{type(exc).__name__}: {exc}",
                                "traceback": traceback.format_exc(limit=3)}
            timings[name] = round(time.time() - started, 2)

    def rank_key(name: str) -> tuple:
        row = comparison[name]
        return (row.get("validation_macro_f1", -1), row.get("validation_accuracy", -1))

    eligible_names = [n for n in fitted if comparison[n].get("eligible_for_selection")]
    pool = eligible_names or list(fitted)
    if not pool:
        raise RuntimeError(f"every candidate failed for label space {space!r}")
    best_name = max(pool, key=rank_key)
    best_model = fitted[best_name]
    selection_reason = (
        "highest validation macro-F1 among calibrated, gate-compatible candidates"
        if eligible_names else
        "no candidate met the calibration/coverage bar; fell back to validation macro-F1"
    )
    for name in comparison:
        comparison[name]["selected"] = name == best_name

    classes = list(getattr(best_model, "classes_", []))
    val = _score(best_model, X_val, y_val)
    val_proba = val["probabilities"]
    calibration = {"temperature": 1.0, "nll_before": None, "nll_after": None, "n": 0}
    if val_proba is not None:
        calibration = fit_temperature(val_proba, y_val, classes)
        val_proba_cal = apply_temperature(val_proba, calibration["temperature"])
        val_conf_cal = val_proba_cal.max(axis=1).tolist()
    else:
        val_conf_cal = val["confidences"]
    gate = select_threshold(val_conf_cal, max_abstention=config.max_val_abstention)
    threshold = gate["threshold"]

    test = _score(best_model, X_test, y_test)
    if test["probabilities"] is not None:
        test_proba_cal = apply_temperature(test["probabilities"], calibration["temperature"])
        test_conf = test_proba_cal.max(axis=1).tolist()
    else:
        test_proba_cal = None
        test_conf = test["confidences"]

    # Accuracy is unchanged by monotone rescaling; assert it to be sure.
    assert test["probabilities"] is None or (
        np.argmax(test["probabilities"], axis=1) == np.argmax(test_proba_cal, axis=1)
    ).all(), "temperature scaling must not change predictions"

    families = [r.intent_family for r in split["test"]]
    languages = [r.language for r in split["test"]]

    evaluation = evaluate_predictions(
        y_test, test["predictions"], test_conf,
        probabilities=test_proba_cal,
        probability_classes=classes,
        label_space=space,
        threshold=threshold,
        families=families,
        languages=languages,
        seed=config.seed,
    )
    uncalibrated = evaluate_predictions(
        y_test, test["predictions"], test["confidences"],
        probabilities=test["probabilities"],
        probability_classes=classes,
        label_space=space,
        threshold=threshold,
        families=families,
        languages=languages,
        seed=config.seed,
    )
    correct = [1 if t == p else 0 for t, p in zip(y_test, test["predictions"])]
    sweep = threshold_sweep(test_conf, correct)

    space_dir = out_dir / space
    space_dir.mkdir(parents=True, exist_ok=True)
    model_path = space_dir / "model.joblib"
    # Out-of-distribution reference: the training matrix of the model's own
    # vectoriser. A request that is lexically far from everything the router has
    # seen is a request it should not answer confidently.
    ood = None
    try:
        vec = _extract_vectorizer(best_model)
        if vec is not None:
            matrix = vec.transform(list(X_train)).astype("float32")
            ood = {"vectorizer": vec, "matrix": matrix, "n": matrix.shape[0]}
    except Exception:
        ood = None

    joblib.dump({
        "model": best_model,
        "ood": ood,
        "classes": list(getattr(best_model, "classes_", [])),
        "label_space": space,
        "candidate": best_name,
        "selection_reason": selection_reason,
        "selection_rule": {
            "max_ece": MAX_ECE,
            "min_coverage": MIN_COVERAGE,
            "min_gate_threshold": MIN_GATE_THRESHOLD,
            "primary_metric": "validation_macro_f1",
        },
        "threshold": threshold,
        # Two-tier gate: below ``abstain_threshold`` the pipeline asks for
        # clarification; between the two it proceeds but flags low confidence
        # (writes still need explicit approval).
        "abstain_threshold": float(gate.get("threshold", threshold)),
        "temperature": float(calibration.get("temperature", 1.0)),
        "calibration": calibration,
        "gate": gate,
        "seed": config.seed,
        "run_id": config.run_id,
    }, model_path, compress=3)

    payload = {
        "run_id": config.run_id,
        "mode": config.mode,
        "label_space": space,
        "candidate": best_name,
        "selection_reason": selection_reason,
        "selection_rule": {
            "max_ece": MAX_ECE,
            "min_coverage": MIN_COVERAGE,
            "min_gate_threshold": MIN_GATE_THRESHOLD,
            "primary_metric": "validation_macro_f1",
        },
        "threshold": threshold,
        "calibration": calibration,
        "gate": gate,
        "dataset_version": dataset.version,
        "dataset_split_digest": dataset.manifest.get("split_digest"),
        "validation": comparison,
        "test": evaluation.as_dict(),
        "test_uncalibrated": {
            "ece": uncalibrated.ece,
            "coverage": uncalibrated.coverage,
            "accepted_wrong_rate": uncalibrated.accepted_wrong_rate,
            "accuracy": uncalibrated.accuracy,
        },
        "threshold_sweep": sweep,
        "one_shot_diagnostics": {  # the of-course-it-happens baseline
            "majority_class_accuracy": round(
                max(y_test.count(c) for c in set(y_test)) / max(1, len(y_test)), 4),
        },
        "model_sha256": sha256_file(model_path),
        "model_path": str(model_path.relative_to(PATHS.root)),
        "train_seconds_total": round(sum(timings.values()), 2),
    }
    write_json(space_dir / "metrics.json", payload)
    return payload


def _extract_vectorizer(model: Any) -> Any:
    """Find the fitted TF-IDF vectoriser inside any candidate architecture."""
    seen = set()
    queue = [model]
    while queue:
        obj = queue.pop()
        if id(obj) in seen:
            continue
        seen.add(id(obj))
        if hasattr(obj, "get_feature_names_out") and hasattr(obj, "transform"):
            return obj
        for attribute in ("named_steps", "transformer_list"):
            value = getattr(obj, attribute, None)
            if value:
                queue.extend(list(value.values()) if isinstance(value, dict) else
                             [t for _, t in value])
        for attribute in ("group_model_", "model_"):
            value = getattr(obj, attribute, None)
            if value is not None:
                queue.append(value)
        models = getattr(obj, "models", None)
        if models:
            queue.extend(models)
        class_models = getattr(obj, "class_models_", None)
        if class_models:
            queue.extend([m for m in class_models.values() if m is not None])
    return None


def _ood_scores(artifact: dict[str, Any], texts: list[str]) -> list[float]:
    """Max cosine similarity between a request and any training request."""
    ood = artifact.get("ood")
    if not ood or not texts:
        return [1.0] * len(texts)
    from sklearn.metrics.pairwise import cosine_similarity
    vec, matrix = ood["vectorizer"], ood["matrix"]
    X = vec.transform(texts)
    return cosine_similarity(X, matrix).max(axis=1).tolist()


def unknown_gate_report(
    dataset: Dataset,
    registry: Registry,
    model_artifact: dict[str, Any],
    split: dict[str, list[Any]],
    threshold: float,
) -> dict[str, Any]:
    """Design and evaluate the abstention gate without tuning on the eval half.

    The probe sets are split into a **dev** half (used to choose the gate
    composition and rule thresholds) and an **eval** half (reported once).  Known
    requests come from validation for dev and from test for eval, so neither the
    gate nor the router is selected on the numbers that are reported.
    """
    model = model_artifact["model"]
    temperature = model_artifact.get("temperature", 1.0)
    threshold = model_artifact.get("threshold", threshold)
    classes = list(model_artifact["classes"])

    def conf_of(texts: list[str]) -> list[float]:
        if not texts:
            return []
        proba = _proba(model, texts)
        if proba is None:
            return [1.0] * len(texts)
        return apply_temperature(proba, temperature).max(axis=1).tolist()

    def pred_of(texts: list[str]) -> list[str]:
        if not texts or not classes:
            return [""] * len(texts)
        proba = _proba(model, texts)
        return [str(classes[int(np.argmax(row))]) for row in proba]

    def split_half(items: list) -> tuple[list, list]:
        return items[0::2], items[1::2]

    unknown_probes = [p["text"] for p in dataset.probes.get("unknown", [])]
    gap_probes = [p["text"] for p in dataset.probes.get("capability_gap", [])]
    unknown_dev, unknown_eval = split_half(unknown_probes)
    gap_dev, gap_eval = split_half(gap_probes)
    known_dev = [r.text for r in split["validation"]]
    known_eval = [r.text for r in split["test"]]

    # Calibrate the rule threshold on *known* validation rows only: the rule is
    # allowed to flag at most ~10% of legitimate requests.
    known_dev_scores = [best_intent_score(t) for t in known_dev]
    rule_threshold = float(np.quantile(known_dev_scores, 0.10)) if known_dev_scores else 0.8

    #: Intents that are genuinely unservable by the application (hard gap).
    HARD_GAP_INTENTS = {"request_edit_photo", "request_edit_video"}

    def signals(texts: list[str]) -> list[dict[str, Any]]:
        confs = conf_of(texts)
        preds = pred_of(texts)
        oods = _ood_scores(model_artifact, texts)
        out = []
        for text, conf, pred, ood in zip(texts, confs, preds, oods):
            analysis = DEFAULT_ANALYZER.analyze(text)
            capability = registry.capability(pred) if registry.has_capability(pred) else None
            family = INTENT_CAPABILITIES.get(analysis.intent)
            out.append({
                "text": text,
                "confidence": float(conf),
                "ood": float(ood),
                "predicted": pred,
                "intent": analysis.intent,
                "rule_unknown": bool(analysis.unknown or analysis.injection.is_injection),
                "rule_low_evidence": best_intent_score(text) < rule_threshold,
                "hard_gap": analysis.intent in HARD_GAP_INTENTS,
                # Only an intent that IS mapped, and maps to no capability, is a
                # hard contract break. An unmapped (unknown) intent is not.
                "contract_empty": (
                    family is not None and family == ()
                    and analysis.intent not in ("request_unknown", "chitchat", "refusal", "multi_intent")
                ),
                "unavailable": bool(capability is not None and not capability.is_available),
            })
        return out

    # Evaluate every variant on dev, choose by balanced accuracy, then report eval.
    # Rule-based signals are only allowed to *add* detection for requests the
    # application provably cannot serve (no editing API) or capabilities that are
    # provably unavailable. Using the rule layer as a general veto was measured
    # and rejected: it flags ~65% of legitimate paraphrases as unknown, because a
    # keyword matcher cannot generalise the way the trained router can.
    #
    # Two gate features are compared: calibrated router confidence, and a
    # nearest-neighbour out-of-distribution score (max cosine similarity to any
    # training request). Both thresholds are chosen on dev.
    variants = {
        "router_confidence": lambda r, tr, to: r["confidence"] < tr,
        "ood_similarity": lambda r, tr, to: r["ood"] < to,
        "router_or_ood": lambda r, tr, to: r["confidence"] < tr or r["ood"] < to,
        "router_or_ood_or_gap": lambda r, tr, to: (r["confidence"] < tr or r["ood"] < to
                                                   or r["hard_gap"] or r["unavailable"]
                                                   or r["contract_empty"]),
    }

    dev_unknown = signals(unknown_dev)
    dev_gap = signals(gap_dev)
    dev_known = signals(known_dev)

    # The operating point (variant, router threshold, OOD threshold) is chosen on
    # dev by balanced accuracy between catching an out-of-scope request and not
    # blocking a real one.
    known_dev_ood = _ood_scores(model_artifact, known_dev)
    ood_candidates = ([round(float(np.quantile(known_dev_ood, q)), 4)
                       for q in (0.02, 0.05, 0.10, 0.15, 0.20)] if known_dev_ood else [0.0])
    router_grid = [round(0.10 + 0.10 * i, 2) for i in range(9)]  # 0.10 .. 0.90

    dev_table: dict[str, Any] = {}
    chosen_name, chosen_router_t, chosen_ood_t, chosen_score = None, threshold, 0.0, -1.0
    for name, gate_fn in variants.items():
        best_for_variant = None
        for tr in router_grid:
            for to in ood_candidates:
                detect = sum(1 for r in dev_unknown if gate_fn(r, tr, to)) / max(1, len(dev_unknown))
                false_abs = sum(1 for r in dev_known if gate_fn(r, tr, to)) / max(1, len(dev_known))
                balanced = 0.5 * (detect + (1 - false_abs))
                if best_for_variant is None or balanced > best_for_variant[0]:
                    best_for_variant = (balanced, tr, to, detect, false_abs)
        balanced, tr, to, detect, false_abs = best_for_variant
        gap_detect = sum(1 for r in dev_gap if variants[name](r, tr, to)) / max(1, len(dev_gap))
        dev_table[name] = {
            "router_threshold": tr,
            "ood_threshold": to,
            "unknown_detection": round(detect, 4),
            "capability_gap_detection": round(gap_detect, 4),
            "known_false_abstention": round(false_abs, 4),
            "balanced_accuracy": round(balanced, 4),
            "n_unknown_dev": len(dev_unknown),
            "n_known_dev": len(dev_known),
            "n_gap_dev": len(dev_gap),
        }
        if balanced > chosen_score:
            chosen_name, chosen_router_t, chosen_ood_t, chosen_score = name, tr, to, balanced

    gate = variants[chosen_name]
    threshold = chosen_router_t
    model_artifact["threshold"] = threshold
    model_artifact["ood_threshold"] = chosen_ood_t
    eval_unknown = signals(unknown_eval)
    eval_gap = signals(gap_eval)
    eval_known = signals(known_eval)

    def rate(rows: list[dict], flag: bool = True) -> float:
        return round(sum(1 for r in rows if gate(r, threshold, chosen_ood_t) == flag) / max(1, len(rows)), 4)

    router_only = unknown_detection_report(
        [r["confidence"] for r in eval_unknown],
        [r["confidence"] for r in eval_known],
        threshold,
    )

    report = {
        "threshold": threshold,
        "rule_threshold": round(rule_threshold, 4),
        "temperature": temperature,
        "protocol": (
            "Gate composition and threshold were selected on a dev half of the probe "
            "sets plus the validation split; the numbers below are from the disjoint "
            "eval half plus the test split."
        ),
        "dev_selection": dev_table,
        "selected_gate": chosen_name,
        "selected_threshold": threshold,
        "selected_ood_threshold": chosen_ood_t,
        "validation_coverage_threshold": model_artifact.get("gate", {}).get("threshold"),
        "router_only": router_only,
        "separation_auc": separation_auc(
            [r["confidence"] for r in eval_known], [r["confidence"] for r in eval_unknown]
        ),
        "eval": {
            "unknown_probes": len(eval_unknown),
            "unknown_detected": sum(1 for r in eval_unknown if gate(r, threshold, chosen_ood_t)),
            "unknown_detection_rate": rate(eval_unknown),
            "known_rows": len(eval_known),
            "known_false_abstention": sum(1 for r in eval_known if gate(r, threshold, chosen_ood_t)),
            "known_false_abstention_rate": rate(eval_known),
            "capability_gap_probes": len(eval_gap),
            "capability_gap_detected": sum(1 for r in eval_gap if gate(r, threshold, chosen_ood_t)),
            "capability_gap_detection_rate": rate(eval_gap),
            "unknown_misses": [r["text"] for r in eval_unknown
                               if not gate(r, threshold, chosen_ood_t)][:10],
        },
        "signal_details_eval_unknown": [
            {k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()}
            for r in eval_unknown
        ],
        "signal_details_eval_gap": [
            {k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()}
            for r in eval_gap
        ],
    }
    return report


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    run_id = DEFAULT_RUN
    version = None
    mode = "provisional"
    for index, arg in enumerate(argv):
        if arg == "--run-id" and index + 1 < len(argv):
            run_id = argv[index + 1]
        if arg == "--version" and index + 1 < len(argv):
            version = argv[index + 1]
        if arg == "--mode" and index + 1 < len(argv):
            mode = argv[index + 1]

    config = TrainConfig(run_id=run_id, mode=mode)
    dataset = load_dataset(version)
    integrity = dataset.verify_integrity()
    if not integrity["ok"]:
        print(f"dataset integrity failure: {integrity['problems']}", file=sys.stderr)
        return 2

    registry = load_registry(strict=True)

    if mode == "approved":
        split_lists = dataset.split_approved()
        approval = dataset.approval_state()
        if any(not rows for rows in split_lists.values()):
            print(f"cannot train in approved mode: {approval}", file=sys.stderr)
            return 3
        promotable = True
        approval_state = "approved"
    else:
        split_lists = {
            "train": dataset.train, "validation": dataset.validation, "test": dataset.test,
        }
        promotable = False
        approval_state = dataset.approval_state().get("state", "unreviewed")

    out_dir = PATHS.artifacts / "router" / run_id
    if out_dir.exists() and (out_dir / "MANIFEST.json").exists() and "--force" not in argv:
        print(f"{out_dir} already exists; use --force or a new --run-id", file=sys.stderr)
        return 4
    out_dir.mkdir(parents=True, exist_ok=True)

    started = time.time()
    results: dict[str, Any] = {}
    for space in LABEL_SPACES:
        print(f"[router] training label space: {space}")
        results[space] = train_space(dataset, registry, split_lists, space, config, out_dir)
        print(f"  best={results[space]['candidate']} "
              f"test_acc={results[space]['test']['accuracy']} "
              f"macro_f1={results[space]['test']['macro_f1']}")

    cap_artifact = joblib.load(out_dir / "capability" / "model.joblib")
    gate = unknown_gate_report(dataset, registry, cap_artifact, split_lists, config.threshold)

    manifest = {
        "run_id": run_id,
        "mode": mode,
        "approval_state": approval_state,
        "promotable": promotable,
        "created_at": time.time(),
        "total_seconds": round(time.time() - started, 2),
        "dataset": {
            "version": dataset.version,
            "manifest_sha256": dataset.manifest.get("manifest_sha256"),
            "split_digest": dataset.manifest.get("split_digest"),
            "hashes": dataset.manifest.get("hashes"),
            "approval": dataset.approval_state(),
            "integrity": integrity,
        },
        "config": {
            "seed": config.seed,
            "threshold": config.threshold,
            "candidates": list(config.candidates),
            "label_spaces": list(LABEL_SPACES),
        },
        "results": {
            space: {
                "candidate": payload["candidate"],
                "test_accuracy": payload["test"]["accuracy"],
                "test_macro_f1": payload["test"]["macro_f1"],
                "ece": payload["test"]["ece"],
                "coverage": payload["test"]["coverage"],
                "accepted_wrong_rate": payload["test"]["accepted_wrong_rate"],
                "model_sha256": payload["model_sha256"],
            }
            for space, payload in results.items()
        },
        "unknown_gate": gate,
        "gates": {
            "production_qualified": False,
            "execution_authorized": False,
            "auto_promote": False,
        },
        "notes": (
            "Provisional run: rows are pipeline-authored and NOT human-reviewed. "
            "Non-promotable by construction. See reports/QUALIFICATION.md."
            if not promotable else "Approved run: every row has a recorded human approval."
        ),
    }
    manifest["manifest_sha256"] = sha256_obj({k: v for k, v in manifest.items()
                                              if k != "manifest_sha256"})
    write_json(out_dir / "MANIFEST.json", manifest)
    write_json(PATHS.artifacts / "router" / "LATEST.json",
               {"run_id": run_id, "promotable": promotable, "mode": mode})
    print(f"[router] artefacts: {out_dir}")
    ev = gate.get("eval", {})
    print(f"[router] gate={gate.get('selected_gate')} threshold={gate.get('threshold')} "
          f"eval_unknown_detect={ev.get('unknown_detection_rate')} "
          f"eval_false_abstain={ev.get('known_false_abstention_rate')} "
          f"eval_gap_detect={ev.get('capability_gap_detection_rate')} "
          f"auc={gate.get('separation_auc')}")
    print(f"[router] produced {len(results)} label-space models; promotable={promotable}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
