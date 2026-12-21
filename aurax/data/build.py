"""Build a versioned, hashed dataset from authored candidates.

Outputs (never mutated in place - a new version directory is created instead)::

    datasets/<version>/rows.jsonl
    datasets/<version>/train.jsonl
    datasets/<version>/validation.jsonl
    datasets/<version>/test.jsonl
    datasets/<version>/probes/*.jsonl
    datasets/<version>/MANIFEST.json

The manifest records hashes, provenance, license, class distributions, coverage
gaps, de-duplication actions, semantic-overlap conflicts and the split digest so
that any later claim ("we trained on N approved rows") can be checked.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

from ..config import PATHS, SCHEMA_VERSION
from ..pipeline.intent import INTENTS
from ..registry import load as load_registry
from ..utils import json_dumps, sha256_file, sha256_obj, write_json
from . import authoring, specialists
from .dedupe import deduplicate, semantic_overlaps
from .grounding import ground_rows
from .schema import (
    TrainingRow,
    build_row,
    detect_label_conflicts,
    scan_pii,
    scan_secrets,
    validate_rows,
)
from .split import class_distribution, coverage_report, group_split, leakage_audit

DEFAULT_VERSION = "v1"
SPLIT_SEED = 20261219


def _write_rows(path: Path, rows: list[TrainingRow]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(r.as_dict(), sort_keys=True, ensure_ascii=False) + "\n" for r in rows)
    path.write_text(text, encoding="utf-8")
    return sha256_file(path)


def _probe_rows(probes: dict[str, Any]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for name, payload in probes.items():
        rows = []
        for item in payload:
            if isinstance(item, str):
                rows.append({"text": item, "probe": name})
            elif isinstance(item, tuple):
                rows.append({"text": item[0], "expect": list(item[1:]), "probe": name})
            else:
                rows.append({"value": item, "probe": name})
        out[name] = rows
    return out


def build_dataset(version: str = DEFAULT_VERSION, force: bool = False) -> dict[str, Any]:
    registry = load_registry(strict=True)
    out_dir = PATHS.datasets / version
    if out_dir.exists() and not force:
        raise SystemExit(
            f"{out_dir} already exists. Dataset versions are immutable; pass --force or use a "
            f"new --version (e.g. v2) to rebuild."
        )
    out_dir.mkdir(parents=True, exist_ok=True)

    started = time.time()
    bundle = authoring.build_all(registry)
    rows: list[TrainingRow] = bundle["rows"]

    # Specialist rows (Story Motion X) join the routing corpus.  They are authored
    # candidates exactly like the rest: no row here is approved by being written.
    specialist_bundle = specialists.build_all(registry)
    rows = rows + specialist_bundle["rows"]

    # Identical text + identical labels is the same row: keep the first occurrence
    # (generation order is deterministic) and record how many were collapsed.
    seen_ids: set[str] = set()
    unique_rows: list[TrainingRow] = []
    for row in rows:
        if row.row_id in seen_ids:
            continue
        seen_ids.add(row.row_id)
        unique_rows.append(row)
    collapsed_same_row = len(rows) - len(unique_rows)
    rows = unique_rows

    problems = validate_rows(
        rows,
        agent_ids=registry.agent_ids(),
        capability_ids=registry.capability_ids(),
        domain_ids=registry.domains(),
        intent_ids=INTENTS,
    )
    if problems:
        print("dataset validation failed:", file=sys.stderr)
        for problem in problems[:40]:
            print(f"  - {problem}", file=sys.stderr)
        raise SystemExit(2)

    # Source grounding: a specialist row may only cite code that exists. A row
    # that cites a missing path fails the build rather than teaching a fiction.
    grounding = ground_rows(rows)
    if not grounding.passed:
        print("source grounding failed for specialist rows:", file=sys.stderr)
        for failure in grounding.failures[:20]:
            print(f"  - {failure['row_id']}: {failure['path']} :: {failure['detail']}", file=sys.stderr)
        raise SystemExit(3)

    conflicts = detect_label_conflicts(rows)
    kept, duplicate_pairs = deduplicate(rows, threshold=0.85)
    overlaps = semantic_overlaps(kept, threshold=0.9)

    pii_hits = []
    secret_hits = []
    for row in kept:
        hits = scan_pii(row.text)
        if hits:
            pii_hits.append({"row_id": row.row_id, "kinds": hits})
        secret = scan_secrets(row.text)
        if secret:
            secret_hits.append({"row_id": row.row_id, "kinds": secret})
    if pii_hits:
        kept = [r for r in kept if r.row_id not in {h["row_id"] for h in pii_hits}]
    if secret_hits:
        # A credential in a training row is a leak whether or not it is real.
        kept = [r for r in kept if r.row_id not in {h["row_id"] for h in secret_hits}]

    split = group_split(kept, seed=SPLIT_SEED, label_space="capability")
    audit = leakage_audit(split)

    hashes = {
        "rows.jsonl": _write_rows(out_dir / "rows.jsonl", kept),
        "train.jsonl": _write_rows(out_dir / "train.jsonl", split.train),
        "validation.jsonl": _write_rows(out_dir / "validation.jsonl", split.validation),
        "test.jsonl": _write_rows(out_dir / "test.jsonl", split.test),
    }

    probe_rows = _probe_rows(bundle["probes"])
    probe_hashes = {}
    for name, rows_ in probe_rows.items():
        path = out_dir / "probes" / f"{name}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            "".join(json.dumps(r, sort_keys=True, ensure_ascii=False) + "\n" for r in rows_),
            encoding="utf-8",
        )
        probe_hashes[name] = {"sha256": sha256_file(path), "count": len(rows_)}

    from ..registry.specialists import as_manifest as _specialists_manifest

    specialists_manifest = _specialists_manifest(registry.agent_ids(), registry.capability_ids())
    routable_caps = [c.id for c in registry.routable_capabilities()]
    non_routable_caps = [c.id for c in registry.capabilities if not c.routable]

    manifest = {
        "dataset_version": version,
        "schema_version": SCHEMA_VERSION,
        "authoring_version": authoring.AUTHORING_VERSION,
        "registry_version": registry.meta.get("registry_version"),
        "created_at": time.time(),
        "build_seconds": round(time.time() - started, 2),
        "split_seed": SPLIT_SEED,
        "split": split.as_dict(),
        "split_digest": split.digest,
        "counts": {
            "authored_candidates": len(rows) + collapsed_same_row,
            "collapsed_identical_rows": collapsed_same_row,
            "after_dedupe": len(kept),
            "removed_duplicates": len(rows) - len(kept),
            "removed_pii": len(pii_hits),
            "removed_secrets": len(secret_hits),
        },
        "hashes": hashes,
        "probes": probe_hashes,
        "provenance": {
            "source": "aurax-authored",
            "author": "aurax-authoring pipeline (template + curated)",
            "license": "CC0-1.0 (authored in-repo; no third-party corpus)",
            "third_party_content": False,
            "personal_data": False,
            "pii_scan": {"rows_flagged": len(pii_hits), "hits": pii_hits[:20]},
            "secret_scan": {"rows_flagged": len(secret_hits), "hits": secret_hits[:20],
                            "patterns": [label for _, label in __import__(
                                "aurax.data.schema", fromlist=["SECRET_PATTERNS"]).SECRET_PATTERNS]},
            "synthetic_share": round(
                sum(1 for r in kept if r.provenance.get("synthetic")) / max(1, len(kept)), 4
            ),
            "families": sorted({r.intent_family for r in kept}),
        },
        "dedupe": {
            "exact": sum(1 for p in duplicate_pairs if p.kind == "exact"),
            "near": sum(1 for p in duplicate_pairs if p.kind == "near"),
            "threshold": 0.85,
            "sample": [p.as_dict() for p in duplicate_pairs[:20]],
        },
        "label_conflicts": {"count": len(conflicts), "sample": conflicts[:10]},
        "semantic_overlap": {"count": len(overlaps), "sample": overlaps[:20]},
        "leakage_audit": audit,
        "class_distribution": {
            space: {
                "train": class_distribution(split.train, space),
                "validation": class_distribution(split.validation, space),
                "test": class_distribution(split.test, space),
            }
            for space in ("agent", "capability", "domain", "intent")
        },
        "coverage": {
            "routable": coverage_report(kept, routable_caps, "capability"),
            "non_routable_capabilities": non_routable_caps,
            "pipeline_level_intents": [
                i for i in INTENTS if i not in {r.labels["intent"] for r in kept}
            ],
            "agents_without_rows": [
                a.id for a in registry.agents if a.id not in {r.labels["agent"] for r in kept}
            ],
        },
        "specialists": {
            **specialist_bundle["summary"],
            "grounding": grounding.as_dict(),
            "manifest": specialists_manifest,
        },
        "approval_state": "unreviewed",
        "approval_note": (
            "Rows were authored by the build pipeline and have NOT been reviewed by a human. "
            "They must be approved through registry/review_ledger.jsonl before a run can be "
            "promoted. Training with --provisional is possible but produces non-promotable "
            "artefacts and fails production qualification gate 4."
        ),
    }
    manifest["manifest_sha256"] = sha256_obj({k: v for k, v in manifest.items() if k != "manifest_sha256"})
    write_json(out_dir / "MANIFEST.json", manifest)

    print(f"dataset {version}: {len(kept)} rows "
          f"(train {len(split.train)} / val {len(split.validation)} / test {len(split.test)})")
    print(f"  dedupe removed {len(rows) - len(kept)}, label conflicts {len(conflicts)}, "
          f"semantic overlaps {len(overlaps)}, pii rows {len(pii_hits)}")
    print(f"  leakage audit ok={audit['ok']}")
    return manifest


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    version = DEFAULT_VERSION
    force = "--force" in argv
    for index, arg in enumerate(argv):
        if arg == "--version" and index + 1 < len(argv):
            version = argv[index + 1]
    build_dataset(version, force=force)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
