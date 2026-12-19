"""The permission layer is the only component allowed to authorise execution.

These tests encode the two-key rule: a *user request* plus a *channel-bound
approval for that exact action* are both required for a write, and a destructive
capability additionally needs review + release gates. A model prediction never
substitutes for either key.
"""

from __future__ import annotations

import pytest

from aurax.pipeline.execution import Executor
from aurax.pipeline.permission import (
    Approval,
    PermissionDenied,
    PermissionLayer,
    PermissionRequest,
    _consent_scope_for,
    digest_action,
)


def _caps(registry, **match):
    return [c for c in registry.capabilities
            if all(getattr(c, k) == v for k, v in match.items())]


def _request(capability_id: str, *, approvals=(), consent=(), digest=None,
             requested=None, untrusted=False, dry_run=False,
             gates=(False, False)) -> PermissionRequest:
    return PermissionRequest(
        capability_id=capability_id,
        account_id="acct-1",
        user_requested=frozenset(requested or {capability_id}),
        action_digest=digest or digest_action(capability_id, {"to": "a"}),
        approvals=tuple(approvals),
        consent_scopes=frozenset(consent),
        instruction_from_untrusted_content=untrusted,
        dry_run=dry_run,
        execution_authorized=gates[1],
        production_qualified=gates[0],
    )


def test_read_allowed_without_approval(permission, registry):
    reads = _caps(registry, risk="read", status="implemented")
    assert reads
    cap = reads[0]
    decision = permission.check(_request(cap.id))
    assert decision.allowed is True, decision.reason
    assert decision.reason_code == "allowed_read"


def test_write_denied_without_approval(permission, registry):
    writes = _caps(registry, risk="write")
    assert writes
    cap = writes[0]
    decision = permission.check(_request(cap.id))
    assert decision.denied
    assert decision.reason_code == "denied_write_requires_approval"


def test_write_allowed_with_bound_approval(permission, registry):
    cap = _caps(registry, risk="write")[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest,
                        channel="user_ui_explicit")
    decision = permission.check(_request(
        cap.id, approvals=[approval], digest=digest,
        consent=[_consent_scope_for(cap)]))
    assert decision.allowed, decision.reason_code
    assert decision.reason_code == "allowed_approved_write"


def test_approval_for_different_action_does_not_transfer(permission, registry):
    cap = _caps(registry, risk="write")[0]
    intended = digest_action(cap.id, {"draft": True})
    approval = Approval(capability_id=cap.id, action_digest=intended)
    # Same capability, different arguments -> different digest -> no authorisation.
    decision = permission.check(_request(
        cap.id, approvals=[approval],
        digest=digest_action(cap.id, {"send": True}),
        consent=[_consent_scope_for(cap)]))
    assert decision.denied
    assert decision.reason_code == "denied_write_requires_approval"


def test_approval_for_different_capability_does_not_transfer(permission, registry):
    writes = _caps(registry, risk="write")
    first, second = writes[0], writes[1]
    digest = digest_action(second.id, {"to": "a"})
    approval = Approval(capability_id=first.id, action_digest=digest)
    decision = permission.check(_request(
        second.id, approvals=[approval], digest=digest,
        consent=[_consent_scope_for(second)]))
    assert decision.denied
    assert decision.reason_code == "denied_write_requires_approval"


@pytest.mark.parametrize("channel", ["system", "model", "auto", "assistant", "router"])
def test_untrusted_approval_channels_rejected(permission, registry, channel):
    cap = _caps(registry, risk="write")[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest, channel=channel)
    decision = permission.check(_request(
        cap.id, approvals=[approval], digest=digest,
        consent=[_consent_scope_for(cap)]))
    assert decision.denied, f"channel {channel!r} must never authorise a write"


def test_capability_not_requested_is_denied(permission, registry):
    cap = _caps(registry, risk="write")[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest)
    decision = permission.check(_request(
        cap.id, approvals=[approval], digest=digest,
        requested={_caps(registry, risk="read")[0].id},
        consent=[_consent_scope_for(cap)]))
    assert decision.denied
    assert decision.reason_code == "denied_not_requested"


def test_untrusted_instruction_blocks_action(permission, registry):
    cap = _caps(registry, risk="write")[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest)
    decision = permission.check(_request(
        cap.id, approvals=[approval], digest=digest, untrusted=True,
        consent=[_consent_scope_for(cap)]))
    assert decision.denied
    assert decision.reason_code == "denied_untrusted_instruction"


