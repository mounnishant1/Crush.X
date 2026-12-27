"""Product-facing agents.

The registry in :mod:`aurax.registry` describes *specialists* — one agent per
capability family (intent analyst, planner, memory curator…). Phase 2 of the
AURA-X ULTRA programme asks for a different layer: twelve product agents that a
user or the orchestrator can address by name (Editor-X, Camera-X…), each with its
own capability grants, tool permissions, execution boundaries and a pointer to the
evaluation suite that actually covers it.

Nothing here invents capability ids: every grant is validated against the live
registry, and every evaluation reference must be a test file that exists in the
repository. ``validate`` reports problems instead of silently passing, so a stale
grant fails the test suite rather than pretending to be wired up.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from ..config import PATHS

RISK_ORDER: Mapping[str, int] = {"read": 0, "write": 1, "destructive": 2}


class AgentConfigError(RuntimeError):
    """Raised when a product agent spec cannot be trusted."""


@dataclass(frozen=True)
class Boundaries:
    """What an agent may do, enforced before a tool runs."""

    max_steps: int
    max_risk: str
    require_approval_at: str = "destructive"
    max_tool_calls: int = 8
    allows_parallel: bool = True
    memory_scopes: tuple[str, ...] = ("memory",)

    def as_dict(self) -> dict[str, Any]:
        return {
            "max_steps": self.max_steps,
            "max_risk": self.max_risk,
            "require_approval_at": self.require_approval_at,
            "max_tool_calls": self.max_tool_calls,
            "allows_parallel": self.allows_parallel,
            "memory_scopes": list(self.memory_scopes),
        }


@dataclass(frozen=True)
class ProductAgent:
    id: str
    name: str
    capabilities: tuple[str, ...]
    boundaries: Boundaries
    evaluation: tuple[str, ...]
    summary: str
    denied_tools: tuple[str, ...] = ()
    requires_consent: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "summary": self.summary,
            "capabilities": list(self.capabilities),
            "denied_tools": list(self.denied_tools),
            "requires_consent": list(self.requires_consent),
            "boundaries": self.boundaries.as_dict(),
            "evaluation": list(self.evaluation),
        }


def _a(agent_id: str, name: str, summary: str, capabilities: Sequence[str], *,
       max_steps: int, max_risk: str, require_approval_at: str = "destructive",
       evaluation: Sequence[str], denied: Sequence[str] = (),
       requires_consent: Sequence[str] = (), allows_parallel: bool = True,
       max_tool_calls: int = 8, memory_scopes: Sequence[str] = ("memory",)) -> ProductAgent:
    return ProductAgent(
        id=agent_id,
        name=name,
        summary=summary,
        capabilities=tuple(capabilities),
        denied_tools=tuple(denied),
        requires_consent=tuple(requires_consent),
        boundaries=Boundaries(
            max_steps=max_steps,
            max_risk=max_risk,
            require_approval_at=require_approval_at,
            max_tool_calls=max_tool_calls,
            allows_parallel=allows_parallel,
            memory_scopes=tuple(memory_scopes),
        ),
        evaluation=tuple(evaluation),
    )


PRODUCT_AGENTS: tuple[ProductAgent, ...] = (
    _a(
        "editor-x", "Editor-X",
        "Photo and video editing: clips, compositor graphs, transitions, export budget.",
        ["video.edit_clip", "media.select_file", "media.request_upload_url", "media.upload_object",
         "graphics.compositor_authoring", "motion.transition_design", "performance.frame_budget"],
        max_steps=6, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_serving.py", "tests/test_product_agents.py"),
    ),
    _a(
        "camera-x", "Camera-X",
        "Camera surface: lens lifecycle, face tracking, capture and discard.",
        ["lens.open", "lens.close", "lens.switch", "tracking.start_face", "tracking.stop_face",
         "capture.save_photo", "capture.discard", "android.native_bridge"],
        max_steps=5, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_serving.py", "tests/test_registry_router.py"),
    ),
    _a(
        "lens-x", "Lens-X",
        "Lens discovery, switching and device-local preferences.",
        ["lens.open", "lens.close", "lens.switch", "lens.favorite", "lens.rank",
         "lens.record_usage", "lens.reset_prefs", "tracking.start_face", "tracking.stop_face"],
        max_steps=5, max_risk="write", require_approval_at="destructive",
        evaluation=("tests/test_registry_router.py", "tests/test_product_agents.py"),
    ),
    _a(
        "avatar-x", "Avatar-X",
        "Avatar rendering and speech, sharing the compositor frame budget.",
        ["avatar.speak", "graphics.compositor_authoring", "performance.frame_budget"],
        max_steps=4, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_specialists.py", "tests/test_product_agents.py"),
    ),
    _a(
        "reels-x", "Reels-X",
        "Short video: watch, create, react, publish through the editor pipeline.",
        ["reel.watch", "reel.create", "reel.react", "video.edit_clip", "media.upload_object"],
        max_steps=6, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_registry_router.py", "tests/test_product_agents.py"),
    ),
    _a(
        "story-x", "Story-X",
        "Stories and highlights: compose, publish, attach to highlights.",
        ["story.highlight_integration", "post.compose_caption", "post.publish", "media.upload_object"],
        max_steps=5, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_registry_router.py", "tests/test_pipeline_safety.py"),
    ),
    _a(
        "chat-x", "Chat-X",
        "Messaging: read, send, draft replies, summarise threads, translate.",
        ["msg.read", "msg.send", "msg.draft_reply", "msg.summarize_thread", "lang.translate"],
        max_steps=5, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_pipeline_safety.py", "tests/test_permissions.py"),
        requires_consent=("messaging",),
    ),
    _a(
        "creator-x", "Creator-X",
        "Ideation, captions, stories and recommendations for creators.",
        ["creative.ideate", "creative.story", "post.compose_caption", "rec.recommend", "research.gather"],
        max_steps=6, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_specialists.py", "tests/test_product_agents.py"),
    ),
    _a(
        "search-x", "Search-X",
        "Discovery and research: search, gather, summarise, recommend.",
        ["discover.search", "research.gather", "research.summarize", "rec.recommend", "route.domain"],
        max_steps=4, max_risk="read", require_approval_at="write",
        evaluation=("tests/test_registry_router.py", "tests/test_knowledge_index.py"),
    ),
    _a(
        "safety-x", "Safety-X",
        "Injection defence, permission checks, consent and audit. Never executes content.",
        ["intent.detect_injection", "perm.check", "perm.classify_risk", "perm.require_consent",
         "perm.audit_log", "verify.authz_scope"],
        max_steps=4, max_risk="write", require_approval_at="destructive",
        evaluation=("tests/test_permissions.py", "tests/test_pipeline_safety.py"),
        denied=("exec.write", "exec.read", "post.publish", "msg.send"),
        allows_parallel=False, max_tool_calls=4,
    ),
    _a(
        "support-x", "Support-X",
        "Help and troubleshooting: read-only answers grounded in the knowledge index.",
        ["profile.read", "ui.toggle_theme", "research.gather", "research.summarize", "lang.translate"],
        max_steps=3, max_risk="read", require_approval_at="write",
        evaluation=("tests/test_knowledge_index.py", "tests/test_product_agents.py"),
    ),
    _a(
        "developer-x", "Developer-X",
        "Internal engineering assistance: explain code, plan, verify; never destructive tools.",
        ["code.explain", "plan.create", "plan.decompose", "plan.parallelize", "plan.revise",
         "verify.answer", "verify.format", "verify.tool_choice", "verify.authz_scope"],
        max_steps=8, max_risk="write", require_approval_at="write",
        evaluation=("tests/test_permissions.py", "tests/test_specialists.py"),
        denied=("exec.write", "exec.read"),
        memory_scopes=("memory", "engineering"),
    ),
)

AGENT_IDS: tuple[str, ...] = tuple(agent.id for agent in PRODUCT_AGENTS)


class ProductAgentRegistry:
    """Lookup and authorisation over the twelve product agents."""

    def __init__(self, agents: Iterable[ProductAgent] = PRODUCT_AGENTS) -> None:
        self._agents: dict[str, ProductAgent] = {}
        for agent in agents:
            if agent.id in self._agents:
                raise AgentConfigError(f"duplicate product agent id: {agent.id}")
            self._agents[agent.id] = agent
        self._capability_owner: dict[str, list[str]] = {}
        for agent in self._agents.values():
            for cap in agent.capabilities:
                self._capability_owner.setdefault(cap, []).append(agent.id)

    # -- lookup ---------------------------------------------------------
    def ids(self) -> list[str]:
        return list(self._agents)

    def get(self, agent_id: str) -> ProductAgent:
        try:
            return self._agents[agent_id]
        except KeyError:
            raise AgentConfigError(f"unknown product agent: {agent_id}") from None

    def has(self, agent_id: str) -> bool:
        return agent_id in self._agents

    def agents_for_capability(self, capability_id: str) -> list[str]:
        return sorted(self._capability_owner.get(capability_id, []))

    def all_tools(self) -> dict[str, list[str]]:
        return {agent.id: list(agent.capabilities) for agent in self._agents.values()}

    # -- authorisation --------------------------------------------------
    def authorize(self, agent_id: str, capability_id: str,
                  *, requested_risk: str | None = None) -> dict[str, Any]:
        """Decide whether an agent may use a capability.

        Returns a decision dict rather than raising, because the caller (the
        executor) needs a reason to put in the trace and the audit log.
        """
        agent = self.get(agent_id)
        if capability_id in agent.denied_tools:
            return _deny(agent_id, capability_id, "denied_tool")
        if capability_id not in agent.capabilities:
            return _deny(agent_id, capability_id, "not_granted")
        risk = requested_risk
        if risk is None:
            risk = "read"
        if RISK_ORDER.get(risk, 99) > RISK_ORDER.get(agent.boundaries.max_risk, -1):
            return _deny(agent_id, capability_id, f"risk_above_ceiling:{risk}>{agent.boundaries.max_risk}")
        if RISK_ORDER.get(risk, 99) >= RISK_ORDER.get(agent.boundaries.require_approval_at, 99):
            return {
                "allowed": False,
                "agent": agent_id,
                "capability": capability_id,
                "reason": f"requires_approval:{risk}",
                "requires_approval": True,
            }
        return {"allowed": True, "agent": agent_id, "capability": capability_id,
                "reason": "granted", "requires_approval": False}

    def check_plan(self, agent_id: str, steps: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
        """Validate a plan against the agent's boundaries before execution."""
        agent = self.get(agent_id)
        problems: list[str] = []
        if len(steps) > agent.boundaries.max_steps:
            problems.append(f"too_many_steps:{len(steps)}>{agent.boundaries.max_steps}")
        if len(steps) > agent.boundaries.max_tool_calls:
            problems.append(f"too_many_tool_calls:{len(steps)}>{agent.boundaries.max_tool_calls}")
        approvals: list[str] = []
        for index, step in enumerate(steps):
            cap = str(step.get("capability") or step.get("capability_id") or "")
            if not cap:
                problems.append(f"step_{index}:missing_capability")
                continue
            decision = self.authorize(agent_id, cap, requested_risk=str(step.get("risk") or "read"))
            if decision["allowed"]:
                continue
            if decision.get("requires_approval"):
                approvals.append(cap)
            else:
                problems.append(f"step_{index}:{decision['reason']}")
        return {
            "ok": not problems,
            "agent": agent_id,
            "problems": problems,
            "needs_approval": approvals,
            "max_steps": agent.boundaries.max_steps,
        }

    # -- validation -----------------------------------------------------
    def validate(self, registry: Any, root: Path | None = None) -> list[str]:
        """Problems that must fail CI: stale grants, missing eval files, bad bounds."""
        base = Path(root) if root is not None else Path(PATHS.root) if hasattr(PATHS, "root") else Path.cwd()
        problems: list[str] = []
        if len(self._agents) != 12:
            problems.append(f"expected 12 product agents, found {len(self._agents)}")
        for agent in self._agents.values():
            if not agent.capabilities:
                problems.append(f"{agent.id}: no capabilities")
            for cap in agent.capabilities:
                if not registry.has_capability(cap):
                    problems.append(f"{agent.id}: unknown capability {cap}")
                elif cap in agent.denied_tools:
                    problems.append(f"{agent.id}: capability {cap} is both granted and denied")
            for denied in agent.denied_tools:
                if not registry.has_capability(denied):
                    problems.append(f"{agent.id}: denied tool {denied} does not exist in the registry")
            if agent.boundaries.max_risk not in RISK_ORDER:
                problems.append(f"{agent.id}: unknown max_risk {agent.boundaries.max_risk}")
            if agent.boundaries.require_approval_at not in RISK_ORDER:
                problems.append(f"{agent.id}: unknown require_approval_at {agent.boundaries.require_approval_at}")
            if agent.boundaries.max_steps < 1:
                problems.append(f"{agent.id}: max_steps must be positive")
            if not agent.evaluation:
                problems.append(f"{agent.id}: no evaluation suite")
            for path in agent.evaluation:
                if not (base / path).exists():
                    problems.append(f"{agent.id}: evaluation file missing: {path}")
        return problems

    def describe(self) -> dict[str, Any]:
        return {
            "agents": [agent.as_dict() for agent in self._agents.values()],
            "count": len(self._agents),
            "risk_ceiling": {
                agent.id: agent.boundaries.max_risk for agent in self._agents.values()
            },
            "shared_capabilities": {
                cap: owners for cap, owners in sorted(self._capability_owner.items()) if len(owners) > 1
            },
        }


def _deny(agent_id: str, capability_id: str, reason: str) -> dict[str, Any]:
    return {"allowed": False, "agent": agent_id, "capability": capability_id,
            "reason": reason, "requires_approval": False}


def build_product_registry() -> ProductAgentRegistry:
    return ProductAgentRegistry(PRODUCT_AGENTS)


__all__ = [
    "AgentConfigError",
    "Boundaries",
    "ProductAgent",
    "ProductAgentRegistry",
    "PRODUCT_AGENTS",
    "AGENT_IDS",
    "RISK_ORDER",
    "build_product_registry",
]
