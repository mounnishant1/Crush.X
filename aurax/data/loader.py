"""Load a versioned dataset, with approval enforcement."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from ..config import PATHS
from ..utils import read_json, sha256_file
from .review import ReviewLedger
from .schema import TrainingRow

LATEST_VERSION_FILE = "LATEST"


@dataclass
class Dataset:
    version: str
    path: Path
    manifest: dict[str, Any]
    rows: list[TrainingRow]
    train: list[TrainingRow]
    validation: list[TrainingRow]
    test: list[TrainingRow]
    probes: dict[str, list[dict]]
    ledger: ReviewLedger | None

    # -- approval --------------------------------------------------------
    def approval_state(self) -> dict[str, Any]:
        if self.ledger is None:
            return {"approved": 0, "total": len(self.rows), "state": "no_ledger"}
        stats = self.ledger.stats([r.row_id for r in self.rows])
        approved = self.ledger.approved() & {r.row_id for r in self.rows}
        return {
            "approved": len(approved),
            "total": len(self.rows),
            "state": "approved" if len(approved) == len(self.rows) else "partially_reviewed",
            "counts": stats["counts"],
            "chain_ok": stats["chain_ok"],
        }

    def approved(self, minimum_share: float = 1.0) -> list[TrainingRow]:
        """Rows that a named human approved. Refuses below ``minimum_share``."""
        if self.ledger is None:
            raise PermissionError("no review ledger: cannot prove any row was approved")
        approved_ids = self.ledger.approved()
        rows = [r for r in self.rows if r.row_id in approved_ids]
        share = len(rows) / max(1, len(self.rows))
        if share < minimum_share:
            raise PermissionError(
                f"only {len(rows)}/{len(self.rows)} rows ({share:.1%}) are approved; "
                f"{minimum_share:.0%} required by this run mode"
            )
        return rows

    def split_approved(self) -> dict[str, list[TrainingRow]]:
        approved_ids = self.ledger.approved() if self.ledger else set()
        return {
            name: [r for r in rows if r.row_id in approved_ids]
            for name, rows in (
                ("train", self.train), ("validation", self.validation), ("test", self.test)
            )
        }

    def verify_integrity(self) -> dict[str, Any]:
        """Recompute file hashes and compare with the manifest."""
        problems = []
        for name, expected in self.manifest.get("hashes", {}).items():
            path = self.path / name
            if not path.exists():
                problems.append(f"{name}: missing")
                continue
            actual = sha256_file(path)
            if actual != expected:
                problems.append(f"{name}: hash mismatch")
        for name, meta in self.manifest.get("probes", {}).items():
            path = self.path / "probes" / f"{name}.jsonl"
            if not path.exists() or sha256_file(path) != meta["sha256"]:
                problems.append(f"probes/{name}.jsonl: missing or modified")
        return {
            "ok": not problems,
            "problems": problems,
            "dataset_version": self.version,
            "manifest_sha256": self.manifest.get("manifest_sha256"),
        }


def _read_rows(path: Path) -> list[TrainingRow]:
    rows = []
    if not path.exists():
        return rows
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(TrainingRow(**json.loads(line)))
    return rows


def latest_version(explicit: str | None = None) -> str:
    if explicit:
        return explicit
    marker = PATHS.datasets / LATEST_VERSION_FILE
    if marker.exists():
        return marker.read_text(encoding="utf-8").strip()
    versions = sorted(
        p.name for p in PATHS.datasets.iterdir()
        if p.is_dir() and p.name.startswith("v") and (p / "MANIFEST.json").exists()
    )
    if not versions:
        raise FileNotFoundError("no built dataset found; run 'python -m aurax.data.build'")
    return versions[-1]


def load_dataset(
    version: str | None = None,
    *,
    with_ledger: bool = True,
) -> Dataset:
    version = latest_version(version)
    path = PATHS.datasets / version
    manifest = read_json(path / "MANIFEST.json")
    probes: dict[str, list[dict]] = {}
    for name in manifest.get("probes", {}):
        probe_path = path / "probes" / f"{name}.jsonl"
        if probe_path.exists():
            probes[name] = _read_rows_raw(probe_path)
    ledger = ReviewLedger(PATHS.review_ledger) if with_ledger else None
    return Dataset(
        version=version,
        path=path,
        manifest=manifest,
        rows=_read_rows(path / "rows.jsonl"),
        train=_read_rows(path / "train.jsonl"),
        validation=_read_rows(path / "validation.jsonl"),
        test=_read_rows(path / "test.jsonl"),
        probes=probes,
        ledger=ledger,
    )


def _read_rows_raw(path: Path) -> list[dict]:
    out = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def mark_latest(version: str) -> None:
    (PATHS.datasets / LATEST_VERSION_FILE).write_text(version + "\n", encoding="utf-8")
