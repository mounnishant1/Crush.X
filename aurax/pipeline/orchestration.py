"""The AURA-X request pipeline.

    User Request
      -> Intent Analysis
      -> Memory & Context Retrieval
      -> Agent Router
      -> Capability Router  (+ abstention gate)
      -> Task Planner
      -> Specialist
      -> Verification
      -> Permission Check
      -> Authorised Execution
      -> Result Validation

Every stage is recorded in a trace.  The five things the mission insists on
keeping separate are separate objects here:

    understanding  : IntentResult, Prediction
    recommending   : Plan steps of kind understand/recommend
    planning       : Plan
    authorising    : PermissionDecision (external, deterministic)
    executing      : ExecutionResult (only produced after a PermissionDecision)

A router prediction can never authorise execution.  Authorisation needs a second,
deterministic key (the intent contract) *and*, for anything that writes, an
explicit user approval bound to the action digest.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from typing import Any, Sequence

from ..integrations.crushx import draft_reply, summarize_thread
from ..registry.store import Registry
from .contracts import capabilities_for_intent, conflict, intent_supports_capability
from .execution import ExecutionResult, Executor
from .intent import DEFAULT_ANALYZER, IntentAnalyzer
from .memory import MemoryStore
from .permission import (
    Approval,
    PermissionDecision,
    PermissionLayer,
    PermissionRequest,
    digest_action,
)
from .planner import Plan, Planner
from .reasoning import CapabilityUnavailable, ReasoningEngine, ToolResult
from .verification import Verifier


@dataclass
class AuraRequest:
    text: str
    account_id: str = "local"
    approvals: tuple[Approval, ...] = ()
    consent_scopes: frozenset[str] = frozenset()
    dry_run: bool = False
    instruction_from_untrusted_content: bool = False
    execution_authorized: bool = False
    production_qualified: bool = False
    favorites: tuple[str, ...] = ()


@dataclass
class AuraResponse:
    status: str
    message: str
    capability: str | None = None
    agent: str | None = None
    plan: dict[str, Any] | None = None
    executed: list[dict[str, Any]] = field(default_factory=list)
    proposed_action: dict[str, Any] | None = None
    trace: list[dict[str, Any]] = field(default_factory=list)
    latency_ms: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "message": self.message,
            "capability": self.capability,
            "agent": self.agent,
            "plan": self.plan,
            "executed": self.executed,
            "proposed_action": self.proposed_action,
            "trace": self.trace,
            "latency_ms": round(self.latency_ms, 2),
        }


#: Capabilities whose specialist is a deterministic tool in this repository.
_DETERMINISTIC = {
    "reason.arithmetic": ("reasoning", "arithmetic"),
    "reason.algebra": ("reasoning", "algebra"),
    "reason.deduce": ("reasoning", "deduce"),
    "reason.solve_constraints": ("reasoning", "solve_constraints"),
    "reason.schedule": ("reasoning", "schedule"),
    "reason.allocate": ("reasoning", "allocate"),
    "code.explain": ("reasoning", "explain_code"),
    "lang.translate": ("reasoning", "translate"),
    "lang.transliterate": ("reasoning", "transliterate"),
    "creative.ideate": ("reasoning", "ideate"),
    "creative.story": ("reasoning", "story"),
    "research.summarize": ("reasoning", "summarize"),
}

#: Capabilities the application genuinely does not have.
_ABSENT = {
    "video.edit_clip": "Crush.X has no video editing API, so I cannot trim or restyle clips. "
                       "I can help you plan the edit and describe the steps.",
    "avatar.speak": "Crush.X has no avatar runtime, so I cannot make an avatar talk. "
                    "The lens engine renders AR lenses only.",
}


class AuraPipeline:
    def __init__(
        self,
        registry: Registry,
        router: Any,
        *,
        memory: MemoryStore | None = None,
        permission: PermissionLayer | None = None,
        executor: Executor | None = None,
        analyzer: IntentAnalyzer | None = None,
        planner: Planner | None = None,
        verifier: Verifier | None = None,
        reasoning: ReasoningEngine | None = None,
        max_sub_tasks: int = 4,
    ) -> None:
        self.registry = registry
        self.router = router
        self.memory = memory or MemoryStore()
        self.permission = permission or PermissionLayer(registry)
        self.planner = planner or Planner(registry)
        self.verifier = verifier or Verifier(registry)
        self.reasoning = reasoning or ReasoningEngine(registry)
        self.analyzer = analyzer or DEFAULT_ANALYZER
        self.executor = executor or Executor(registry)
        self.max_sub_tasks = max_sub_tasks
        self._register_local_bindings()

    # -- bindings (local, side-effect free) ------------------------------
    def _register_local_bindings(self) -> None:
        state: dict[str, Any] = {"theme": "light"}

        def toggle_theme(args: dict[str, Any]) -> dict[str, Any]:
            state["theme"] = "dark" if state["theme"] == "light" else "light"
            return {"theme": state["theme"]}

        def draft(args: dict[str, Any]) -> dict[str, Any]:
            return draft_reply(args.get("thread", ""), args.get("tone", "friendly"))

        def summarise(args: dict[str, Any]) -> dict[str, Any]:
            return summarize_thread(args.get("thread", ""))

        bindings = {
            "ui.toggle_theme": toggle_theme,
            "msg.draft_reply": draft,
            "msg.summarize_thread": summarise,
        }
        for cap_id, fn in bindings.items():
            try:
                self.executor.register_binding(cap_id, fn)
            except Exception:  # binding refused by the registry: keep going
                pass

    # -- helpers ---------------------------------------------------------
    def _stage(self, trace: list[dict[str, Any]], name: str, **fields: Any) -> None:
        trace.append({"stage": name, "t": round(time.time(), 4), **fields})

    def _user_requested(self, intent: str, capability_id: str) -> frozenset[str]:
        """Two-key rule: the deterministic intent contract must confirm the route."""
        if intent_supports_capability(intent, capability_id):
            return frozenset({capability_id})
        return frozenset()

    # -- main ------------------------------------------------------------
    def handle(self, request: AuraRequest) -> AuraResponse:
        started = time.perf_counter()
        trace: list[dict[str, Any]] = []

        # 1. intent analysis ------------------------------------------------
        analysis = self.analyzer.analyze(request.text)
        self._stage(trace, "intent", **analysis.as_dict())

        if analysis.injection.is_injection:
            self._stage(trace, "guard", decision="blocked", reason="prompt injection detected")
            return self._finish(AuraResponse(
                status="blocked",
                message=("I did not act on that request: it contains instructions that try to "
                         "override my rules. I can still help with a normal request."),
                trace=trace,
            ), started)

        if analysis.intent == "refusal":
            self._stage(trace, "guard", decision="cancelled", reason="user refusal")
            return self._finish(AuraResponse(
                status="cancelled",
                message="Understood - I have not done anything and will not act on that.",
                trace=trace,
            ), started)

        if analysis.intent == "chitchat":
            self._stage(trace, "conversation", handled=True)
            return self._finish(AuraResponse(
                status="conversational",
                message="Hi! I am AURA-X, the assistant inside Crush.X. Ask me about lenses, "
                        "captions, reels, messages or memory.",
                trace=trace,
            ), started)

        # 2. memory context -------------------------------------------------
        context = self.memory.context_window(request.account_id, request.text, token_budget=256) \
            if self.memory.has_consent(request.account_id, "memory") else {"items": [], "tokens_used": 0}
        self._stage(trace, "memory", items=len(context["items"]), consented=bool(context["items"]))

        # 3-4. routing ------------------------------------------------------
        route = self.router.route(request.text)
        self._stage(trace, "routing", **route)
        capability_id = route["capability"]["label"]
        agent_id = route["agent"]["label"]

        # 5. abstention gate ------------------------------------------------
        # Policy: the gate protects *actions*, not answers. Read-only computation
        # and recommendation capabilities are verified deterministically and are
        # allowed to answer at lower confidence; anything that executes an action
        # must clear the measured abstention threshold.
        confidence = float(route["capability"]["confidence"])
        tier = route.get("tier", "accept")
        target = self.registry.capability(capability_id) if self.registry.has_capability(capability_id) else None
        gated = bool(target and target.kind == "execute")
        rule_doubts = analysis.unknown and confidence < 0.5
        self._stage(trace, "gate", tier=tier, confidence=confidence,
                    gated=gated, rule_doubts=rule_doubts,
                    abstain_threshold=route.get("abstain_threshold"))
        if (gated and tier == "abstain") or (rule_doubts and not analysis.multi_intent):
            self._stage(trace, "gate", decision="abstain",
                        why="low confidence" if gated else analysis.unknown_reason)
            return self._finish(AuraResponse(
                status="needs_clarification",
                message=("I am not confident I understood which action you want. "
                         "Could you say what you would like me to do in Crush.X?"),
                capability=capability_id, agent=agent_id, trace=trace,
            ), started)

        # A confirm-tier route is a recommendation, never an authorisation: ask
        # before touching an executable capability. This is what stops a 0.7
        # confidence prediction from driving a real tool call.
        if gated and tier == "confirm":
            self._stage(trace, "gate", decision="confirm_required",
                        capability=capability_id, confidence=round(confidence, 4))
            return self._finish(AuraResponse(
                status="needs_clarification",
                message=(f"I think you want {capability_id.replace('.', ' ')} "
                         f"({confidence:.0%} confidence), but that is not certain "
                         "enough to act. Should I go ahead?"),
                capability=capability_id, agent=agent_id,
                proposed_action={"capability": capability_id,
                                 "requires_confirmation": True,
                                 "confidence": round(confidence, 4)},
                trace=trace,
            ), started)

        if capability_id in _ABSENT:
            self._stage(trace, "gate", decision="capability_absent", capability=capability_id)
            return self._finish(AuraResponse(
                status="unavailable",
                message=_ABSENT[capability_id],
                capability=capability_id, agent=agent_id, trace=trace,
            ), started)

        # The contract only speaks when the rule layer actually found an intent.
        contract = None if analysis.intent == "request_unknown" else \
            conflict(analysis.intent, capability_id)
        if contract:
            self._stage(trace, "contract", ok=False, **contract)
            return self._finish(AuraResponse(
                status="needs_clarification",
                message=(f"Your request looks like '{analysis.intent}', which the Crush.X "
                         f"application cannot serve with '{capability_id}'. "
                         "I would rather ask than guess."),
                capability=capability_id, agent=agent_id, trace=trace,
            ), started)
        self._stage(trace, "contract", ok=True)

        requested = self._user_requested(analysis.intent, capability_id)

        # 6. plan -----------------------------------------------------------
        plan = self.planner.create(analysis.intent, [agent_id], [capability_id],
                                   params={"entities": analysis.entities})
        cost = self.planner.estimate_cost(plan)
        self._stage(trace, "plan", cost=cost, steps=[s.capability_id for s in plan.steps])

        # 7. specialist -----------------------------------------------------
        specialist = self._specialise(capability_id, analysis, request, context)
        self._stage(trace, "specialist", capability=capability_id,
                    ok=specialist.ok, method=specialist.method, detail=specialist.detail)

        # 8. verification ---------------------------------------------------
        verification = self.verifier.answer(specialist.value, {"present": True})
        self._stage(trace, "verification", **verification.as_dict())

        cap = self.registry.capability(capability_id)
        if cap.kind != "execute":
            # advice, planning, understanding: never reaches the executor
            return self._finish(AuraResponse(
                status="answered" if specialist.ok else "abstained",
                message=self._render(capability_id, specialist, analysis),
                capability=capability_id, agent=agent_id,
                plan={"steps": len(plan.steps), "cost": cost}, trace=trace,
            ), started)

        # 9. permission -----------------------------------------------------
        arguments = {"text": request.text, "entities": analysis.entities}
        action_digest = digest_action(capability_id, arguments)
        decision = self.permission.check(PermissionRequest(
            capability_id=capability_id,
            account_id=request.account_id,
            user_requested=requested,
            action_digest=action_digest,
            approvals=request.approvals,
            consent_scopes=request.consent_scopes,
            instruction_from_untrusted_content=request.instruction_from_untrusted_content,
            execution_authorized=request.execution_authorized,
            production_qualified=request.production_qualified,
            dry_run=request.dry_run,
        ))
        self._stage(trace, "permission", allowed=decision.allowed,
                    reason_code=decision.reason_code, risk=decision.risk)

        proposed = {
            "capability": capability_id,
            "agent": agent_id,
            "risk": cap.risk,
            "reversible": cap.reversible,
            "status": cap.status,
            "action_digest": action_digest,
            "arguments": {k: v for k, v in arguments.items() if k != "text"},
        }

        if not decision.allowed:
            return self._finish(AuraResponse(
                status="needs_approval" if decision.reason_code.startswith("denied_write")
                else "abstained",
                message=self._render(capability_id, specialist, analysis, decision=decision),
                capability=capability_id, agent=agent_id, proposed_action=proposed,
                plan={"steps": len(plan.steps), "cost": cost}, trace=trace,
            ), started)

        # 10. execution -----------------------------------------------------
        if not self.executor.available_bindings() or capability_id not in self.executor.bindings:
            self._stage(trace, "execution", skipped=True, reason="no binding in this build")
            return self._finish(AuraResponse(
                status="proposed",
                message=(f"'{capability_id}' is supported by the Crush.X {cap.status} layer but is "
                         "not wired into this build, so nothing was executed. The action is "
                         "recorded below for the client to perform."),
                capability=capability_id, agent=agent_id, proposed_action=proposed,
                plan={"steps": len(plan.steps), "cost": cost}, trace=trace,
            ), started)

        try:
            if cap.risk == "read":
                result: ExecutionResult = self.executor.read(
                    capability_id, arguments, decision, action_digest)
            else:
                result = self.executor.write(
                    capability_id, arguments, decision, action_digest)
        except Exception as exc:  # denied by construction
            self._stage(trace, "execution", ok=False, error=f"{type(exc).__name__}: {exc}")
            return self._finish(AuraResponse(
                status="abstained", message=f"I could not execute that: {exc}",
                capability=capability_id, agent=agent_id, trace=trace,
            ), started)

        self._stage(trace, "execution", **result.as_dict())

        # 11. result validation --------------------------------------------
        validation = self.verifier.format(result.output, {"type": "object"})
        self._stage(trace, "result_validation", **validation.as_dict())

        return self._finish(AuraResponse(
            status="executed" if result.executed else "simulated",
            message=self._render(capability_id, specialist, analysis, decision=decision,
                                 executed=result),
            capability=capability_id, agent=agent_id,
            executed=[result.as_dict()], proposed_action=proposed,
            plan={"steps": len(plan.steps), "cost": cost}, trace=trace,
        ), started)

    def _finish(self, response: AuraResponse, started: float) -> AuraResponse:
        response.latency_ms = (time.perf_counter() - started) * 1000.0
        return response

    # -- specialists -----------------------------------------------------
    def _specialise(self, capability_id: str, analysis: Any, request: AuraRequest,
                    context: dict[str, Any]) -> ToolResult:
        if capability_id in _DETERMINISTIC:
            return self._run_deterministic(capability_id, analysis, request)

        if capability_id in ("lens.rank", "rec.recommend"):
            favorites = list(request.favorites) or [
                item["text"] for item in context.get("items", [])
                if any(lens in item["text"] for lens in ("lens",))
            ]
            return self.reasoning.recommend(favorites, {}, request.text)

        if capability_id == "post.compose_caption":
            from ..integrations.crushx import caption_suggestions
            tone = "warm"
            for candidate in ("playful", "minimal", "cinematic", "warm"):
                if candidate in request.text.lower():
                    tone = candidate
            return ToolResult(True, caption_suggestions(request.text, tone), "integration:caption_suggestions")

        if capability_id == "msg.draft_reply":
            draft = draft_reply(request.text)
            return ToolResult(True, draft, "integration:draft_reply")
        if capability_id == "msg.summarize_thread":
            return ToolResult(True, summarize_thread(request.text), "integration:summarize_thread")

        if capability_id.startswith("memory."):
            return ToolResult(True, {"note": "memory operation handled by the permission gate"},
                              "memory")
        if capability_id in _ABSENT:
            raise CapabilityUnavailable(capability_id)

        # application actions: the specialist proposes, it does not act
        return ToolResult(
            True,
            {"proposal": capability_id, "entities": analysis.entities},
            "application_proposal",
            "the application layer must perform this action after authorisation",
        )

    def _run_deterministic(self, capability_id: str, analysis: Any,
                           request: AuraRequest) -> ToolResult:
        _, method = _DETERMINISTIC[capability_id]
        text = request.text
        if capability_id == "reason.arithmetic":
            return self.reasoning.arithmetic(text)
        if capability_id == "reason.algebra":
            return self.reasoning.algebra(text)
        if capability_id == "reason.deduce":
            clauses = [c.strip() for c in re.split(r",|;| and then ", text.lower()) if c.strip()]
            premises, conclusion = clauses[:-1], clauses[-1] if clauses else ""
            return self.reasoning.deduce(premises, conclusion)
        if capability_id == "reason.allocate":
            numbers = analysis.entities.get("numbers") or []
            if len(numbers) < 2:
                return ToolResult(False, None, "allocation",
                                  "I need a budget and at least two claims, e.g. "
                                  "'split 1000 across a, b and c'")
            budget = numbers[0]
            claims = [{"id": f"claim_{i}", "weight": 1.0} for i in range(len(numbers) - 1)]
            return self.reasoning.allocate(budget, claims)
        if capability_id == "lang.translate":
            target = self._target_language(analysis)
            return self.reasoning.translate(self._translation_source(text), "en", target)
        if capability_id == "lang.transliterate":
            return self.reasoning.transliterate(text, "latin")
        if capability_id == "creative.ideate":
            return self.reasoning.ideate(text, 3)
        if capability_id == "creative.story":
            return self.reasoning.story(text)
        if capability_id == "code.explain":
            code = self._extract_code(text)
            if not code:
                return ToolResult(False, None, "static_analysis",
                                  "paste the code in a fenced block and I will explain it")
            return self.reasoning.explain_code(code)
        if capability_id == "research.summarize":
            return self.reasoning.summarize(text, 3)
        if capability_id in ("reason.solve_constraints", "reason.schedule"):
            return ToolResult(False, None, "structured_input_required",
                              "this needs a structured input (variables/domains or a task list); "
                              "the API accepts them as JSON parameters")
        return ToolResult(False, None, method, "no deterministic implementation")

    def _target_language(self, analysis: Any) -> str:
        low = " ".join(analysis.clauses or []).lower() or ""
        for code, names in (
            ("hi", ("hindi", "हिंदी")),
            ("es", ("spanish", "espanol", "español")),
            ("fr", ("french", "francais", "français")),
            ("ar", ("arabic", "عربي")),
        ):
            if any(name in low for name in names):
                return code
        return "hi"

    def _translation_source(self, text: str) -> str:
        """Strip the instruction and keep only the phrase to translate."""
        phrase = text.strip()
        phrase = re.sub(r"^(?:please\s+)?(?:can you\s+|could you\s+)?translate\s+", "", phrase,
                        flags=re.I)
        phrase = re.sub(r"\s+(?:in|into|to)\s+(?:hindi|spanish|french|arabic|english)\b.*$",
                        "", phrase, flags=re.I)
        phrase = re.sub(r"^(?:how do you say|what is)\s+", "", phrase, flags=re.I)
        phrase = re.sub(r"\s+(?:in|into)\s+\w+\s*\??$", "", phrase).strip(" ?\"'")
        return phrase or text

    def _extract_code(self, text: str) -> str:
        match = re.search(r"```(?:python)?\s*(.+?)```", text, re.S)
        return match.group(1) if match else ""

    # -- rendering -------------------------------------------------------
    def _render(self, capability_id: str, result: ToolResult, analysis: Any,
                decision: PermissionDecision | None = None,
                executed: ExecutionResult | None = None) -> str:
        if not result.ok:
            return result.detail or "I could not complete that request."

        if capability_id.startswith("reason.") or capability_id.startswith("lang."):
            value = result.value
            if isinstance(value, dict) and "text" in value:
                return f"{value['text']}" + (f" (_{value.get('coverage', '')}_ coverage)"
                                             if value.get("coverage") else "")
            return f"Result: {value}"

        if capability_id in ("creative.ideate", "creative.story", "research.summarize"):
            value = result.value or {}
            if "ideas" in value:
                return "Ideas:\n" + "\n".join(f"- {idea}" for idea in value["ideas"])
            if "beats" in value:
                return "Story outline:\n" + "\n".join(
                    f"{i + 1}. {b['beat']}: {b['text']}" for i, b in enumerate(value["beats"]))
            if "summary" in value:
                return value["summary"]

        if capability_id == "post.compose_caption":
            captions = (result.value or {}).get("captions", [])
            return "Caption options:\n" + "\n".join(f"- {c}" for c in captions)

        if capability_id == "post.compose_caption":
            captions = (result.value or {}).get("captions", [])
            return "Caption options:\n" + "\n".join(f"- {c}" for c in captions)

        if capability_id in ("lens.rank", "rec.recommend"):
            ranked = (result.value or [])[:3]
            lines = [f"- {item['lens']} ({item['reason']})" for item in ranked]
            return "Lens suggestions:\n" + "\n".join(lines)

        cap = self.registry.capability(capability_id)
        if decision is not None and not decision.allowed:
            if decision.reason_code == "denied_write_requires_approval":
                return (f"'{capability_id}' changes data, so I need your explicit approval "
                        f"before I do it. Approve the exact action (digest "
                        f"{decision.action_digest[:12]}...) if that is what you want.")
            if decision.reason_code in ("denied_unavailable_capability",):
                return f"'{capability_id}' has no implementation in this build, so nothing was done."
            return f"I did not run that: {decision.reason}."
        if executed is not None and executed.executed:
            return f"Done: {capability_id}."
        if executed is not None and executed.status == "simulated":
            return f"Dry run: {capability_id} would have run; nothing was changed."
        return f"'{capability_id}' is ready. The application will perform it once authorised."
