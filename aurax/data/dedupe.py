"""Duplicate, near-duplicate and semantic-overlap detection.

Three distinct problems, three distinct detectors:

1. **exact duplicates** - identical normalised text.
2. **near duplicates** - same request phrased with minor edits (token Jaccard or
   TF-IDF cosine above a threshold).  These are removed so a paraphrase cannot
   appear in both train and test under different row ids.
3. **semantic overlap conflicts** - texts that are lexically close but carry
   *different* labels.  These are not deleted silently: they are reported,
   because they are exactly the ambiguous cases the router must learn to handle.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Sequence

from .schema import TrainingRow, normalize_text


def _tokens(text: str) -> set[str]:
    return set(normalize_text(text).split())


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


@dataclass
class DuplicatePair:
    keep: str
    drop: str
    kind: str
    similarity: float

    def as_dict(self) -> dict:
        return {"keep": self.keep, "drop": self.drop, "kind": self.kind,
                "similarity": round(self.similarity, 4)}


def find_duplicates(rows: Sequence[TrainingRow], threshold: float = 0.85) -> list[DuplicatePair]:
    """Return duplicate pairs; the earlier row is always the one kept."""
    pairs: list[DuplicatePair] = []
    by_norm: dict[str, str] = {}
    token_sets: list[tuple[str, set[str], TrainingRow]] = []

    for row in rows:
        norm = normalize_text(row.text)
        if norm in by_norm:
            pairs.append(DuplicatePair(by_norm[norm], row.row_id, "exact", 1.0))
            continue
        by_norm[norm] = row.row_id

        toks = _tokens(row.text)
        hit = None
        for kept_id, kept_tokens, kept_row in token_sets:
            if kept_row.group_id == row.group_id:
                continue  # same template family: intentional variation, not a duplicate
            score = jaccard(toks, kept_tokens)
            if score >= threshold:
                hit = (kept_id, score)
                break
        if hit:
            pairs.append(DuplicatePair(hit[0], row.row_id, "near", hit[1]))
        else:
            token_sets.append((row.row_id, toks, row))
    return pairs


def semantic_overlaps(
    rows: Sequence[TrainingRow],
    threshold: float = 0.9,
    max_report: int = 200,
) -> list[dict]:
    """Pairs of texts that are lexically near-identical but labelled differently."""
    out: list[dict] = []
    token_sets = [(r.row_id, _tokens(r.text), r) for r in rows]
    for i in range(len(token_sets)):
        rid_a, tok_a, row_a = token_sets[i]
        for j in range(i + 1, len(token_sets)):
            rid_b, tok_b, row_b = token_sets[j]
            if row_a.labels == row_b.labels:
                continue
            score = jaccard(tok_a, tok_b)
            if score >= threshold:
                out.append({
                    "a": rid_a,
                    "b": rid_b,
                    "similarity": round(score, 4),
                    "labels_a": row_a.labels,
                    "labels_b": row_b.labels,
                    "text_a": row_a.text,
                    "text_b": row_b.text,
                })
                if len(out) >= max_report:
                    return out
    return out


def deduplicate(rows: Sequence[TrainingRow], threshold: float = 0.85) -> tuple[list[TrainingRow], list[DuplicatePair]]:
    pairs = find_duplicates(rows, threshold=threshold)
    drop = {p.drop for p in pairs}
    kept = [r for r in rows if r.row_id not in drop]
    return kept, pairs


def template_family_report(rows: Iterable[TrainingRow]) -> dict[str, dict[str, int]]:
    """Rows per template family - a blunt instrument for spotting over-templating."""
    out: dict[str, dict[str, int]] = {}
    for row in rows:
        family = row.intent_family
        out.setdefault(family, {"rows": 0, "groups": 0})
        out[family]["rows"] += 1
    for row in rows:
        out[row.intent_family]["groups"] = len({r.group_id for r in rows if r.intent_family == row.intent_family})
    return out