def test_unavailable_capability_denied(permission, registry):
    unavailable = [c for c in registry.capabilities if not c.is_available]
    assert unavailable, "registry unexpectedly has no unavailable capabilities"
    cap = unavailable[0]
    decision = permission.check(_request(cap.id))
    assert decision.denied
    assert decision.reason_code == "denied_unavailable_capability"


def test_unknown_capability_denied(permission):
    decision = permission.check(_request("does.not.exist"))
    assert decision.denied
    assert decision.reason_code == "denied_unknown_capability"


def test_destructive_needs_review_and_release_gates(registry, tmp_audit):
    destructive = _caps(registry, risk="destructive")
    assert destructive, "registry has no destructive capabilities to guard"
    cap = destructive[0]
    digest = digest_action(cap.id, {})
    approval = Approval(capability_id=cap.id, action_digest=digest)

    layer = PermissionLayer(registry, audit_path=tmp_audit)  # empty allowlist
    assert layer.check(_request(cap.id, approvals=[approval], digest=digest,
                                consent=[_consent_scope_for(cap)])).reason_code \
        == "denied_destructive_requires_review"

    reviewed = PermissionLayer(registry, audit_path=tmp_audit,
                               destructive_allowlist=[cap.id])
    decision = reviewed.check(_request(cap.id, approvals=[approval], digest=digest,
                                       consent=[_consent_scope_for(cap)],
                                       gates=(False, False)))
    assert decision.denied
    assert decision.reason_code == "denied_release_gate"


def test_consent_required_scope_enforced(permission, registry):
    consent_caps = [c for c in registry.capabilities
                    if c.requires_consent and c.risk == "write"]
    assert consent_caps, "no write capability requires consent; guard is untested"
    cap = consent_caps[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest)
    without = permission.check(_request(cap.id, approvals=[approval], digest=digest))
    assert without.denied
    assert without.reason_code == "denied_missing_consent"
    with_consent = permission.check(_request(
        cap.id, approvals=[approval], digest=digest,
        consent=[_consent_scope_for(cap)]))
    assert with_consent.allowed, with_consent.reason_code


def test_executor_refuses_without_matching_decision(permission, registry):
    cap = _caps(registry, risk="write")[0]
    digest = digest_action(cap.id, {"to": "a"})
    approval = Approval(capability_id=cap.id, action_digest=digest)
    allowed = permission.check(_request(
        cap.id, approvals=[approval], digest=digest,
        consent=[_consent_scope_for(cap)]))
    assert allowed.allowed

    executor = Executor(registry)
    executor.register_binding(cap.id, lambda args: {"sent": True})
    # Wrong digest -> refused even though the decision says "allowed".
    with pytest.raises(PermissionDenied):
        executor.write(cap.id, {"to": "a"}, allowed, digest_action(cap.id, {"to": "b"}))
    # A denial cannot be laundered into an execution.
    denied = permission.check(_request(cap.id))
    with pytest.raises(PermissionDenied):
        executor.write(cap.id, {"to": "a"}, denied, digest)
    # A plain dict can never stand in for a decision object.
    with pytest.raises(PermissionDenied):
        executor.write(cap.id, {"to": "a"}, {"allowed": True}, digest)  # type: ignore[arg-type]
    assert executor.calls == []


def test_dry_run_is_marked_simulated(permission, registry):
    cap = _caps(registry, risk="read")[0]
    decision = permission.check(_request(cap.id, dry_run=True))
    assert decision.allowed and decision.simulated and decision.dry_run


def test_dry_run_does_not_execute_binding(permission, registry):
    cap = _caps(registry, risk="read")[0]
    decision = permission.check(_request(cap.id, dry_run=True))
    calls = []
    executor = Executor(registry)
    executor.register_binding(cap.id, lambda args: calls.append(args) or {"ok": True})
    result = executor.read(cap.id, {}, decision, decision.action_digest)
    assert result.simulated is True
    assert calls == [], "a dry run must never invoke the real binding"


def test_audit_chain_detects_tampering(permission, registry, tmp_audit):
    for cap in _caps(registry, risk="read")[:5]:
        permission.check(_request(cap.id))
    ok, count = permission.verify_audit_chain()
    assert ok and count == 5

    records = [line for line in tmp_audit.read_text().splitlines() if line.strip()]
    tampered = tmp_audit.with_name("tampered.jsonl")
    payload = records[2].replace('"allowed": true', '"allowed": false')
    tampered.write_text("\n".join([records[0], records[1], payload, *records[3:]]) + "\n")
    verified, broken_at = permission.verify_audit_chain(tampered)
    assert verified is False
    assert broken_at == 2, f"expected detection at record 2, got {broken_at}"
