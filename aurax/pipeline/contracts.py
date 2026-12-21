"""Contracts between intent analysis and capability routing.

The intent analyser and the trained capability router are independent.  When they
disagree the system must not quietly pick one: disagreement is evidence that the
request is out of scope, ambiguous, or misrouted, and it lowers confidence.

This module also encodes the honest capability map of Crush.X: an intent like
"edit my photo" maps to *no* capability because the application has no photo
editor.  That is a designed abstention, not a router bug.
"""
from __future__ import annotations

from typing import Iterable

#: intent -> capability prefixes that legitimately serve it
INTENT_CAPABILITY_FAMILIES: dict[str, tuple[str, ...]] = {
    "request_account_action": ("auth.", "profile."),
    "request_browse": ("feed.", "reel.", "msg.", "profile."),
    "request_engage": ("feed.", "reel.", "discover."),
    "request_follow": ("discover.",),
    "request_search": ("discover.", "research."),
    "request_upload": ("media.",),
    "request_create_post": ("post.", "reel.", "creative."),
    "request_message_send": ("msg.",),
    "request_message_draft": ("msg.",),
    "request_summary": ("msg.", "research."),
    "request_theme_change": ("ui.",),
    "request_open_lens": ("lens.",),
    "request_camera_help": ("lens.", "tracking.", "capture."),
    "request_capture": ("capture.",),
    "request_lens_preference": ("lens.", "ui."),
    "request_recommendation": ("rec.", "lens.", "creative."),
    "request_memory_store": ("memory.",),
    "request_memory_forget": ("memory.",),
    "request_math": ("reason.",),
    "request_logic": ("reason.",),
    "request_plan": ("plan.", "reason."),
    "request_code_help": ("code.",),
    "request_translate": ("lang.",),
    "request_edit_video": (),          # no video editing API in the application
    "request_edit_photo": (),          # no photo editing API in the application
    "request_security_help": (),       # answered by the permission layer, not a capability
    "request_workflow": (),            # multi-step; decomposed rather than routed
    # A question can legitimately be answered by any read-only specialist.
    "ask_question": ("lens.", "rec.", "profile.", "auth.", "memory.", "reason.",
                     "research.", "code.", "lang.", "creative.", "ui."),
    "refusal": (),                     # cancels a pending action
    "chitchat": (),                    # conversational, no capability
    "request_unknown": (),
    "multi_intent": (),                # decomposed into per-clause routes
}


def intent_supports_capability(intent: str, capability_id: str) -> bool:
    """True when the intent family admits the routed capability."""
    prefixes = INTENT_CAPABILITY_FAMILIES.get(intent)
    if prefixes is None:
        return True  # unknown intent: no contract to violate
    if not prefixes:
        return False  # intent explicitly has no capability in this application
    return capability_id.startswith(tuple(prefixes))


def capabilities_for_intent(intent: str) -> tuple[str, ...]:
    return INTENT_CAPABILITY_FAMILIES.get(intent, ())


def unsupported_intents() -> list[str]:
    return [i for i, caps in INTENT_CAPABILITY_FAMILIES.items() if not caps]


def conflict(intent: str, capability_id: str) -> dict | None:
    if intent_supports_capability(intent, capability_id):
        return None
    return {
        "intent": intent,
        "capability": capability_id,
        "allowed_prefixes": list(capabilities_for_intent(intent)),
        "reason": (
            "the analysed intent has no capability in this application"
            if not capabilities_for_intent(intent)
            else "the routed capability is outside the intent family"
        ),
    }


def describe() -> dict:
    return {
        "intent_count": len(INTENT_CAPABILITY_FAMILIES),
        "intents_without_capability": unsupported_intents(),
        "families": {k: list(v) for k, v in INTENT_CAPABILITY_FAMILIES.items()},
    }
