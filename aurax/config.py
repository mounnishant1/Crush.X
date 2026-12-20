"""Path and version configuration for AURA-X.

Everything is resolved relative to the repository root so that the same code
runs identically in this sandbox and on the Windows laptop.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(os.environ.get("AURAX_REPO_ROOT", Path(__file__).resolve().parent.parent))


@dataclass(frozen=True)
class Paths:
    root: Path = REPO_ROOT
    registry: Path = REPO_ROOT / "registry"
    datasets: Path = REPO_ROOT / "datasets"
    artifacts: Path = REPO_ROOT / "artifacts"
    reports: Path = REPO_ROOT / "reports"
    docs: Path = REPO_ROOT / "docs"

    # ---- registry files -------------------------------------------------
    @property
    def agents(self) -> Path:
        return self.registry / "agents.json"

    @property
    def capabilities(self) -> Path:
        return self.registry / "capabilities.json"

    @property
    def engines(self) -> Path:
        return self.registry / "engines.json"

    @property
    def review_ledger(self) -> Path:
        return self.registry / "review_ledger.jsonl"

    @property
    def model_registry(self) -> Path:
        return self.registry / "model_registry.json"

    # ---- artifacts ------------------------------------------------------
    def artifact_dir(self, name: str) -> Path:
        p = self.artifacts / name
        p.mkdir(parents=True, exist_ok=True)
        return p


PATHS = Paths()

#: Bumped whenever the on-disk dataset/registry schema changes.
SCHEMA_VERSION = "1.0.0"

#: The AURA-X release this working tree produces.
RELEASE = "R166"

#: Historical rounds named in the mission brief.  They are recorded verbatim in
#: registry/historical_claims.json with ``artifact_present`` flags; the
#: reconciliation step never invents artifacts for them.
HISTORICAL_ROUNDS = ("R88", "R155", "R163", "R164", "R165")

#: Label spaces the router is trained on.
LABEL_SPACES = ("agent", "capability", "domain", "intent")

#: Non-negotiable production flags.  Code may only ever *lower* these; a human
#: reviewer must raise them in registry/model_registry.json after sign-off.
DEFAULT_GATES = {
    "production_qualified": False,
    "execution_authorized": False,
    "auto_promote": False,
}
