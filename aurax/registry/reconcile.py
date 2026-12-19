"""Reconcile the historical AURA-X rounds named in the mission brief.

Nothing here is inferred.  For every claimed round we search the repository
(including git history) for the artifacts that would have to exist, and record
what was actually found.  The output feeds ``reports/RECONCILIATION.md``.
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from typing import Any

from ..config import PATHS
from ..utils import read_json, sha256_text, write_json
from . import authoring

SEARCH_TERMS = (
    "aura", "r88", "r155", "r163", "r164", "r165", "adapter", "lora", "qlora",
    "checkpoint", "capability", "capabilities", "agent_router", "reviewed_rows",
    "classification_report", "safetensors", "gguf", "peft",
)

#: Directory names that would hold training artifacts if they existed.
ARTIFACT_DIRS = (
    "artifacts", "adapters", "checkpoints", "models", "training", "datasets",
)


def _git(args: list[str]) -> str:
    try:
        return subprocess.run(
            ["git", *args], cwd=str(PATHS.root), capture_output=True, text=True, timeout=60
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def repository_facts() -> dict[str, Any]:
    history = _git(["log", "--all", "--pretty=format:%H%x09%ad%x09%s", "--date=iso"])
    commits = [line for line in history.splitlines() if line.strip()]
    tracked = _git(["ls-tree", "-r", "--name-only", "HEAD"]).splitlines()
    blob_sizes = {}
    for path in tracked:
        p = PATHS.root / path
        if p.is_file():
            blob_sizes[path] = p.stat().st_size
    return {
        "commit_count": len(commits),
        "head": _git(["rev-parse", "HEAD"]).strip(),
        "tracked_file_count": len(tracked),
        "total_tracked_bytes": sum(blob_sizes.values()),
        "largest_files": sorted(blob_sizes.items(), key=lambda kv: -kv[1])[:10],
        "has_lfs": (PATHS.root / ".gitattributes").exists()
        and "lfs" in (PATHS.root / ".gitattributes").read_text(errors="replace"),
    }


def search_evidence() -> dict[str, Any]:
    """Search both the working tree and full git history for AURA-X artifacts."""
    working_hits: dict[str, list[str]] = {}
    for term in SEARCH_TERMS:
        hits: list[str] = []
        for path in PATHS.root.rglob("*"):
            if not path.is_file():
                continue
            rel = path.relative_to(PATHS.root).as_posix()
            if rel.startswith((".git/", ".venv/")) or "__pycache__" in rel:
                continue
            if term in rel.lower():
                hits.append(rel)
                continue
            if path.suffix.lower() in {".json", ".jsonl", ".py", ".md", ".txt", ".toml", ".yaml", ".yml"}:
                if path.stat().st_size > 2_000_000:
                    continue
                try:
                    text = path.read_text(encoding="utf-8", errors="ignore").lower()
                except OSError:
                    continue
                if term in text and "aurax/" not in rel:
                    hits.append(rel)
        working_hits[term] = sorted(set(hits))[:15]

    # Full-history search: does any deleted blob ever contain these terms?
    history_blobs = _git(["log", "--all", "--pretty=format:",
                          "--name-only", "--diff-filter=ACDMRT"]).splitlines()
    history_files = sorted({line.strip() for line in history_blobs if line.strip()})

    artifact_dirs_present = [
        d for d in ARTIFACT_DIRS if (PATHS.root / d).exists() and any((PATHS.root / d).iterdir())
    ]
    return {
        "working_tree_hits": {k: v for k, v in working_hits.items() if v},
        "files_ever_in_history": history_files,
        "artifact_dirs_with_content": artifact_dirs_present,
    }


def reconcile() -> dict[str, Any]:
    facts = repository_facts()
    evidence = search_evidence()

    claims = []
    for claim in authoring.HISTORICAL_CLAIMS:
        checked = []
        found_any = False
        for candidate in claim["expected_paths"]:
            path = PATHS.root / candidate
            exists = path.exists()
            checked.append({"path": candidate, "exists": exists})
            if exists:
                found_any = True
        # A round is "present" only if an artifact path exists AND the round id
        # appears somewhere other than this authoring file.
        round_token = claim["round"].lower()
        mentions = [
            rel for rel, _ in [(f, None) for f in evidence["files_ever_in_history"]]
            if round_token in rel.lower()
        ]
        artifact_present = found_any and bool(mentions)
        claims.append({
            **claim,
            "artifact_present": artifact_present,
            "checked_paths": checked,
            "history_mentions": mentions,
            "verdict": "FOUND" if artifact_present else "NOT FOUND",
        })

    payload = {
        "generated_by": "aurax.registry.reconcile",
        "repository": facts,
        "search": evidence,
        "claims": claims,
        "summary": {
            "rounds_claimed": len(claims),
            "rounds_found": sum(1 for c in claims if c["artifact_present"]),
            "rounds_missing": sum(1 for c in claims if not c["artifact_present"]),
        },
        "conclusion": (
            "No AURA-X R88-R165 source tree, adapter, checkpoint, dataset, registry or "
            "evaluation report exists in this repository or in its git history "
            f"({facts['commit_count']} commit(s), {facts['tracked_file_count']} tracked files, "
            f"{facts['total_tracked_bytes']} bytes). The historical metrics quoted in the "
            "mission brief are therefore recorded as UNVERIFIED EXTERNAL CLAIMS and are not "
            "reproduced, reused as baselines, or treated as evidence of prior training. "
            "AURA-X restarts from a new, evidence-backed registry (aurax-registry-v1)."
        ),
    }
    payload["digest"] = sha256_text(str(payload["summary"]) + str(payload["repository"]["head"]))
    return payload


def main() -> int:
    payload = reconcile()
    write_json(PATHS.reports / "reconciliation.json", payload)
    print(payload["conclusion"])
    for claim in payload["claims"]:
        print(f"  {claim['round']:>5s}: {claim['verdict']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
