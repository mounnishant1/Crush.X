"""Phase 6: retries, cancellation, checkpoints, parallelism and loop guards."""
from __future__ import annotations

import threading
import time

import pytest

from aurax.pipeline.controller import (
    Cancellation,
    ExecutionController,
    RetryPolicy,
    call_with_fallback,
    choose_route,
)


def _ok(step):
    return {"status": "ok", "output": step["id"]}


def test_independent_steps_run_but_dependent_steps_wait():
    order: list[str] = []
    lock = threading.Lock()

    def runner(step):
        with lock:
            order.append(step["id"])
        return {"status": "ok"}

    steps = [
        {"id": "a", "capability": "lens.open", "depends_on": []},
        {"id": "b", "capability": "capture.save_photo", "depends_on": ["a"]},
        {"id": "c", "capability": "post.publish", "depends_on": ["b"]},
    ]
    report = ExecutionController().run(steps, runner)
    assert report.ok
    assert order.index("a") < order.index("b") < order.index("c")
    assert report.parallel_batches == [["a"], ["b"], ["c"]]


def test_independent_steps_are_executed_concurrently():
    barrier = threading.Barrier(3, timeout=5)

    def runner(step):
        barrier.wait()  # only passes if all three are in flight together
        return {"status": "ok"}

    steps = [{"id": letter, "capability": "lens.open", "depends_on": []} for letter in "abc"]
    report = ExecutionController().run(steps, runner, independent=True)
    assert report.ok
    assert len(report.parallel_batches[0]) == 3


def test_retry_policy_recovers_a_transient_failure():
    attempts: list[int] = []

    def runner(step):
        attempts.append(1)
        if len(attempts) < 3:
            return {"status": "error", "error": "flaky"}
        return {"status": "ok"}

    report = ExecutionController(retry=RetryPolicy(max_attempts=3)).run(
        [{"id": "a", "capability": "lens.open"}], runner)
    assert report.ok
    assert report.outcomes[0].attempts == 3
    assert [c.status for c in report.checkpoints] == ["error", "error", "ok"]


def test_retries_stop_at_the_limit():
    def runner(step):
        raise RuntimeError("binding exploded")

    report = ExecutionController(retry=RetryPolicy(max_attempts=2, retry_on=("error",))).run(
        [{"id": "a", "capability": "lens.open"}], runner)
    assert report.ok is False
    assert report.outcomes[0].attempts == 2
    assert "RuntimeError" in report.outcomes[0].error


def test_cancellation_stops_before_the_next_step():
    cancellation = Cancellation()
    ran: list[str] = []

    def runner(step):
        ran.append(step["id"])
        if step["id"] == "a":
            cancellation.cancel("user pressed stop")
        return {"status": "ok"}

    steps = [
        {"id": "a", "capability": "lens.open", "depends_on": []},
        {"id": "b", "capability": "capture.save_photo", "depends_on": ["a"]},
    ]
    report = ExecutionController().run(steps, runner, cancellation=cancellation)
    assert report.cancelled is True
    assert report.abort_reason == "user pressed stop"
    assert ran == ["a"]


def test_step_budget_is_enforced_before_anything_runs():
    called = False

    def runner(step):
        nonlocal called
        called = True
        return {"status": "ok"}

    steps = [{"id": str(index), "capability": "lens.open"} for index in range(5)]
    report = ExecutionController(max_steps=3).run(steps, runner)
    assert report.ok is False
    assert report.abort_reason.startswith("step_budget_exceeded")
    assert called is False


def test_repeated_identical_actions_trip_the_loop_guard():
    steps = [{"id": f"s{index}", "capability": "lens.open", "arguments": {"lens": "dragon"}}
             for index in range(4)]
    report = ExecutionController(loop_threshold=3).run(steps, _ok)
    assert report.abort_reason.startswith("loop_detected")


def test_distinct_arguments_are_not_a_loop():
    steps = [{"id": f"s{index}", "capability": "lens.open", "arguments": {"lens": f"lens{index}"}}
             for index in range(4)]
    report = ExecutionController(loop_threshold=3).run(steps, _ok)
    assert report.abort_reason == ""
    assert report.ok


def test_a_failed_dependency_skips_its_dependents():
    def runner(step):
        if step["id"] == "a":
            raise RuntimeError("boom")
        return {"status": "ok"}

    steps = [
        {"id": "a", "capability": "lens.open"},
        {"id": "b", "capability": "capture.save_photo", "depends_on": ["a"]},
    ]
    report = ExecutionController(retry=RetryPolicy(max_attempts=1)).run(steps, runner)
    assert report.ok is False
    statuses = {outcome.step_id: outcome.status for outcome in report.outcomes}
    assert statuses["a"] == "error"
    assert statuses["b"] == "skipped"


def test_a_cycle_is_reported_as_a_deadlock():
    steps = [
        {"id": "a", "capability": "lens.open", "depends_on": ["b"]},
        {"id": "b", "capability": "capture.save_photo", "depends_on": ["a"]},
    ]
    report = ExecutionController().run(steps, _ok)
    assert report.abort_reason.startswith("deadlock")


def test_checkpoints_capture_every_attempt():
    report = ExecutionController().run([{"id": "a", "capability": "lens.open"}], _ok)
    assert len(report.checkpoints) == 1
    assert report.checkpoints[0].step_id == "a"
    assert report.as_dict()["checkpoints"][0]["status"] == "ok"


def test_route_selection_prefers_the_cheapest_option_that_can_do_the_job():
    routes = [
        {"name": "nova-lite", "capabilities": ["intent", "tool"], "cost_usd": 0.02, "latency_ms": 300},
        {"name": "local", "capabilities": ["intent", "tool"], "cost_usd": 0.0, "latency_ms": 40},
        {"name": "nova-pro", "capabilities": ["intent", "tool", "vision"], "cost_usd": 0.30},
    ]
    chosen = choose_route(routes, budget=0.05, require=["intent", "tool"])
    assert chosen["selected"]["name"] == "local"
    assert chosen["reason"] == "cheapest_within_budget"


def test_route_selection_refuses_when_the_budget_cannot_cover_any_route():
    routes = [{"name": "nova-pro", "capabilities": ["vision"], "cost_usd": 0.30}]
    assert choose_route(routes, budget=0.05, require=["vision"])["selected"] is None


def test_route_selection_respects_required_capabilities():
    routes = [{"name": "local", "capabilities": ["intent"], "cost_usd": 0.0}]
    assert choose_route(routes, budget=1.0, require=["vision"])["selected"] is None


def test_model_fallback_records_which_model_served():
    chain = [{"name": "primary"}, {"name": "secondary"}]

    def call(model):
        if model["name"] == "primary":
            raise TimeoutError("model timed out")
        return "answer"

    result = call_with_fallback(chain, call)
    assert result["served_by"] == "secondary"
    assert result["attempts"] == 2
    assert result["errors"][0]["name"] == "primary"


def test_model_fallback_reports_total_failure():
    result = call_with_fallback([{"name": "only"}], lambda model: (_ for _ in ()).throw(RuntimeError("down")))
    assert result["served_by"] is None
    assert len(result["errors"]) == 1


def test_backoff_sleeps_between_attempts():
    slept: list[float] = []

    def runner(step):
        return {"status": "error"}

    controller = ExecutionController(retry=RetryPolicy(max_attempts=2, backoff_ms=25),
                                     sleep=slept.append)
    controller.run([{"id": "a", "capability": "lens.open"}], runner)
    assert slept == [0.025]
