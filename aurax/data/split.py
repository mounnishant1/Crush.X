"""Group-based, deterministic train/validation/test separation.

Rules that this module guarantees (and that the leakage auditor re-checks):

* a ``group_id`` appears in exactly one split;
* every class with >= ``min_group_per_class`` groups appears in train;
* the split is a pure function of (row ids, group ids, seed, ratios), so it can
  be reproduced and audited later;
* the test split is never used for model selection.
"""
from __future__ import annotations

import hashlib
from collections import defaultdict
from dataclasses import dataclass
from typing import Iterable, Sequence

from ..utils import sha256_obj
from .schema import TrainingRow

RATIOS = {"train": 0.70, "validation": 0.15, "test": 0.15}


@dataclass
class SplitResult:
    train: list[TrainingRow]
    validation: list[TrainingRow]
    test: list[TrainingRow]
    seed: int
    ratios: dict[str, float]

    def as_dict(self) -> dict:
        return {
            "counts": {
                "train": len(self.train),
                "validation": len(self.validation),
                "test": len(self.test),
            },
            "seed": self.seed,
            "ratios": self.ratios,
            "groups": {
                "train": len({r.group_id for r in self.train}),
                "validation": len({r.group_id for r in self.validation}),
                "test": len({r.group_id for r in self.test}),
            },
        }

    @property
    def digest(self) -> str:
        return sha256_obj({
            "train": sorted(r.row_id for r in self.train),
            "validation": sorted(r.row_id for r in self.validation),
            "test": sorted(r.row_id for r in self.test),
        })


def _rank(seed: int, group_id: str) -> float:
    """Deterministic pseudo-random rank in [0,1) for a group."""
    digest = hashlib.sha256(f"{seed}:{group_id}".encode()).hexdigest()
    return int(digest[:16], 16) / float(1 << 64)


def group_split(
    rows: Sequence[TrainingRow],
    seed: int = 20261219,
    ratios: dict[str, float] | None = None,
    label_space: str = "capability",
    min_groups_per_class: int = 2,
    require_test_coverage: bool = True,
) -> SplitResult:
    ratios = dict(ratios or RATIOS)
    if abs(sum(ratios.values()) - 1.0) > 1e-6:
        raise ValueError("split ratios must sum to 1")

    groups: dict[str, list[TrainingRow]] = defaultdict(list)
    for row in rows:
        groups[row.group_id].append(row)

    ordered = sorted(groups)
    ranked = sorted(ordered, key=lambda g: (_rank(seed, g), g))

    # Reserve at least one group per class for training.
    class_groups: dict[str, set[str]] = defaultdict(set)
    for group_id, members in groups.items():
        for label in {m.labels.get(label_space, "") for m in members}:
            class_groups[label].add(group_id)
    must_train: set[str] = set()
    for label, gids in class_groups.items():
        if len(gids) <= min_groups_per_class:
            must_train |= gids
        else:
            first = sorted(gids, key=lambda g: (_rank(seed, g), g))[0]
            must_train.add(first)

    n = len(ranked)
    n_train = int(round(n * ratios["train"]))
    n_val = int(round(n * ratios["validation"]))

    train_groups: set[str] = set(must_train)
    for group_id in ranked:
        if len(train_groups) >= max(n_train, len(must_train)):
            break
        train_groups.add(group_id)

    rest = [g for g in ranked if g not in train_groups]
    validation_groups = set(rest[:n_val])
    test_groups = set(rest[n_val:])

    # A class with two groups must still appear in validation or test, otherwise
    # "unseen class" errors look like router failures.
    covered = set()
    for split_groups in (validation_groups, test_groups):
        for g in split_groups:
            for row in groups[g]:
                covered.add(row.labels.get(label_space, ""))
    for label, gids in class_groups.items():
        if label in covered or len(gids) <= 1:
            continue
        spare = [g for g in gids if g in test_groups]
        if spare:
            continue
        candidates = [g for g in gids if g not in train_groups]
        if candidates:
            validation_groups.add(candidates[0])

    # Held-out evaluation needs every class to *exist* in the test split, not just
    # in validation: a class that only lands in validation cannot be scored on
    # held-out data at all.  Move one group per uncovered class into test when a
    # spare group exists, and let the caller see the classes that had none.
    if require_test_coverage:
        # One group per class is not enough to evaluate a class: a specialist with
        # 30 rows whose only test group holds 3 of them cannot be scored. Aim for
        # the test ratio *per class*, not just presence.
        test_groups_by_class: dict[str, set[str]] = defaultdict(set)
        for g in test_groups - validation_groups:
            for row in groups[g]:
                test_groups_by_class[row.labels.get(label_space, "")].add(g)
        for label, gids in sorted(class_groups.items()):
            want = max(1, int(round(len(gids) * ratios["test"])))
            held = test_groups_by_class[label]
            if len(held) >= want:
                continue
            for candidate in [g for g in ranked if g in gids and g not in train_groups
                              and g not in held]:
                validation_groups.discard(candidate)
                test_groups.add(candidate)
                held.add(candidate)
                if len(held) >= want:
                    break

        test_covered: set[str] = set()
        for g in test_groups - validation_groups:
            for row in groups[g]:
                test_covered.add(row.labels.get(label_space, ""))
        for label, gids in sorted(class_groups.items()):
            if label in test_covered:
                continue
            candidates = [g for g in ranked if g in gids and g not in train_groups]
            if candidates:
                chosen = candidates[0]
                # take it out of validation, otherwise the set difference below
                # silently keeps it there and the class still never reaches test
                validation_groups.discard(chosen)
                test_groups.add(chosen)

    def collect(group_set: set[str]) -> list[TrainingRow]:
        out: list[TrainingRow] = []
        for g in sorted(group_set):
            out.extend(sorted(groups[g], key=lambda r: r.row_id))
        return out

    return SplitResult(
        train=collect(train_groups),
        validation=collect(validation_groups),
        test=collect(test_groups - validation_groups),
        seed=seed,
        ratios=ratios,
    )


