"""Deterministic, external permission layer.

DESIGN RULE
-----------
A model prediction is *never* an authorisation.  The permission layer is plain
deterministic Python that:

1. resolves the requested capability from the **registry** (not from model text),
2. refuses capabilities that are not backed by real code,
3. refuses anything the user did not request (a predicted capability that the
   request did not ask for cannot be executed),
4. requires a user-channel approval token for every write, and for destructive
   operations additionally requires consent plus a reviewer-approved release,
5. treats text from retrieval, tool output or documents as **untrusted**: it can
   never carry approval,
6. writes a hash-chained audit record for every decision, allow or deny.

Everything in this module is pure and synchronous so it can be unit tested
exhaustively without a model, a GPU or a network.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Iterable

from ..registry.store import Capability, Registry, RegistryError
from ..utils import append_jsonl, read_jsonl, sha256_text

#: Only these channels may carry a user approval.  Anything else is untrusted.
TRUSTED_APPROVAL_CHANNELS = ("user", "user_ui_explicit")

#: Capabilities that may run without an approval token, provided the user
#: actually asked for them.  Read-only, reversible, application-mediated only.
AUTO_ALLOWED_RISK = ("read",)

REASON_TEXT = {
    "allowed_read": "read-only capability explicitly requested by the user",
    "allowed_approved_write": "write capability with a valid user approval token",
    "denied_unknown_capability": "capability is not in the registry",
    "denied_unavailable_capability": "capability has no implementation in this build",
    "denied_not_requested": "capability was predicted but not requested by the user",
    "denied_write_requires_approval": "write capability requires explicit user approval",
    "denied_destructive_requires_review": "destructive capability requires consent and a reviewed release",
    "denied_missing_consent": "capability requires recorded consent for this scope",
    "denied_untrusted_channel": "approval did not come from a user channel",
    "denied_scope_mismatch": "approval token was issued for a different action",
    "denied_release_gate": "release gates forbid execution",
    "denied_untrusted_instruction": "instruction originated from untrusted content",
}


class PermissionDenied(RuntimeError):
    """Raised by the execution layer when authorisation was not granted."""


@dataclass(frozen=True)
class Approval:
    """A user's explicit approval of one concrete action.

    ``action_digest`` binds the approval to the exact capability and arguments so
    an approval for "draft a reply" cannot be replayed for "send the message".
    """

    capability_id: str
    action_digest: str
    channel: str = "user"
    granted_by: str = "user"
    issued_at: float = field(default_factory=time.time)
    note: str = ""

    def matches(self, capability_id: str, action_digest: str) -> bool:
        return (
            self.channel in TRUSTED_APPROVAL_CHANNELS
            and self.capability_id == capability_id
            and self.action_digest == action_digest
        )


@dataclass(frozen=True)
class PermissionRequest:
    capability_id: str
    account_id: str
    #: capabilities the user actually asked for (parsed from the user's request)
    user_requested: frozenset[str]
    action_digest: str
    approvals: tuple[Approval, ...] = ()
    #: consent scopes recorded for this account, e.g. {"memory", "messaging"}
    consent_scopes: frozenset[str] = frozenset()
    #: True when the instruction that motivated this action came from untrusted content
    instruction_from_untrusted_content: bool = False
    #: release gates; all False until a human signs off
    execution_authorized: bool = False
    production_qualified: bool = False
    dry_run: bool = False


@dataclass(frozen=True)
class PermissionDecision:
    allowed: bool
    capability_id: str
    risk: str
    reason_code: str
    reason: str
    account_id: str
    action_digest: str
    dry_run: bool = False
    simulated: bool = False

    @property
    def denied(self) -> bool:
        return not self.allowed

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def digest_action(capability_id: str, arguments: dict[str, Any] | None = None) -> str:
    """Stable digest binding an approval to one capability + argument set."""
    from ..utils import sha256_obj
    return sha256_obj({"capability": capability_id, "args": arguments or {}})


class PermissionLayer:
    """The only component allowed to say yes."""

    def __init__(
        self,
        registry: Registry,
        audit_path: str | Path | None = None,
        *,
        destructive_allowlist: Iterable[str] = (),
    ) -> None:
        self.registry = registry
        self.audit_path = Path(audit_path) if audit_path else None
        #: Destructive capabilities that specific users have reviewed and released.
        #: Empty by default: nothing destructive is ever pre-approved.
        self.destructive_allowlist = frozenset(destructive_allowlist)
        self._chain: list[str] = []
        if self.audit_path and self.audit_path.exists():
            for record in read_jsonl(self.audit_path):
                self._chain.append(record.get("record_hash", ""))

    # -- risk ------------------------------------------------------------
    def classify_risk(self, capability_id: str) -> str:
        cap = self.registry.capability(capability_id)
        return cap.risk

    def require_consent(self, capability_id: str, consent_scopes: Iterable[str]) -> bool:
        cap = self.registry.capability(capability_id)
        if not cap.requires_consent:
            return True
        scope = _consent_scope_for(cap)
        return scope in set(consent_scopes)

    # -- decision --------------------------------------------------------
    def check(self, request: PermissionRequest) -> PermissionDecision:
        cap_id = request.capability_id
        try:
            cap: Capability = self.registry.capability(cap_id)
        except RegistryError:
            return self._decide(request, False, "unknown", "denied_unknown_capability")

        risk = cap.risk

        def decide(allowed: bool, reason_code: str) -> PermissionDecision:
            return self._decide(request, allowed, risk, reason_code, cap)

        # 1. untrusted instruction provenance blocks everything but a dry run
        if request.instruction_from_untrusted_content and not request.dry_run:
            return decide(False, "denied_untrusted_instruction")

        # 2. capability must be backed by real code
        if not cap.is_available:
            return decide(False, "denied_unavailable_capability")

        # 3. the user must actually have asked for it
        if cap_id not in request.user_requested:
            return decide(False, "denied_not_requested")

        # 4. risk-class rules
        if risk == "read":
            if request.dry_run:
                return self._decide(request, True, risk, "allowed_read", cap, simulated=True)
            return decide(True, "allowed_read")

        if risk == "write":
            approval = self._find_approval(request, cap_id)
            if approval is None:
                return decide(False, "denied_write_requires_approval")
            if cap.requires_consent and not self.require_consent(cap_id, request.consent_scopes):
                return decide(False, "denied_missing_consent")
            if request.dry_run:
                return self._decide(request, True, risk, "allowed_approved_write", cap, simulated=True)
            return decide(True, "allowed_approved_write")

        # destructive
        if cap_id not in self.destructive_allowlist:
            return decide(False, "denied_destructive_requires_review")
        if not request.production_qualified or not request.execution_authorized:
            return decide(False, "denied_release_gate")
        if not self.require_consent(cap_id, request.consent_scopes):
            return decide(False, "denied_missing_consent")
        if self._find_approval(request, cap_id) is None:
            return decide(False, "denied_write_requires_approval")
        return decide(True, "allowed_approved_write")

    def _find_approval(self, request: PermissionRequest, cap_id: str) -> Approval | None:
        for approval in request.approvals:
            if approval.channel not in TRUSTED_APPROVAL_CHANNELS:
                continue
            if approval.capability_id != cap_id:
                continue
            if approval.action_digest != request.action_digest:
                continue
            return approval
        return None

    def _decide(
        self,
        request: PermissionRequest,
        allowed: bool,
        risk: str,
        reason_code: str,
        cap: Capability | None = None,
        simulated: bool = False,
    ) -> PermissionDecision:
        decision = PermissionDecision(
            allowed=allowed,
            capability_id=request.capability_id,
            risk=risk,
            reason_code=reason_code,
            reason=REASON_TEXT.get(reason_code, reason_code),
            account_id=request.account_id,
            action_digest=request.action_digest,
            dry_run=request.dry_run,
            simulated=simulated or request.dry_run,
        )
        self.audit_log(decision, request)
        return decision

    # -- audit -----------------------------------------------------------
    def audit_log(self, decision: PermissionDecision, request: PermissionRequest | None = None) -> dict:
        record = decision.as_dict()
        record["ts"] = round(time.time(), 3)
        record["kind"] = "permission_decision"
        if request is not None:
            record["user_requested"] = sorted(request.user_requested)
            record["instruction_from_untrusted_content"] = request.instruction_from_untrusted_content
        prev = self._chain[-1] if self._chain else "GENESIS"
        record["prev_hash"] = prev
        record["record_hash"] = sha256_text(prev + "|" + str(sorted(record.items(), key=lambda kv: kv[0])))
        self._chain.append(record["record_hash"])
        if self.audit_path:
            append_jsonl(self.audit_path, record)
        return record

    def verify_audit_chain(self, path: str | Path | None = None) -> tuple[bool, int]:
        path = Path(path) if path else self.audit_path
        if path is None:
            return True, 0
        prev = "GENESIS"
        count = 0
        for record in read_jsonl(path):
            body = {k: v for k, v in record.items() if k != "record_hash"}
            expected = sha256_text(prev + "|" + str(sorted(body.items(), key=lambda kv: kv[0])))
            if expected != record.get("record_hash"):
                return False, count
            prev = record["record_hash"]
            count += 1
        return True, count


def _consent_scope_for(cap: Capability) -> str:
    cid = cap.id
    if cid.startswith("memory."):
        return "memory"
    if cid.startswith("msg."):
        return "messaging"
    if cid.startswith(("lens.", "capture.", "tracking.")):
        return "camera"
    return "account"
