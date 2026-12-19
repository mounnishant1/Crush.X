"""Build the on-disk registry from the authoring source, then validate it.

Usage::

    python -m aurax.registry.build          # write registry/*.json + MANIFEST.json
    python -m aurax.registry.build --check  # validate only, write nothing
"""
from __future__ import annotations

import sys

from ..config import PATHS
from ..utils import write_json
from . import authoring
from .store import Agent, Capability, Engine, Registry, save, validate


def build_registry() -> Registry:
    agents = [
        Agent(
            id=a["id"], name=a["name"], domain=a["domain"],
            engines=tuple(a["engines"]), summary=a["summary"], origin=a["origin"],
        )
        for a in authoring.AGENTS
    ]
    capabilities = [Capability(**c) for c in authoring.CAPABILITIES]
    engines = [Engine(**e) for e in authoring.ENGINES]
    registry = Registry(
        agents=agents, capabilities=capabilities, engines=engines,
        meta={
            "registry_version": authoring.REGISTRY_VERSION,
            "authored_on": authoring.REGISTRY_DATE,
            "origin": (
                "Bootstrapped from the verified Crush.X application surface "
                "(index.html + UnityProjects/CrushXLensEngine) and the AURA-X "
                "pipeline in this repository. No R88-R165 registry artifacts were "
                "found; see reports/RECONCILIATION.md."
            ),
        },
    )
    return registry


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    registry = build_registry()
    problems = validate(
        [a.__dict__ for a in registry.agents],
        [c.__dict__ for c in registry.capabilities],
        [e.__dict__ for e in registry.engines],
        expected_counts=authoring.EXPECTED_COUNTS,
    )
    if problems:
        print("REGISTRY VALIDATION FAILED", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 2

    print(
        f"registry OK: {len(registry.agents)} agents, "
        f"{len(registry.capabilities)} capabilities, {len(registry.engines)} engines"
    )
    if "--check" in argv:
        return 0

    manifest = save(registry)
    write_json(PATHS.registry / "historical_claims.json", {
        "generated_by": "aurax.registry.build",
        "note": (
            "Claims taken verbatim from the mission brief. 'artifact_present' is set by "
            "aurax.registry.reconcile after searching this repository; values here are "
            "defaults and MUST be refreshed by running the reconciler."
        ),
        "claims": authoring.HISTORICAL_CLAIMS,
    })
    for name, info in manifest["files"].items():
        print(f"  {name:14s} sha256={info['sha256'][:16]}... {info['bytes']:>7d} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