def leakage_audit(split: SplitResult) -> dict:
    """Prove that no group, and no normalised text, crosses splits."""
    from .schema import normalize_text

    sets = {"train": split.train, "validation": split.validation, "test": split.test}
    group_owners: dict[str, set[str]] = defaultdict(set)
    text_owners: dict[str, set[str]] = defaultdict(set)
    for name, rows in sets.items():
        for row in rows:
            group_owners[row.group_id].add(name)
            text_owners[normalize_text(row.text)].add(name)

    group_leaks = {g: sorted(owners) for g, owners in group_owners.items() if len(owners) > 1}
    text_leaks = {t: sorted(owners) for t, owners in text_owners.items() if len(owners) > 1}
    return {
        "ok": not group_leaks and not text_leaks,
        "group_leaks": list(group_leaks)[:20],
        "group_leak_count": len(group_leaks),
        "text_leaks": list(text_leaks)[:20],
        "text_leak_count": len(text_leaks),
        "empty_splits": [name for name, rows in sets.items() if not rows],
    }


def class_distribution(rows: Iterable[TrainingRow], label_space: str) -> dict[str, int]:
    out: dict[str, int] = defaultdict(int)
    for row in rows:
        out[row.labels.get(label_space, "<missing>")] += 1
    return dict(sorted(out.items(), key=lambda kv: (-kv[1], kv[0])))


def coverage_report(
    rows: Iterable[TrainingRow],
    all_labels: Iterable[str],
    label_space: str = "capability",
    minimum_rows: int = 3,
) -> dict:
    """Which registry entries the dataset actually covers, and how thinly."""
    counts = class_distribution(rows, label_space)
    labels = sorted(all_labels)
    missing = [label for label in labels if counts.get(label, 0) == 0]
    thin = [label for label in labels if 0 < counts.get(label, 0) < minimum_rows]
    return {
        "label_space": label_space,
        "registry_labels": len(labels),
        "covered": len(labels) - len(missing),
        "coverage_ratio": round((len(labels) - len(missing)) / len(labels), 4) if labels else 0.0,
        "untrainable_labels": missing,
        "thin_labels": thin,
        "thin_threshold_rows": minimum_rows,
        "counts": counts,
    }
