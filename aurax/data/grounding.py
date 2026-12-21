"""Source grounding for training rows.

A specialist row is only allowed to talk about code that exists.  Every row that
makes a claim about the repository carries:

.. code-block:: python

    provenance["sources"] = [
        {"path": "web/runtime/gestures.js", "symbol": "export class GestureArbiter",
         "claim": "the arbiter is the single owner of an active pointer"},
    ]

This module resolves each reference against the working tree and fails the
dataset build when a row cites something that is not there.  That is the
mechanical answer to "never fabricate source files": the build refuses.

It also handles the case the mission asks for explicitly - a named file that
does **not** exist.  A row may cite ``missing: Feed.jsx`` as a *negative* claim;
such rows must be labelled ``source_absent`` and must not cite any symbol, so a
question about ``Feed.jsx`` teaches the honest answer instead of a fabricated one.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from ..config import PATHS
from ..registry.verify import check_reference

#: risk flag attached to a row that asserts a named artefact is absent
ABSENT_FLAG = "source_absent"


@dataclass
class GroundingResult:
    checked: int
    ok: int
    failures: list[dict[str, Any]]
    by_kind: dict[str, int]

    @property
    def passed(self) -> bool:
        return not self.failures

    def as_dict(self) -> dict[str, Any]:
        return {
            "checked": self.checked,
            "ok": self.ok,
            "failed": len(self.failures),
            "by_kind": self.by_kind,
            "failures": self.failures[:50],
            "status": "grounded" if self.passed else "failed",
        }


def resolve_reference(root: Path, source: dict[str, Any]) -> tuple[bool, str]:
    """Verify one ``{"path", "symbol"}`` reference (or one ``missing:`` claim)."""
    raw_path = str(source.get("path", "")).strip()
    symbol = source.get("symbol")
    if not raw_path:
        return False, "source has no path"
    if raw_path.startswith("missing:"):
        # Negative claim: the artefact must genuinely be absent.
        target = raw_path.split(":", 1)[1].strip()
        if symbol:
            return False, "a negative claim must not cite a symbol"
        exists = (root / target).exists()
        return (not exists), ("absent, as claimed" if not exists else f"{target} exists; claim is wrong")
    return check_reference(root, f"{raw_path}::{symbol}" if symbol else raw_path)


def ground_rows(rows: Iterable[Any], root: Path | None = None) -> GroundingResult:
    """Check every cited source on every row.

    ``rows`` may be :class:`aurax.data.schema.TrainingRow` objects or plain dicts.
    """
    root = root or PATHS.root
    checked = 0
    ok = 0
    failures: list[dict[str, Any]] = []
    by_kind: dict[str, int] = {}

    for row in rows:
        data = row.as_dict() if hasattr(row, "as_dict") else dict(row)
        row_id = data.get("row_id", "?")
        provenance = data.get("provenance") or {}
        sources = provenance.get("sources") or []
        flags = set(data.get("risk_flags") or [])
        for source in sources:
            checked += 1
            kind = "absent_claim" if str(source.get("path", "")).startswith("missing:") else "present"
            by_kind[kind] = by_kind.get(kind, 0) + 1
            good, detail = resolve_reference(root, source)
            if good and kind == "absent_claim" and ABSENT_FLAG not in flags:
                good, detail = False, f"negative claim without the {ABSENT_FLAG} risk flag"
            if good:
                ok += 1
            else:
                failures.append({
                    "row_id": row_id,
                    "path": source.get("path"),
                    "symbol": source.get("symbol"),
                    "claim": source.get("claim", ""),
                    "detail": detail,
                })
    return GroundingResult(checked=checked, ok=ok, failures=failures, by_kind=by_kind)


def missing_source_questions(names: Iterable[str], root: Path | None = None) -> list[dict[str, str]]:
    """Turn the mission's named-but-absent files into verified negative claims.

    Returns only the names that are genuinely absent, so the dataset can teach
    "this file is not in this repository" with the receipt attached.
    """
    root = root or PATHS.root
    out: list[dict[str, str]] = []
    for name in names:
        candidate = root / name
        if candidate.exists():
            continue
        out.append({"name": name, "claim": f"{name} is not present in this repository"})
    return out
