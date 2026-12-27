"""Phase 2: the twelve product agents and their execution boundaries."""
from __future__ import annotations

import pytest

from aurax.agents import (
    AGENT_IDS,
    PRODUCT_AGENTS,
    AgentConfigError,
    ProductAgentRegistry,
    build_product_registry,
)

EXPECTED_IDS = {
    "editor-x", "camera-x", "lens-x", "avatar-x", "reels-x", "story-x",
    "chat-x", "creator-x", "search-x", "safety-x", "support-x", "developer-x",
}


@pytest.fixture(scope="module")
def products():
    return build_product_registry()


def test_exactly_the_twelve_programme_agents_exist(products):
    assert len(products.ids()) == 12
    assert set(products.ids()) == EXPECTED_IDS
    assert set(AGENT_IDS) == EXPECTED_IDS


def test_specs_validate_against_the_live_registry(products, registry):
    assert products.validate(registry) == []


def test_every_agent_declares_capabilities_boundaries_and_an_evaluation_suite():
    for agent in PRODUCT_AGENTS:
        assert agent.capabilities, agent.id
        assert agent.boundaries.max_steps >= 1
        assert agent.boundaries.max_tool_calls >= 1
        assert agent.evaluation, agent.id
        assert agent.summary


def test_grants_are_unique_per_agent_and_do_not_contradict_denials(products):
    for agent in PRODUCT_AGENTS:
        assert len(set(agent.capabilities)) == len(agent.capabilities)
        assert not set(agent.capabilities) & set(agent.denied_tools)


def test_authorize_allows_a_grant_and_rejects_a_foreign_capability(products):
    allowed = products.authorize("lens-x", "lens.switch")
    assert allowed["allowed"] is True and allowed["reason"] == "granted"

    foreign = products.authorize("support-x", "post.publish")
    assert foreign["allowed"] is False
    assert foreign["reason"] == "not_granted"


def test_denied_tools_win_over_grants(products):
    decision = products.authorize("safety-x", "post.publish")
    assert decision["allowed"] is False
    assert decision["reason"] == "denied_tool"


def test_risk_ceiling_is_enforced_even_for_a_granted_capability(products):
    decision = products.authorize("search-x", "discover.search", requested_risk="write")
    assert decision["allowed"] is False
    assert decision["reason"].startswith("risk_above_ceiling")


def test_write_capabilities_require_approval_where_the_policy_says_so(products):
    decision = products.authorize("story-x", "post.publish", requested_risk="write")
    assert decision["allowed"] is False
    assert decision["requires_approval"] is True


def test_safety_x_can_check_permissions_but_never_touch_content(products):
    assert products.authorize("safety-x", "perm.check", requested_risk="read")["allowed"] is True
    for forbidden in ("exec.write", "exec.read", "msg.send"):
        assert products.authorize("safety-x", forbidden)["allowed"] is False


def test_check_plan_rejects_plans_over_the_boundary(products):
    too_long = [{"capability": "lens.open", "risk": "read"}] * 8
    result = products.check_plan("lens-x", too_long)
    assert result["ok"] is False
    assert any(problem.startswith("too_many_steps") for problem in result["problems"])


def test_check_plan_reports_steps_that_need_approval(products):
    # A step that needs a human is a valid plan with a flag, not a violation.
    result = products.check_plan("camera-x", [{"capability": "capture.save_photo", "risk": "write"}])
    assert result["ok"] is True
    assert result["needs_approval"] == ["capture.save_photo"]


def test_check_plan_rejects_a_step_above_the_risk_ceiling(products):
    result = products.check_plan("search-x", [{"capability": "discover.search", "risk": "write"}])
    assert result["ok"] is False
    assert "step_0:risk_above_ceiling" in result["problems"][0]


def test_check_plan_flags_missing_capability_labels(products):
    result = products.check_plan("lens-x", [{"risk": "read"}])
    assert result["ok"] is False
    assert "step_0:missing_capability" in result["problems"]


def test_lookup_helpers_report_ownership_both_ways(products):
    assert "lens-x" in products.agents_for_capability("lens.open")
    assert products.get("lens-x").boundaries.max_risk == "write"
    assert products.has("developer-x") is True
    with pytest.raises(AgentConfigError):
        products.get("marketing-x")
    assert products.agents_for_capability("nope.nothing") == []


def test_duplicate_agent_ids_are_refused():
    with pytest.raises(AgentConfigError):
        ProductAgentRegistry([PRODUCT_AGENTS[0], PRODUCT_AGENTS[0]])


def test_validation_catches_a_stale_grant():
    agent = PRODUCT_AGENTS[0]
    broken = type(agent)(
        id=agent.id, name=agent.name, summary=agent.summary,
        capabilities=agent.capabilities + ("ghost.capability",),
        boundaries=agent.boundaries, evaluation=agent.evaluation,
    )
    problems = ProductAgentRegistry([broken]).validate(_registry_like())
    assert any("unknown capability ghost.capability" in problem for problem in problems)


def test_describe_exposes_shared_capabilities_and_ceilings(products):
    described = products.describe()
    assert described["count"] == 12
    assert described["risk_ceiling"]["search-x"] == "read"
    assert "lens.switch" in described["shared_capabilities"]


class _RegistryLike:
    def __init__(self):
        self._caps = {cap for agent in PRODUCT_AGENTS for cap in agent.capabilities}
        self._caps |= {cap for agent in PRODUCT_AGENTS for cap in agent.denied_tools}

    def has_capability(self, capability_id: str) -> bool:
        return capability_id in self._caps

    def capability_ids(self):
        return sorted(self._caps)


def _registry_like():
    return _RegistryLike()
