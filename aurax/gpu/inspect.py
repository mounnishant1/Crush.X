"""Checkpoint integrity inspection CLI.

Answers one question offline, without loading any model: *which checkpoints on
this disk are intact and resumable?*  Used by the overnight runner and by the
recovery/rollback procedures.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from aurax.config import PATHS
from aurax.gpu.runner import inspect_checkpoints
from aurax.utils import write_json


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Inspect AURA-X training checkpoints")
    ap.add_argument("--out", default=None, help="run root containing stage_* dirs")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)

    root = Path(a.out) if a.out else PATHS.artifacts / "gpu" / "runs"
    if not root.exists():
        print(f"no such run root: {root}")
        return 2
    roots = [root] if any(root.glob("stage_*")) else sorted(
        p for p in root.iterdir() if p.is_dir() and any(p.glob("stage_*")))
    report = {str(r.relative_to(PATHS.root)) if r.is_relative_to(PATHS.root) else str(r):
              inspect_checkpoints(r) for r in roots}
    write_json(PATHS.artifact_dir("gpu") / "checkpoint_integrity.json", report)
    if a.json:
        print(json.dumps(report, indent=2))
        return 0
    for run, stages in report.items():
        print(f"\n{run}")
        if not stages:
            print("  (no stage directories)")
        for name, info in stages.items():
            ck = info.get("valid_checkpoints") or []
            flag = "resumable" if info.get("resumable") else "not-resumable"
            sha = (info.get("adapter_sha256") or "")[:16]
            print(f"  {name:22s} {flag:14s} checkpoints={ck} adapter={sha or '-'}")
    print(f"\nwritten: artifacts/gpu/checkpoint_integrity.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
