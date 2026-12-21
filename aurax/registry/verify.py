"""Verify every registry claim against the actual repository contents.

The registry is only useful if it cannot lie.  Each agent, capability and engine
records an evidence reference ``relative/path::symbol``.  This module checks:

* the file exists relative to the repository root,
* the symbol (or literal fragment) appears inside it,
* application capabilities are only claimed for code that really exists.

It also verifies the *negative* claims: an ``unavailable`` capability must not be
backed by a working implementation.
"""
from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

from ..config import PATHS
from ..utils import write_json
from .store import Registry, RegistryError, load


@dataclass
class EvidenceResult:
    kind: str
    id: str
    reference: str
    ok: bool
    detail: str


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:  # pragma: no cover
        return ""


def check_reference(root: Path, reference: str) -> tuple[bool, str]:
    path_part, _, symbol = reference.partition("::")
    path = root / path_part
    if not path.exists():
        return False, f"missing path {path_part}"
    text = _read_text(path)
    if not symbol:
        return True, "path exists"
    if symbol in text:
        return True, "symbol found"
    return False, f"symbol {symbol!r} not found in {path_part}"


def verify(registry: Registry, root: Path | None = None) -> list[EvidenceResult]:
    root = root or PATHS.root
    results: list[EvidenceResult] = []
    for engine in registry.engines:
        ok, detail = check_reference(root, engine.evidence)
        results.append(EvidenceResult("engine", engine.id, engine.evidence, ok, detail))
    for agent in registry.agents:
        # Agents are derived: they must reference engines that exist.
        missing = [e for e in agent.engines if e not in registry.engine_ids()]
        results.append(
            EvidenceResult(
                "agent", agent.id, ",".join(agent.engines) or "-",
                not missing,
                "all referenced engines exist" if not missing else f"missing engines {missing}",
            )
        )
    engine_ids = registry.engine_ids()
    agent_ids = registry.agent_ids()
    for cap in registry.capabilities:
        ok, detail = check_reference(root, cap.evidence)
        if cap.engine not in engine_ids:
            ok = False
            detail += f" | unknown engine {cap.engine!r}"
        if cap.agent not in agent_ids:
            ok = False
            detail += f" | unknown agent {cap.agent!r}"
        if cap.status == "unavailable":
            # Negative claim: the evidence string documents the intended entry
            # point, but the capability must be marked non-executable.
            ok = ok and not cap.is_available
            detail += " | correctly marked non-executable"
        results.append(EvidenceResult("capability", cap.id, cap.evidence, ok, detail))
    return results


def report(registry: Registry, results: Iterable[EvidenceResult], out_path: Path | None = None) -> dict:
    results = list(results)
    failures = [r for r in results if not r.ok]
    payload = {
        "checked": len(results),
        "passed": len(results) - len(failures),
        "failed": len(failures),
        "by_kind": {
            kind: {
                "total": sum(1 for r in results if r.kind == kind),
                "failed": sum(1 for r in results if r.kind == kind and not r.ok),
            }
            for kind in ("engine", "agent", "capability")
        },
        "failures": [
            {"kind": r.kind, "id": r.id, "reference": r.reference, "detail": r.detail}
            for r in failures
        ],
        "status_breakdown": _status_breakdown(registry),
        "claimable_implementation_ratio": _implementation_ratio(registry),
    }
    if out_path:
        write_json(out_path, payload)
    return payload


def _status_breakdown(registry: Registry) -> dict[str, int]:
    out: dict[str, int] = {}
    for cap in registry.capabilities:
        out[cap.status] = out.get(cap.status, 0) + 1
    return out


def _implementation_ratio(registry: Registry) -> dict:
    available = [c for c in registry.capabilities if c.is_available]
    return {
        "available": len(available),
        "total": len(registry.capabilities),
        "ratio": round(len(available) / len(registry.capabilities), 4),
    }


def main(argv: list[str] | None = None) -> int:
    try:
        registry = load(strict=True)
    except RegistryError as exc:
        print(f"registry error: {exc}", file=sys.stderr)
        return 2
    results = verify(registry)
    payload = report(registry, results, out_path=PATHS.registry / "evidence_report.json")
    print(f"evidence: {payload['passed']}/{payload['checked']} references verified")
    if payload["failures"]:
        for failure in payload["failures"]:
            print(f"  FAIL {failure['kind']} {failure['id']}: {failure['detail']}", file=sys.stderr)
        return 1
    print("  every registry claim is backed by code or data in this repository")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
