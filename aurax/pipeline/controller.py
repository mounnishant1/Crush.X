"""Execution control: retries, cancellation, checkpoints, parallelism, loops.

``Executor`` answers "may this step run, and what happened when it did". It is
deliberately single-shot and sequential. Phase 6 needs the layer above it:

* independent steps run in parallel, dependent steps wait for their prerequisites
* a failed step is retried under a bounded policy, never forever
* a human (or a timeout) can cancel, and cancellation is checked between steps
* every attempt is checkpointed so a run can be inspected or resumed
* repeated identical actions trip a loop guard
* routes are chosen by estimated cost, and a paid model is only used when an
  explicit fallback chain says so

Nothing in here executes a capability itself: it calls the callable it is given.
That keeps the permission layer as the only authority and makes the controller
testable with fakes.
"""
from __future__ import annotations

import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping, Sequence

StepRunner = Callable[[Mapping[str, Any]], Any]


@dataclass
class Cancellation:
    """A cancellation flag that any component may raise."""

    cancelled: bool = False
    reason: str = ""

    def cancel(self, reason: str = "cancelled by caller") -> None:
        self.cancelled = True
        self.reason = reason


@dataclass(frozen=True)
class RetryPolicy:
    max_attempts: int = 2
    backoff_ms: int = 0
    retry_on: tuple[str, ...] = ("error", "timeout", "rate_limited")

    def should_retry(self, status: str, attempt: int) -> bool:
        return attempt < self.max_attempts and status in self.retry_on


@dataclass
class Checkpoint:
    step_id: str
    attempt: int
    status: str
    at: float
    detail: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {"step_id": self.step_id, "attempt": self.attempt, "status": self.status,
                "at": round(self.at, 4), "detail": self.detail}


@dataclass
class StepOutcome:
    step_id: str
    status: str
    attempts: int
    output: Any = None
    error: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {"step_id": self.step_id, "status": self.status, "attempts": self.attempts,
                "output": self.output, "error": self.error}


@dataclass
class RunReport:
    outcomes: list[StepOutcome]
    checkpoints: list[Checkpoint]
    cancelled: bool = False
    abort_reason: str = ""
    duration_s: float = 0.0
    parallel_batches: list[list[str]] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.cancelled and not self.abort_reason and all(
            outcome.status in {"ok", "skipped"} for outcome in self.outcomes
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "cancelled": self.cancelled,
            "abort_reason": self.abort_reason,
            "duration_s": round(self.duration_s, 4),
            "outcomes": [outcome.as_dict() for outcome in self.outcomes],
            "checkpoints": [checkpoint.as_dict() for checkpoint in self.checkpoints],
            "parallel_batches": self.parallel_batches,
        }


