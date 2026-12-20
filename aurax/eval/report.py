"""Independent per-agent / per-capability / per-language evaluation.

This module reports the CPU router's behaviour on the *held-out test split*,
broken down by the units the mission actually cares about:

  * per agent        - precision, recall, F1, support, Wilson CI on accuracy
  * per capability   - same, restricted to capabilities with support
  * per language     - accuracy and sample size (no estimates, real counts)
  * per domain       - accuracy and sample size
  * gate behaviour   - accepted-wrong rate, unknown false acceptance,
                       abstention coverage, and confirm-tier band width

It writes machine-readable JSON plus a Markdown report. Nothing here promotes a
model: every report carries the gates as false and states the sample sizes so a
reader can judge whether the evidence is sufficient.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable, Sequence

from aurax.config import PATHS, RELEASE
from aurax.data.loader import load_dataset
from aurax.registry.store import Registry
from aurax.utils import now_iso, wilson_interval, write_json


def _prf(tp: int, fp: int, fn: int) -> dict[str, float]:
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"precision": round(precision, 4), "recall": round(recall, 4),
            "f1": round(f1, 4)}


def per_label(y_true: Sequence[str], y_pred: Sequence[str],
              min_support: int = 1) -> dict[str, dict[str, Any]]:
    """One-vs-rest precision/recall/F1 plus accuracy CI for each label."""
    labels = sorted(set(y_true) | set(y_pred))
    out: dict[str, dict[str, Any]] = {}
    for label in labels:
        tp = sum(1 for t, p in zip(y_true, y_pred) if t == label and p == label)
        fp = sum(1 for t, p in zip(y_true, y_pred) if t != label and p == label)
        fn = sum(1 for t, p in zip(y_true, y_pred) if t == label and p != label)
        support = sum(1 for t in y_true if t == label)
        if support < min_support:
            continue
        correct = tp
        lo, hi = wilson_interval(correct, support)
        out[label] = {
            "support": support,
            **_prf(tp, fp, fn),
            "accuracy": round(correct / support, 4),
            "accuracy_ci95": [round(lo, 4), round(hi, 4)],
            "false_positives": fp,
            "false_negatives": fn,
        }
    return out


def per_group(groups: Sequence[str], y_true: Sequence[str],
              y_pred: Sequence[str]) -> dict[str, dict[str, Any]]:
    buckets: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for g, t, p in zip(groups, y_true, y_pred):
        buckets[g].append((t, p))
    out: dict[str, dict[str, Any]] = {}
    for group, pairs in sorted(buckets.items()):
        correct = sum(1 for t, p in pairs if t == p)
        lo, hi = wilson_interval(correct, len(pairs))
        out[group] = {"n": len(pairs), "accuracy": round(correct / len(pairs), 4),
                      "accuracy_ci95": [round(lo, 4), round(hi, 4)]}
    return out


def macro_f1(table: dict[str, dict[str, Any]], min_support: int = 1) -> float:
    values = [v["f1"] for v in table.values() if v["support"] >= min_support]
    return round(sum(values) / len(values), 4) if values else 0.0


def gate_report(rows: Sequence[dict], routes: Sequence[dict]) -> dict[str, Any]:
    tiers = Counter(r["tier"] for r in routes)
    n = len(routes)
    accepted = [i for i, r in enumerate(routes) if r["tier"] == "accept"]
    wrong_accepted = 0
    for i in accepted:
        row = rows[i]
        if routes[i]["capability"]["label"] != row.labels["capability"]:
            wrong_accepted += 1
    coverage = len(accepted) / n if n else 0.0
    return {
        "n": n,
        "tiers": dict(tiers),
        "accept_coverage": round(coverage, 4),
        "accepted_wrong": wrong_accepted,
        "accepted_wrong_rate": round(wrong_accepted / len(accepted), 4) if accepted else 0.0,
        "confirm_band": [routes[0]["abstain_threshold"], routes[0]["accept_threshold"]]
        if routes else None,
    }


def evaluate(registry: Registry, predictor, dataset_version: str = "v2",
             split: str = "test") -> dict[str, Any]:
    dataset = load_dataset(dataset_version)
    rows = dataset.test if split == "test" else dataset.rows
    routes = [predictor.route(row.text) for row in rows]

    y_cap = [r.labels["capability"] for r in rows]
    p_cap = [route["capability"]["label"] for route in routes]
    y_agent = [r.labels["agent"] for r in rows]
    p_agent = [route["agent"]["label"] for route in routes]
    y_domain = [r.labels["domain"] for r in rows]
    p_domain = [route["domain"]["label"] for route in routes]
    y_intent = [r.labels["intent"] for r in rows]
    p_intent = [route["intent"]["label"] for route in routes]
    langs = [r.language for r in rows]

    cap_table = per_label(y_cap, p_cap)
    agent_table = per_label(y_agent, p_agent)
    domain_table = per_label(y_domain, p_domain)
    intent_table = per_label(y_intent, p_intent)

    overall = {}
    for name, y, p in (("capability", y_cap, p_cap), ("agent", y_agent, p_agent),
                       ("domain", y_domain, p_domain), ("intent", y_intent, p_intent)):
        correct = sum(1 for t, q in zip(y, p) if t == q)
        lo, hi = wilson_interval(correct, len(y))
        overall[name] = {
            "n": len(y), "accuracy": round(correct / len(y), 4),
            "accuracy_ci95": [round(lo, 4), round(hi, 4)],
            "macro_f1": macro_f1(per_label(y, p)),
            "labels_with_support": len(per_label(y, p)),
        }

    coverage_rows = sorted({r.labels["capability"] for r in rows})
    return {
        "release": RELEASE,
        "generated_at": now_iso(),
        "run_id": predictor.run_id,
        "promotable": False,
        "gates": {"production_qualified": False, "execution_authorized": False,
                  "auto_promote": False},
        "dataset_version": dataset_version,
        "split": split,
        "n_rows": len(rows),
        "languages": sorted(set(langs)),
        "overall": overall,
        "per_agent": agent_table,
        "per_capability": cap_table,
        "per_domain": domain_table,
        "per_intent": intent_table,
        "per_language_capability": per_group(langs, y_cap, p_cap),
        "gate": gate_report(rows, routes),
        "coverage": {
            "capabilities_in_test": len(coverage_rows),
            "capabilities_in_registry": len(registry.capabilities),
            "agents_in_test": len({r.labels["agent"] for r in rows}),
            "agents_in_registry": len(registry.agents),
        },
    }


def _md_table(table: dict[str, dict[str, Any]], key_header: str,
              limit: int | None = None, sort_by: str = "support") -> str:
    items = sorted(table.items(), key=lambda kv: kv[1][sort_by], reverse=True)
    if limit:
        items = items[:limit]
    lines = [f"| {key_header} | n | P | R | F1 | acc | 95% CI |",
             "|---|---|---|---|---|---|---|"]
    for key, v in items:
        lines.append(
            f"| `{key}` | {v['support']} | {v['precision']:.3f} | {v['recall']:.3f} | "
            f"{v['f1']:.3f} | {v['accuracy']:.3f} | "
            f"[{v['accuracy_ci95'][0]:.2f}, {v['accuracy_ci95'][1]:.2f}] |")
    return "\n".join(lines)


def to_markdown(report: dict[str, Any]) -> str:
    o = report["overall"]
    gate = report["gate"]
    lines = [
        f"# AURA-X independent evaluation - {report['release']}",
        "",
        f"Generated: {report['generated_at']}  ",
        f"Router run: `{report['run_id']}`  (promotable: **false**)  ",
        f"Dataset `{report['dataset_version']}` / split `{report['split']}` - "
        f"**{report['n_rows']} rows**, languages: {', '.join(report['languages'])}",
        "",
        "> These numbers describe the CPU routing layer on held-out rows. They say "
        "nothing about a GPU adapter: no adapter has been evaluated on this hardware.",
        "",
        "## Overall",
        "",
        "| space | n | accuracy | 95% CI | macro-F1 | labels with support |",
        "|---|---|---|---|---|---|",
    ]
    for name in ("agent", "capability", "domain", "intent"):
        v = o[name]
        lines.append(
            f"| {name} | {v['n']} | {v['accuracy']:.3f} | "
            f"[{v['accuracy_ci95'][0]:.3f}, {v['accuracy_ci95'][1]:.3f}] | "
            f"{v['macro_f1']:.3f} | {v['labels_with_support']} |")
    lines += [
        "",
        "## Gate behaviour",
        "",
        f"- tiers: {gate['tiers']}",
        f"- accept coverage: {gate['accept_coverage']:.3f}",
        f"- accepted-wrong: {gate['accepted_wrong']} "
        f"({gate['accepted_wrong_rate']:.3f} of accepted routes)",
        f"- confirm band: {gate['confirm_band']}",
        "",
        "## Per language (capability accuracy)",
        "",
        "| language | n | accuracy | 95% CI |",
        "|---|---|---|---|",
    ]
    for lang, v in report["per_language_capability"].items():
        lines.append(f"| {lang} | {v['n']} | {v['accuracy']:.3f} | "
                     f"[{v['accuracy_ci95'][0]:.2f}, {v['accuracy_ci95'][1]:.2f}] |")
    lines += ["", "## Per agent (top 20 by support)", "",
              _md_table(report["per_agent"], "agent", limit=20), "",
              "## Per capability (top 25 by support)", "",
              _md_table(report["per_capability"], "capability", limit=25), "",
              "## Per domain", "",
              _md_table(report["per_domain"], "domain"), "",
              "## Coverage", "",
              f"- capabilities present in test: {report['coverage']['capabilities_in_test']} "
              f"of {report['coverage']['capabilities_in_registry']} in the registry",
              f"- agents present in test: {report['coverage']['agents_in_test']} "
              f"of {report['coverage']['agents_in_registry']} in the registry", "",
              "## Unqualified gaps", "",
              "- Rows cover only capabilities with authored examples; agents and "
              "capabilities absent from the table have **no** measured accuracy and "
              "must not be described as working.",
              "- No adapter, no GPU run, and no human review of this report yet: "
              "`production_qualified`, `execution_authorized` and `auto_promote` "
              "remain false.", "",
              ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Per-agent / per-capability evaluation")
    ap.add_argument("--dataset-version", default="v2")
    ap.add_argument("--split", default="test", choices=["test", "all"])
    ap.add_argument("--out-dir", default=None)
    a = ap.parse_args(argv)

    from aurax.registry import load as load_registry
    from aurax.router.predictor import RouterPredictor

    registry = load_registry(strict=True)
    predictor = RouterPredictor(registry)
    predictor.warmup()
    report = evaluate(registry, predictor, a.dataset_version, a.split)

    out_dir = Path(a.out_dir) if a.out_dir else PATHS.artifacts / "eval" / RELEASE
    out_dir.mkdir(parents=True, exist_ok=True)
    write_json(out_dir / "per_label_eval.json", report)
    (out_dir / "per_label_eval.md").write_text(to_markdown(report), encoding="utf-8")
    print(f"rows={report['n_rows']} "
          f"agent_acc={report['overall']['agent']['accuracy']} "
          f"cap_acc={report['overall']['capability']['accuracy']} "
          f"cap_macroF1={report['overall']['capability']['macro_f1']}")
    print(f"accepted_wrong_rate={report['gate']['accepted_wrong_rate']}")
    print(f"written: {out_dir}/per_label_eval.{{json,md}}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
