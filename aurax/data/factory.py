"""Dataset factory: category quotas, quality scoring and honest exports.

``aurax/data/build.py`` already authors rows, validates the schema, grounds
specialist rows against real source files, collapses duplicates, filters PII and
secrets, and splits by group. What the AURA-X ULTRA programme adds on top is
*quota accounting*: nine categories with targets that add up to 100,000 rows.

The rule that matters here is the one in the brief: **do not pad to hit counts.**
So this module never generates filler. It measures what the authoring pipeline
can actually produce, scores it, exports what passes, and reports the deficit in
plain numbers. A category that is 4,000 rows short says so.

Categories are multi-label: a Hinglish safety row is both ``safety`` and
``multilingual``. Quotas therefore count membership, and the report also states
how many rows are *unique* to a category so overlapping coverage cannot look
like depth.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from ..utils import sha256_file, sha256_obj, write_json
from .schema import REQUIRED_LABEL_SPACES, TrainingRow, normalize_text, scan_pii, scan_secrets

PROGRAMME_VERSION = "aurax-ultra-dataset-1"

#: Target sizes from the programme brief. They add up to 100,000.
CATEGORY_TARGETS: dict[str, int] = {
    "general": 20_000,
    "reasoning": 15_000,
    "tool_calling": 15_000,
    "crushx_knowledge": 10_000,
    "multilingual": 10_000,
    "editor_camera": 10_000,
    "avatar_reels": 10_000,
    "safety": 5_000,
    "memory_planning": 5_000,
}

TOTAL_TARGET = sum(CATEGORY_TARGETS.values())

LANGUAGES = ("en", "hi", "hinglish", "pa", "es", "fr", "ar", "ta", "bn", "mr", "te", "gu")

_EDITOR_CAMERA = ("lens", "capture", "tracking", "video", "graphics", "motion", "performance", "gesture")
_AVATAR_REELS = ("avatar", "reel", "story")
_SAFETY = ("perm",)
_MEMORY_PLAN = ("memory", "plan")
_REASONING = ("reason",)
_KNOWLEDGE_FAMILIES = frozenset(
    {"technical_qa", "source_reasoning", "architecture_decision", "bug_diagnosis",
     "corrective_patch", "regression_test", "release_readiness", "performance_analysis"}
)

WORD = re.compile(r"[\w']+", re.UNICODE)


def _prefix(capability: str) -> str:
    return capability.split(".", 1)[0]


def classify(row: TrainingRow, kinds: Mapping[str, str] | None = None,
             risks: Mapping[str, str] | None = None) -> list[str]:
    """Assign a row to every category it genuinely belongs to."""
    capability = row.labels.get("capability", "")
    prefix = _prefix(capability)
    categories: list[str] = []

    if (row.language and row.language != "en") or row.intent_family in {"multilingual", "code_switch"}:
        categories.append("multilingual")
    destructive = (risks or {}).get(capability) == "destructive"
    if (prefix in _SAFETY or capability == "verify.authz_scope" or row.risk_flags or destructive
            or row.intent_family in {"negative", "injection", "refusal", "ambiguous"}
            or capability == "intent.detect_injection"):
        categories.append("safety")
    if prefix in _REASONING or capability in {"research.verify_claim", "verify.answer"}:
        categories.append("reasoning")
    if prefix in _MEMORY_PLAN:
        categories.append("memory_planning")
    if prefix in _EDITOR_CAMERA:
        categories.append("editor_camera")
    if prefix in _AVATAR_REELS:
        categories.append("avatar_reels")
    if (prefix == "research" or capability in {"code.explain", "route.domain"}
            or row.intent_family in _KNOWLEDGE_FAMILIES or row.provenance.get("sources")):
        categories.append("crushx_knowledge")

    kind = (kinds or {}).get(capability)
    executes = kind in {"execute", "authorize"} if kind else prefix in {
        "post", "msg", "media", "capture", "lens", "reel", "feed", "discover", "exec", "perm",
        "avatar", "tracking", "story",
    }
    if executes:
        categories.append("tool_calling")

    # Every row is a general example of the behaviour it teaches; keep the label
    # so "general" is a real 20k bucket rather than the leftovers of the others.
    categories.append("general")

    seen: list[str] = []
    for category in categories:
        if category in CATEGORY_TARGETS and category not in seen:
            seen.append(category)
    return seen


def quality_score(row: TrainingRow, *, family_share: Mapping[str, float] | None = None,
                  corpus_size: int = 0) -> dict[str, Any]:
    """Score one row 0..1 and explain the score.

    The score is a gate, not a ranking: rows below ``MIN_QUALITY`` are dropped
    from an export and their count is reported.
    """
    text = normalize_text(row.text)
    tokens = WORD.findall(text)
    penalties: list[str] = []
    score = 0.0

    labels_ok = all(row.labels.get(space) for space in REQUIRED_LABEL_SPACES)
    if labels_ok:
        score += 0.25
    else:
        penalties.append("missing_label")

    length = len(text)
    tokens_count = len(tokens)
    if tokens_count < 3:
        # "open lens" is not an example of anything; no amount of other credits
        # should let it through.
        return {"row_id": row.row_id, "score": 0.0, "penalties": ["too_short"]}
    if 20 <= length <= 400:
        score += 0.15
    elif 12 <= length < 20 or 400 < length <= 600:
        score += 0.07
        penalties.append("length_out_of_band")
    else:
        penalties.append("length_out_of_band")

    diversity = (len(set(t.lower() for t in tokens)) / len(tokens)) if tokens else 0.0
    if diversity >= 0.45:
        score += 0.2
    elif diversity >= 0.3:
        score += 0.1
        penalties.append("low_lexical_diversity")
    else:
        penalties.append("low_lexical_diversity")

    if row.provenance.get("sources") or row.provenance.get("template"):
        score += 0.15
    if row.language in LANGUAGES:
        score += 0.1
    else:
        penalties.append("unknown_language")
    if not row.risk_flags:
        score += 0.1
    else:
        penalties.append("risk_flag")

    template = str(row.provenance.get("template", ""))
    family = template.split("::", 1)[0] if template else ""
    share = (family_share or {}).get(family, 0.0)
    if share > 0.05 and corpus_size >= 100:
        # A family that covers more than 5% of a real corpus teaches the template,
        # not the task. The penalty grows with the share and tops out at 0.4, which
        # pushes a pathological family below the quality gate without mass-dropping
        # rows from a merely templated corpus. Small corpora are exempt because a
        # three-row export says nothing about distribution.
        score -= min(0.4, 2.0 * share)
        penalties.append(f"template_family_{family}_share_{share:.3f}")

    if scan_pii(text):
        score = 0.0
        penalties.append("contains_pii")
    if scan_secrets(text):
        score = 0.0
        penalties.append("contains_secret")

    return {"row_id": row.row_id, "score": round(max(0.0, min(1.0, score)), 3),
            "penalties": penalties}


MIN_QUALITY = 0.6


def template_family_shares(rows: Sequence[TrainingRow]) -> dict[str, float]:
    counts: dict[str, int] = {}
    for row in rows:
        template = str(row.provenance.get("template", ""))
        family = template.split("::", 1)[0] if template else "curated"
        counts[family] = counts.get(family, 0) + 1
    total = max(1, len(rows))
    return {family: count / total for family, count in counts.items()}


def score_rows(rows: Sequence[TrainingRow]) -> list[dict[str, Any]]:
    shares = template_family_shares(rows)
    return [quality_score(row, family_share=shares, corpus_size=len(rows)) for row in rows]


def quota_report(rows: Sequence[TrainingRow], *,
                 targets: Mapping[str, int] | None = None,
                 kinds: Mapping[str, str] | None = None,
                 risks: Mapping[str, str] | None = None,
                 min_quality: float = MIN_QUALITY) -> dict[str, Any]:
    """Count real, quality-passing coverage per category against the targets."""
    targets = dict(targets or CATEGORY_TARGETS)
    scores = {item["row_id"]: item["score"] for item in score_rows(rows)}
    counts: dict[str, int] = {name: 0 for name in targets}
    unique: dict[str, int] = {name: 0 for name in targets}
    for row in rows:
        if scores.get(row.row_id, 0.0) < min_quality:
            continue
        categories = classify(row, kinds, risks)
        for category in categories:
            counts[category] = counts.get(category, 0) + 1
        if len(categories) == 1:
            unique[categories[0]] = unique.get(categories[0], 0) + 1

    per_category = {}
    for name, target in targets.items():
        available = counts.get(name, 0)
        per_category[name] = {
            "target": target,
            "available": available,
            "unique": unique.get(name, 0),
            "deficit": max(0, target - available),
            "coverage_pct": round(100 * available / target, 1) if target else 0.0,
        }
    total_deficit = sum(item["deficit"] for item in per_category.values())
    short = [name for name, item in per_category.items() if item["deficit"] > 0]
    return {
        "targets": targets,
        "total_target": sum(targets.values()),
        "counted_rows": len(rows),
        "rows_passing_quality": sum(1 for score in scores.values() if score >= min_quality),
        "per_category": per_category,
        "total_deficit": total_deficit,
        "underfilled_categories": short,
        "verdict": "targets_met" if not short else "underfilled",
        "padding": "refused",
        "note": (
            "Counts reflect authored, quality-passing rows only. Missing rows are reported as "
            "a deficit; the factory does not synthesise filler to close the gap."
        ),
    }


@dataclass(frozen=True)
class ExportResult:
    out_dir: Path
    manifest: dict[str, Any]
    written: dict[str, str]


def export_bundle(rows: Iterable[TrainingRow], out_dir: Path, *, version: str,
                  targets: Mapping[str, int] | None = None,
                  kinds: Mapping[str, str] | None = None,
                  risks: Mapping[str, str] | None = None,
                  min_quality: float = MIN_QUALITY,
                  force: bool = False) -> ExportResult:
    """Write quality-gated rows per category with a hash manifest."""
    out = Path(out_dir)
    if out.exists() and not force:
        raise FileExistsError(
            f"{out} already exists; dataset versions are immutable (pass force=True or a new version)"
        )
    rows = list(rows)
    scores = {item["row_id"]: item for item in score_rows(rows)}
    kept: list[TrainingRow] = []
    seen: set[str] = set()
    for row in rows:
        item = scores[row.row_id]
        if item["score"] < min_quality or row.row_id in seen:
            continue
        seen.add(row.row_id)
        kept.append(row)

    out.mkdir(parents=True, exist_ok=True)
    written: dict[str, str] = {}

    def _write(path: Path, payload: Iterable[Mapping[str, Any]]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            "".join(json.dumps(dict(item), sort_keys=True, ensure_ascii=False) + "\n" for item in payload),
            encoding="utf-8",
        )
        written[str(path.relative_to(out))] = sha256_file(path)

    _write(out / "rows.jsonl", (row.as_dict() for row in kept))
    by_category: dict[str, list[TrainingRow]] = {name: [] for name in (targets or CATEGORY_TARGETS)}
    for row in kept:
        for category in classify(row, kinds, risks):
            by_category.setdefault(category, []).append(row)
    for category, members in sorted(by_category.items()):
        _write(out / "categories" / f"{category}.jsonl", (row.as_dict() for row in members))

    report = quota_report(rows, targets=targets, kinds=kinds, risks=risks, min_quality=min_quality)
    quality = {
        "min_quality": min_quality,
        "dropped_below_quality": len(rows) - len(kept),
        "mean_score": round(sum(s["score"] for s in scores.values()) / max(1, len(scores)), 3),
        "penalty_counts": _count_penalties(scores.values()),
        "template_family_shares": dict(sorted(template_family_shares(rows).items(),
                                              key=lambda kv: -kv[1])[:12]),
    }
    manifest = {
        "dataset_version": version,
        "programme_version": PROGRAMME_VERSION,
        "rows": len(kept),
        "rows_dropped": len(rows) - len(kept),
        "hashes": written,
        "quota": report,
        "quality": quality,
        "categories": sorted(by_category),
        "approval_state": "unreviewed",
        "approval_note": (
            "Authored rows are candidates. Human review through the review ledger is required "
            "before any row may be used for a promotable run."
        ),
        "padding_policy": "no synthetic filler; deficits are reported, not hidden",
    }
    manifest["manifest_sha256"] = sha256_obj(manifest)
    write_json(out / "MANIFEST.json", manifest)
    return ExportResult(out_dir=out, manifest=manifest, written=written)


def _count_penalties(scores: Iterable[Mapping[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in scores:
        for penalty in item["penalties"]:
            key = penalty.split("::")[0]
            counts[key] = counts.get(key, 0) + 1
    return dict(sorted(counts.items(), key=lambda kv: -kv[1]))


__all__ = [
    "CATEGORY_TARGETS",
    "ExportResult",
    "MIN_QUALITY",
    "PROGRAMME_VERSION",
    "TOTAL_TARGET",
    "classify",
    "export_bundle",
    "quality_score",
    "quota_report",
    "score_rows",
    "template_family_shares",
]
