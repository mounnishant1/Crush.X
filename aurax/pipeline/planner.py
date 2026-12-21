"""Task planning: turn a routable request into a typed, ordered plan.

Plans are data.  A plan does not execute anything; it is input to verification
and then to the permission layer.  Steps are typed by the registry's ``kind`` so
that "understanding an action" can never be confused with "doing it".
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field, asdict
from typing import Any, Iterable, Sequence

from ..registry.store import Registry

LATENCY_BY_ENGINE = {
    "engine.intent": 4,
    "engine.memory": 6,
    "engine.agent_router": 8,
    "engine.capability_router": 8,
    "engine.planner": 3,
    "engine.verification": 5,
    "engine.permission": 2,
    "engine.execution": 15,
}
DEFAULT_LATENCY = 40
RISK_WEIGHT = {"read": 1, "write": 4, "destructive": 10}


@dataclass
class Step:
    id: str
    capability_id: str
    agent_id: str
    kind: str
    risk: str
    depends_on: list[str] = field(default_factory=list)
    params: dict[str, Any] = field(default_factory=dict)
    optional: bool = False

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Plan:
    id: str
    goal: str
    steps: list[Step]
    notes: list[str] = field(default_factory=list)

    @property
    def executing_steps(self) -> list[Step]:
        return [s for s in self.steps if s.kind == "execute"]

    @property
    def max_risk(self) -> str:
        order = {"read": 0, "write": 1, "destructive": 2}
        return max((s.risk for s in self.steps), key=lambda r: order.get(r, 0), default="read")

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "goal": self.goal,
            "steps": [s.as_dict() for s in self.steps],
            "notes": self.notes,
            "max_risk": self.max_risk,
        }


class Planner:
    """Builds plans from routed decisions. Never executes them."""

    def __init__(self, registry: Registry) -> None:
        self.registry = registry

    # -- create ----------------------------------------------------------
    def create(
        self,
        goal: str,
        agent_ids: Sequence[str],
        capability_ids: Sequence[str],
        *,
        params: dict[str, Any] | None = None,
        notes: Iterable[str] = (),
    ) -> Plan:
        steps: list[Step] = []
        previous: list[str] = []
        seen: set[str] = set()

        for agent_id in _dedupe(agent_ids):
            for cap in self.registry.capabilities_of_agent(agent_id):
                if cap.kind not in ("understand", "recommend", "plan"):
                    continue
                if cap.id in seen:
                    continue
                # Only add the analysis steps relevant to the routed capability.
                if cap.id.startswith(("route.", "plan.", "verify.")):
                    continue
                seen.add(cap.id)
                steps.append(self._step(cap.id, [], params or {}))

        for cap_id in _dedupe(capability_ids):
            cap = self.registry.capability(cap_id)
            if cap.id in seen:
                continue
            seen.add(cap.id)
            deps = list(previous) if cap.kind == "execute" else []
            steps.append(self._step(cap_id, deps, params or {}))
            if cap.kind == "execute":
                previous = [steps[-1].id]

        if not steps:
            steps.append(Step(
                id="step_abb", capability_id="exec.abstain",
                agent_id="agent.tool_authorization", kind="execute", risk="read",
                params={"reason": "no routable capability"},
            ))
        return Plan(id=f"plan_{uuid.uuid4().hex[:8]}", goal=goal, steps=steps, notes=list(notes))

    def _step(self, cap_id: str, depends_on: list[str], params: dict[str, Any]) -> Step:
        cap = self.registry.capability(cap_id)
        return Step(
            id=f"step_{uuid.uuid4().hex[:8]}",
            capability_id=cap.id,
            agent_id=cap.agent,
            kind=cap.kind,
            risk=cap.risk,
            depends_on=list(depends_on),
            params=dict(params),
        )

    # -- decomposition ---------------------------------------------------
    def decompose(self, clauses: Sequence[str]) -> list[dict[str, Any]]:
        """Split a multi-intent request into independent sub-goals."""
        out = []
        for index, clause in enumerate(clauses):
            clause = clause.strip()
            if not clause:
                continue
            out.append({"id": f"sub_{index}", "goal": clause, "independent": True})
        return out

    # -- cost ------------------------------------------------------------
    def estimate_cost(self, plan: Plan) -> dict[str, Any]:
        latency = 0
        risk_score = 0
        approvals = 0
        for step in plan.steps:
            engine = self.registry.capability(step.capability_id).engine
            latency += LATENCY_BY_ENGINE.get(engine, DEFAULT_LATENCY)
            risk_score += RISK_WEIGHT.get(step.risk, 1)
            if step.risk != "read":
                approvals += 1
        return {
            "steps": len(plan.steps),
            "executing_steps": len(plan.executing_steps),
            "estimated_latency_ms": latency,
            "risk_score": risk_score,
            "max_risk": plan.max_risk,
            "approvals_required": approvals,
        }

    # -- parallelisation -------------------------------------------------
    def parallelize(self, plan: Plan) -> list[list[Step]]:
        """Topological levels: steps in the same level have no dependency between them."""
        remaining = list(plan.steps)
        done: set[str] = set()
        levels: list[list[Step]] = []
        while remaining:
            level = [s for s in remaining if all(d in done for d in s.depends_on)]
            if not level:  # cycle guard: break deterministically
                level = [remaining[0]]
            levels.append(level)
            for step in level:
                done.add(step.id)
                remaining.remove(step)
        return levels

    # -- revision --------------------------------------------------------
    def revise(self, plan: Plan, failed_step_id: str, reason: str) -> Plan:
        """Drop the failed step and everything that depended on it."""
        drop = {failed_step_id}
        changed = True
        while changed:
            changed = False
            for step in plan.steps:
                if step.id in drop:
                    continue
                if any(dep in drop for dep in step.depends_on):
                    drop.add(step.id)
                    changed = True
        kept = [s for s in plan.steps if s.id not in drop]
        notes = list(plan.notes) + [f"revised: dropped {sorted(drop)} ({reason})"]
        if not kept:
            kept = [Step(
                id="step_abb", capability_id="exec.abstain", agent_id="agent.tool_authorization",
                kind="execute", risk="read", params={"reason": reason},
            )]
        return Plan(id=f"plan_{uuid.uuid4().hex[:8]}", goal=plan.goal, steps=kept, notes=notes)


def _dedupe(values: Iterable[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for value in values:
        if value and value not in seen:
            seen.add(value)
            out.append(value)
    return out
