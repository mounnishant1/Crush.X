"""Registry loading, validation and integrity checks."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

from ..config import PATHS, SCHEMA_VERSION
from ..utils import read_json, sha256_file, write_json

ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_.\-]*$")


class RegistryError(RuntimeError):
    """Raised when the registry is internally inconsistent."""


#: Engines whose capabilities are *internal pipeline layers*.  They are never
#: predicted by the router from user text: they are invoked structurally by the
#: orchestrator, in order.  Training a classifier to guess "the user wants to
#: classify their own intent" would be meaningless, so these 28 capabilities are
#: excluded from the routable label space by construction.
INTERNAL_ENGINES = frozenset({
    "engine.intent",
    "engine.agent_router",
    "engine.capability_router",
    "engine.planner",
    "engine.permission",
    "engine.verification",
    "engine.execution",
})


@dataclass(frozen=True)
class Capability:
    id: str
    engine: str
    agent: str
    kind: str
    risk: str
    reversible: bool
    requires_consent: bool
    status: str
    evidence: str
    summary: str

    @property
    def evidence_path(self) -> str:
        return self.evidence.split("::", 1)[0]

    @property
    def evidence_symbol(self) -> str | None:
        parts = self.evidence.split("::", 1)
        return parts[1] if len(parts) > 1 else None

    @property
    def routable(self) -> bool:
        """True if a user request can be routed to this capability."""
        return self.engine not in INTERNAL_ENGINES

    @property
    def is_available(self) -> bool:
        """True only when real code exists that can service this capability."""
        return self.status in ("implemented", "frontend_only", "native_only")


@dataclass(frozen=True)
class Agent:
    id: str
    name: str
    domain: str
    engines: tuple[str, ...]
    summary: str
    origin: str


@dataclass(frozen=True)
class Engine:
    id: str
    name: str
    layer: str
    summary: str
    evidence: str
    status: str


@dataclass
class Registry:
    agents: list[Agent]
    capabilities: list[Capability]
    engines: list[Engine]
    meta: dict[str, Any] = field(default_factory=dict)
    _agent_by_id: dict[str, Agent] = field(default_factory=dict, repr=False)
    _cap_by_id: dict[str, Capability] = field(default_factory=dict, repr=False)
    _engine_by_id: dict[str, Engine] = field(default_factory=dict, repr=False)

    # -- construction ----------------------------------------------------
    def __post_init__(self) -> None:
        self.reindex()

    def reindex(self) -> None:
        self._agent_by_id = {a.id: a for a in self.agents}
        self._cap_by_id = {c.id: c for c in self.capabilities}
        self._engine_by_id = {e.id: e for e in self.engines}

    # -- lookups ---------------------------------------------------------
    def agent(self, agent_id: str) -> Agent:
        try:
            return self._agent_by_id[agent_id]
        except KeyError:
            raise RegistryError(f"unknown agent id: {agent_id!r}") from None

    def capability(self, cap_id: str) -> Capability:
        try:
            return self._cap_by_id[cap_id]
        except KeyError:
            raise RegistryError(f"unknown capability id: {cap_id!r}") from None

    def engine(self, engine_id: str) -> Engine:
        try:
            return self._engine_by_id[engine_id]
        except KeyError:
            raise RegistryError(f"unknown engine id: {engine_id!r}") from None

    def has_capability(self, cap_id: str) -> bool:
        return cap_id in self._cap_by_id

    #: alias kept for readability at call sites
    has_entity_capability = has_capability

    def has_agent(self, agent_id: str) -> bool:
        return agent_id in self._agent_by_id

    def agent_ids(self) -> list[str]:
        return [a.id for a in self.agents]

    def capability_ids(self) -> list[str]:
        return [c.id for c in self.capabilities]

    def engine_ids(self) -> list[str]:
        return [e.id for e in self.engines]

    def capabilities_of_agent(self, agent_id: str) -> list[Capability]:
        return [c for c in self.capabilities if c.agent == agent_id]

    def capabilities_of_engine(self, engine_id: str) -> list[Capability]:
        return [c for c in self.capabilities if c.engine == engine_id]

    def routable_capabilities(self) -> list[Capability]:
        return [c for c in self.capabilities if c.routable]

    def routable_agents(self) -> list[Agent]:
        ids = {c.agent for c in self.capabilities if c.routable}
        return [a for a in self.agents if a.id in ids]

    def domains(self) -> list[str]:
        return sorted({a.domain for a in self.agents})

    def executable_capabilities(self) -> list[Capability]:
        return [c for c in self.capabilities if c.kind == "execute"]

    # -- serialisation ---------------------------------------------------
    def to_json(self) -> dict[str, Any]:
        return {
            "agents": [a.__dict__ for a in self.agents],
            "capabilities": [c.__dict__ for c in self.capabilities],
            "engines": [e.__dict__ for e in self.engines],
            "meta": self.meta,
        }


# ---------------------------------------------------------------------------
# validation
# ---------------------------------------------------------------------------
def validate(
    agents: Iterable[dict], capabilities: Iterable[dict], engines: Iterable[dict],
    expected_counts: dict[str, int] | None = None,
) -> list[str]:
    """Return a list of human-readable problems (empty means valid)."""
    problems: list[str] = []
    agents, capabilities, engines = list(agents), list(capabilities), list(engines)

    for label, rows in (("agent", agents), ("capability", capabilities), ("engine", engines)):
        seen: set[str] = set()
        for row in rows:
            rid = row.get("id", "")
            if not ID_PATTERN.match(rid):
                problems.append(f"{label} id malformed: {rid!r}")
            if rid in seen:
                problems.append(f"duplicate {label} id: {rid}")
            seen.add(rid)

    agent_ids = {a["id"] for a in agents}
    engine_ids = {e["id"] for e in engines}

    for cap in capabilities:
        cid = cap.get("id", "?")
        if cap.get("agent") not in agent_ids:
            problems.append(f"capability {cid}: unknown agent {cap.get('agent')!r}")
        if cap.get("engine") not in engine_ids:
            problems.append(f"capability {cid}: unknown engine {cap.get('engine')!r}")
        if cap.get("risk") not in ("read", "write", "destructive"):
            problems.append(f"capability {cid}: bad risk {cap.get('risk')!r}")
        if cap.get("kind") not in ("understand", "recommend", "plan", "authorize", "execute"):
            problems.append(f"capability {cid}: bad kind {cap.get('kind')!r}")
        if cap.get("status") not in ("implemented", "frontend_only", "native_only", "stub", "unavailable"):
            problems.append(f"capability {cid}: bad status {cap.get('status')!r}")
        ev = cap.get("evidence", "")
        if "::" not in ev:
            problems.append(f"capability {cid}: evidence must be 'path::symbol', got {ev!r}")
        if not isinstance(cap.get("reversible"), bool):
            problems.append(f"capability {cid}: reversible must be bool")

    owned = {c["agent"] for c in capabilities}
    for agent in agents:
        if agent["id"] not in owned:
            problems.append(f"agent {agent['id']}: owns no capability")
        for eng in agent.get("engines", []):
            if eng not in engine_ids:
                problems.append(f"agent {agent['id']}: references unknown engine {eng!r}")

    engine_used = {c["engine"] for c in capabilities}
    for engine in engines:
        if engine["id"] not in engine_used:
            problems.append(f"engine {engine['id']}: hosts no capability")
        if "::" not in engine.get("evidence", ""):
            problems.append(f"engine {engine['id']}: evidence must be 'path::symbol'")

    if expected_counts:
        actual = {"agents": len(agents), "capabilities": len(capabilities), "engines": len(engines)}
        for key, want in expected_counts.items():
            if actual[key] != want:
                problems.append(f"expected {want} {key}, registry has {actual[key]}")
    return problems


# ---------------------------------------------------------------------------
# persistence
# ---------------------------------------------------------------------------
def save(registry: Registry, out_dir: Path | None = None) -> dict[str, Any]:
    out_dir = out_dir or PATHS.registry
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name, rows in (
        ("agents", [a.__dict__ for a in registry.agents]),
        ("capabilities", [c.__dict__ for c in registry.capabilities]),
        ("engines", [e.__dict__ for e in registry.engines]),
    ):
        path = out_dir / f"{name}.json"
        write_json(path, {"schema_version": SCHEMA_VERSION, "rows": rows})
        paths[name] = path
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "registry_version": registry.meta.get("registry_version"),
        "files": {
            name: {"sha256": sha256_file(path), "bytes": path.stat().st_size}
            for name, path in paths.items()
        },
        "counts": {
            "agents": len(registry.agents),
            "capabilities": len(registry.capabilities),
            "engines": len(registry.engines),
        },
    }
    write_json(out_dir / "MANIFEST.json", manifest)
    return manifest


def load(registry_dir: Path | None = None, strict: bool = True) -> Registry:
    registry_dir = registry_dir or PATHS.registry
    def _rows(name: str) -> list[dict]:
        payload = read_json(registry_dir / f"{name}.json", default=None)
        if payload is None:
            raise RegistryError(
                f"{registry_dir / f'{name}.json'} missing - run 'python -m aurax.registry.build'"
            )
        return payload["rows"]

    agents_raw = _rows("agents")
    caps_raw = _rows("capabilities")
    engines_raw = _rows("engines")

    if strict:
        problems = validate(agents_raw, caps_raw, engines_raw)
        if problems:
            raise RegistryError("registry validation failed:\n  - " + "\n  - ".join(problems))

    manifest = read_json(registry_dir / "MANIFEST.json", default={})
    return Registry(
        agents=[
            Agent(
                id=a["id"], name=a["name"], domain=a["domain"],
                engines=tuple(a["engines"]), summary=a["summary"], origin=a["origin"],
            )
            for a in agents_raw
        ],
        capabilities=[Capability(**c) for c in caps_raw],
        engines=[Engine(**e) for e in engines_raw],
        meta={"registry_version": manifest.get("registry_version", "unknown"), "manifest": manifest},
    )