def _step_digest(step: Mapping[str, Any]) -> str:
    payload = {
        "capability": step.get("capability") or step.get("capability_id"),
        "args": step.get("arguments") or step.get("params") or {},
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()[:16]


class ExecutionController:
    def __init__(
        self,
        *,
        retry: RetryPolicy | None = None,
        max_steps: int = 12,
        loop_threshold: int = 3,
        max_workers: int = 4,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.retry = retry or RetryPolicy()
        self.max_steps = max_steps
        self.loop_threshold = loop_threshold
        self.max_workers = max_workers
        self.clock = clock
        self.sleep = sleep

    # -- single step -----------------------------------------------------
    def _run_step(self, step: Mapping[str, Any], runner: StepRunner,
                  checkpoints: list[Checkpoint]) -> StepOutcome:
        step_id = str(step.get("id") or step.get("step_id") or step.get("capability"))
        attempt = 0
        last_error = ""
        while True:
            attempt += 1
            try:
                output = runner(step)
                status = "ok"
                if isinstance(output, Mapping) and output.get("status"):
                    status = str(output["status"])
                checkpoints.append(Checkpoint(step_id, attempt, status, self.clock()))
                if status in {"ok", "executed", "answered"}:
                    return StepOutcome(step_id, status, attempt, output)
                last_error = str((output or {}).get("error", "")) if isinstance(output, Mapping) else ""
                if not self.retry.should_retry(status, attempt):
                    return StepOutcome(step_id, status, attempt, output, last_error)
            except Exception as exc:  # noqa: BLE001 - the controller reports, it does not hide
                last_error = f"{type(exc).__name__}: {exc}"
                checkpoints.append(Checkpoint(step_id, attempt, "error", self.clock(),
                                              {"error": last_error}))
                if not self.retry.should_retry("error", attempt):
                    return StepOutcome(step_id, "error", attempt, None, last_error)
            if self.retry.backoff_ms:
                self.sleep(self.retry.backoff_ms / 1000)

    # -- plan ------------------------------------------------------------
    def run(
        self,
        steps: Sequence[Mapping[str, Any]],
        runner: StepRunner,
        *,
        cancellation: Cancellation | None = None,
        independent: bool | None = None,
    ) -> RunReport:
        """Execute a plan with dependency ordering, retries and checkpoints.

        ``independent`` defaults to "any step whose ``depends_on`` is empty", and
        such steps run concurrently. A step with dependencies runs only after
        they have succeeded.
        """
        started = self.clock()
        steps = list(steps)
        report = RunReport(outcomes=[], checkpoints=[])
        if len(steps) > self.max_steps:
            report.abort_reason = f"step_budget_exceeded:{len(steps)}>{self.max_steps}"
            return report

        # loop guard: the same action repeated too often is a loop, not a plan
        seen: dict[str, int] = {}
        for step in steps:
            digest = _step_digest(step)
            seen[digest] = seen.get(digest, 0) + 1
            if seen[digest] > self.loop_threshold:
                report.abort_reason = f"loop_detected:{digest}"
                return report

        by_id = {str(step.get("id") or step.get("step_id") or step.get("capability")): step
                 for step in steps}
        completed: dict[str, StepOutcome] = {}
        pending = dict(by_id)
        use_parallel = independent if independent is not None else any(
            not step.get("depends_on") for step in steps
        )

        while pending:
            if cancellation is not None and cancellation.cancelled:
                report.cancelled = True
                report.abort_reason = cancellation.reason or "cancelled"
                break
            ready_ids = [
                step_id for step_id, step in pending.items()
                if all(dep in completed and completed[dep].status == "ok"
                       for dep in step.get("depends_on", []))
            ]
            if not ready_ids:
                # Nothing can advance: a dependency failed or the graph has a cycle.
                blocked = sorted(pending)
                report.abort_reason = f"deadlock:{','.join(blocked)}"
                for step_id in blocked:
                    deps = [d for d in pending[step_id].get("depends_on", []) if d in completed]
                    if any(completed[d].status != "ok" for d in deps):
                        completed[step_id] = StepOutcome(step_id, "skipped", 0, None,
                                                          "dependency failed")
                break
            report.parallel_batches.append(ready_ids)
            if use_parallel and len(ready_ids) > 1:
                outcomes = self._run_batch_parallel(ready_ids, pending, runner, report.checkpoints)
            else:
                outcomes = [self._run_step(pending[step_id], runner, report.checkpoints)
                            for step_id in ready_ids]
            for outcome in outcomes:
                completed[outcome.step_id] = outcome
                del pending[outcome.step_id]

        report.outcomes = list(completed.values())
        report.duration_s = self.clock() - started
        return report

    def _run_batch_parallel(self, step_ids: Sequence[str], pending: Mapping[str, Mapping[str, Any]],
                            runner: StepRunner, checkpoints: list[Checkpoint]) -> list[StepOutcome]:
        outcomes: list[StepOutcome] = []
        with ThreadPoolExecutor(max_workers=min(self.max_workers, len(step_ids))) as pool:
            futures = {pool.submit(self._run_step, pending[step_id], runner, checkpoints): step_id
                       for step_id in step_ids}
            for future in as_completed(futures):
                outcomes.append(future.result())
        return outcomes


# ---------------------------------------------------------------------------
# cost-aware routing and model fallback
# ---------------------------------------------------------------------------
def choose_route(candidates: Iterable[Mapping[str, Any]], *, budget: float,
                 require: Iterable[str] = ()) -> dict[str, Any]:
    """Pick the cheapest candidate that satisfies the requirements and the budget."""
    required = set(require)
    viable = [
        dict(candidate) for candidate in candidates
        if required.issubset(set(candidate.get("capabilities") or []))
        and float(candidate.get("cost_usd", 0.0)) <= budget
    ]
    if not viable:
        return {"selected": None, "reason": "no_route_within_budget", "budget": budget}
    viable.sort(key=lambda item: (float(item.get("cost_usd", 0.0)), float(item.get("latency_ms", 0.0))))
    return {"selected": viable[0], "reason": "cheapest_within_budget", "budget": budget,
            "rejected": [item["name"] for item in viable[1:]]}


def call_with_fallback(chain: Sequence[Mapping[str, Any]],
                       call: Callable[[Mapping[str, Any]], Any]) -> dict[str, Any]:
    """Try each model in order; report which one served or that all failed."""
    errors: list[dict[str, Any]] = []
    for model in chain:
        try:
            result = call(model)
            return {"served_by": model.get("name"), "result": result, "attempts": len(errors) + 1,
                    "errors": errors}
        except Exception as exc:  # noqa: BLE001 - a fallback chain is defined by failures
            errors.append({"name": model.get("name"), "error": f"{type(exc).__name__}: {exc}"})
    return {"served_by": None, "result": None, "attempts": len(errors), "errors": errors}


__all__ = [
    "Cancellation",
    "Checkpoint",
    "ExecutionController",
    "RetryPolicy",
    "RunReport",
    "StepOutcome",
    "call_with_fallback",
    "choose_route",
]
