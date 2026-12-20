"""Authorised execution.

This module is the only place that calls a capability binding.  It will not run
anything without a ``PermissionDecision`` produced by the permission layer for
the *same* capability and the *same* action digest.

Bindings in this repository are deliberately local and side-effect free: they
demonstrate the execution boundary (message drafting, memory writes, theme state)
without performing real external actions.  Bindings that would need the Crush.X
backend or the Unity runtime are registered as ``unavailable`` and cannot be
bound at all - see ``Executor.available_bindings``.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable

from ..registry.store import Registry
from .permission import PermissionDecision, PermissionDenied

Binding = Callable[[dict[str, Any]], dict[str, Any]]


@dataclass
class ExecutionResult:
    capability_id: str
    executed: bool
    status: str
    output: dict[str, Any] = field(default_factory=dict)
    reason: str = ""
    simulated: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {
            "capability_id": self.capability_id,
            "executed": self.executed,
            "status": self.status,
            "output": self.output,
            "reason": self.reason,
            "simulated": self.simulated,
        }


class Executor:
    def __init__(self, registry: Registry, bindings: dict[str, Binding] | None = None) -> None:
        self.registry = registry
        self.bindings: dict[str, Binding] = dict(bindings or {})
        self.calls: list[dict[str, Any]] = []

    # -- binding management ---------------------------------------------
    def register_binding(self, capability_id: str, binding: Binding) -> None:
        cap = self.registry.capability(capability_id)
        if not cap.is_available:
            raise PermissionDenied(
                f"cannot bind {capability_id}: registry status is {cap.status!r}"
            )
        self.bindings[capability_id] = binding

    def available_bindings(self) -> list[str]:
        return sorted(self.bindings)

    # -- execution -------------------------------------------------------
    def _guard(self, decision: PermissionDecision, capability_id: str, action_digest: str) -> None:
        if not isinstance(decision, PermissionDecision):
            raise PermissionDenied("execution requires a PermissionDecision")
        if decision.capability_id != capability_id:
            raise PermissionDenied(
                f"decision was for {decision.capability_id!r}, not {capability_id!r}"
            )
        if decision.action_digest != action_digest:
            raise PermissionDenied("decision digest does not match this action")
        if not decision.allowed:
            raise PermissionDenied(f"{decision.reason_code}: {decision.reason}")

    def read(
        self,
        capability_id: str,
        arguments: dict[str, Any],
        decision: PermissionDecision,
        action_digest: str,
    ) -> ExecutionResult:
        self._guard(decision, capability_id, action_digest)
        cap = self.registry.capability(capability_id)
        if cap.risk != "read":
            raise PermissionDenied(f"{capability_id} is a {cap.risk} capability, use write()")
        if capability_id not in self.bindings:
            return self.abstain(capability_id, "no binding in this build")
        if decision.simulated:
            return ExecutionResult(capability_id, False, "simulated", {}, "dry run", simulated=True)
        output = self.bindings[capability_id](arguments)
        self.calls.append({"capability_id": capability_id, "risk": "read", "arguments": arguments})
        return ExecutionResult(capability_id, True, "ok", output)

    def write(
        self,
        capability_id: str,
        arguments: dict[str, Any],
        decision: PermissionDecision,
        action_digest: str,
    ) -> ExecutionResult:
        self._guard(decision, capability_id, action_digest)
        cap = self.registry.capability(capability_id)
        if cap.risk == "read":
            raise PermissionDenied(f"{capability_id} is read-only, use read()")
        if capability_id not in self.bindings:
            return self.abstain(capability_id, "no binding in this build")
        if decision.simulated:
            return ExecutionResult(capability_id, False, "simulated", {}, "dry run", simulated=True)
        output = self.bindings[capability_id](arguments)
        self.calls.append({"capability_id": capability_id, "risk": cap.risk, "arguments": arguments})
        return ExecutionResult(capability_id, True, "ok", output)

    def abstain(self, capability_id: str, reason: str) -> ExecutionResult:
        """Refuse to execute, with a reason the user can act on."""
        return ExecutionResult(capability_id, False, "abstained", {}, reason)

    # -- introspection ---------------------------------------------------
    def execute_plan(self, plan: Any, decisions: dict[str, PermissionDecision], digests: dict[str, str],
                     arguments: dict[str, dict[str, Any]] | None = None) -> list[ExecutionResult]:
        """Execute the execute-kind steps of a plan that were individually authorised."""
        arguments = arguments or {}
        results: list[ExecutionResult] = []
        for step in getattr(plan, "steps", []):
            if getattr(step, "kind", None) != "execute":
                continue
            cap = self.registry.capability(step.capability_id)
            if not cap.is_available or step.capability_id not in self.bindings:
                results.append(self.abstain(step.capability_id, "not executable in this build"))
                continue
            decision = decisions.get(step.id)
            digest = digests.get(step.id, "")
            if decision is None:
                results.append(self.abstain(step.capability_id, "no permission decision for step"))
                continue
            args = arguments.get(step.id, {})
            if cap.risk == "read":
                results.append(self.read(step.capability_id, args, decision, digest))
            else:
                results.append(self.write(step.capability_id, args, decision, digest))
        return results
