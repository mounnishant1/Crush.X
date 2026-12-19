"""Human review ledger.

The ledger is append-only and hash-chained.  A dataset can therefore be proven
to have been reviewed by a named human, in a specific order, with nothing edited
after the fact.  **No code path approves a row automatically.**

Typical flow::

    python -m aurax.cli data review queue --limit 40
    python -m aurax.cli data review approve --ids row_a,row_b --reviewer yourname
    python -m aurax.cli data review stats
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

from ..utils import append_jsonl, read_jsonl, sha256_text

DECISIONS = ("approved", "rejected", "quarantined")


class ReviewError(RuntimeError):
    pass


@dataclass
class ReviewEntry:
    row_id: str
    decision: str
    reviewer: str
    note: str
    at: float
    dataset_sha256: str
    prev_hash: str
    hash: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "row_id": self.row_id, "decision": self.decision, "reviewer": self.reviewer,
            "note": self.note, "at": self.at, "dataset_sha256": self.dataset_sha256,
            "prev_hash": self.prev_hash, "hash": self.hash,
        }


def _entry_hash(prev_hash: str, row_id: str, decision: str, reviewer: str,
                note: str, at: float, dataset_sha256: str) -> str:
    return sha256_text(
        "|".join([prev_hash, row_id, decision, reviewer, note, f"{at:.6f}", dataset_sha256])
    )


class ReviewLedger:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.entries: list[ReviewEntry] = []
        for raw in read_jsonl(self.path):
            self.entries.append(ReviewEntry(**raw))

    # -- integrity -------------------------------------------------------
    def verify(self) -> tuple[bool, str]:
        prev = "GENESIS"
        for entry in self.entries:
            expected = _entry_hash(
                prev, entry.row_id, entry.decision, entry.reviewer,
                entry.note, entry.at, entry.dataset_sha256,
            )
            if expected != entry.hash:
                return False, f"hash mismatch at {entry.row_id} ({entry.at})"
            if entry.prev_hash != prev:
                return False, f"broken chain before {entry.row_id}"
            prev = entry.hash
        return True, f"{len(self.entries)} entries verified"

    # -- writes ----------------------------------------------------------
    def record(
        self,
        row_id: str,
        decision: str,
        reviewer: str,
        *,
        dataset_sha256: str,
        note: str = "",
    ) -> ReviewEntry:
        if decision not in DECISIONS:
            raise ReviewError(f"unknown decision {decision!r}")
        if not reviewer or reviewer in {"system", "auto", "bot", "model"}:
            raise ReviewError(
                "reviews must be recorded by a named human reviewer; "
                f"{reviewer!r} is not allowed"
            )
        prev = self.entries[-1].hash if self.entries else "GENESIS"
        at = time.time()
        entry = ReviewEntry(
            row_id=row_id, decision=decision, reviewer=reviewer, note=note,
            at=at, dataset_sha256=dataset_sha256, prev_hash=prev,
            hash=_entry_hash(prev, row_id, decision, reviewer, note, at, dataset_sha256),
        )
        append_jsonl(self.path, entry.as_dict())
        self.entries.append(entry)
        return entry

    def record_many(
        self, row_ids: Sequence[str], decision: str, reviewer: str,
        *, dataset_sha256: str, note: str = "",
    ) -> list[ReviewEntry]:
        return [
            self.record(r, decision, reviewer, dataset_sha256=dataset_sha256, note=note)
            for r in row_ids
        ]

    # -- reads -----------------------------------------------------------
    def latest(self) -> dict[str, str]:
        """Latest decision per row (later entries win)."""
        out: dict[str, str] = {}
        for entry in self.entries:
            out[entry.row_id] = entry.decision
        return out

    def approved(self) -> set[str]:
        return {rid for rid, decision in self.latest().items() if decision == "approved"}

    def stats(self, row_ids: Iterable[str] | None = None) -> dict[str, Any]:
        latest = self.latest()
        pool = set(row_ids) if row_ids is not None else set(latest)
        counts = {"approved": 0, "rejected": 0, "quarantined": 0, "pending": 0}
        for rid in pool:
            counts[latest.get(rid, "pending")] += 1
        reviewers: dict[str, int] = {}
        for entry in self.entries:
            reviewers.setdefault(entry.reviewer, 0)
            if entry.decision == "approved":
                reviewers[entry.reviewer] += 1
        ok, message = self.verify()
        return {
            "total_rows": len(pool),
            "counts": counts,
            "coverage": round((counts["approved"] + counts["rejected"] + counts["quarantined"]) / len(pool), 4)
            if pool else 0.0,
            "reviewers": reviewers,
            "ledger_entries": len(self.entries),
            "chain_ok": ok,
            "chain_message": message,
        }
