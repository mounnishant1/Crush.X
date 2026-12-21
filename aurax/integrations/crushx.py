"""Crush.X application integration layer.

AURA-X is not a separate chatbot: this module is the seam between the assistant
and the two surfaces that really exist in this repository.

* **Web application** (``index.html``): Cognito auth, feed, discover, create and
  upload (``POST /media/upload-url`` -> presigned S3 PUT), reels, messages,
  profile, theme.
* **Unity lens engine** (``UnityProjects/CrushXLensEngine``): ten AR lenses, face
  tracking, capture, favourites and usage ranking.

Everything here is bound to those surfaces. Features the application does not
have (photo editing, video editing, avatars) are listed as *gaps* and are never
offered to the user.
"""
from __future__ import annotations

import re
from typing import Any, Iterable

from ..pipeline.reasoning import summarize
from ..registry.store import Registry

# ---------------------------------------------------------------------------
# The real lens catalog, mirroring
# UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs
# ---------------------------------------------------------------------------
LENSES: tuple[dict[str, Any], ...] = (
    {"id": "cat-ears", "name": "Animated Cat", "category": "Animals", "animated": True},
    {"id": "puppy", "name": "Playful Puppy", "category": "Animals", "animated": True},
    {"id": "cyber-visor", "name": "Cyber Visor", "category": "SciFi", "animated": False},
    {"id": "fox", "name": "Fox Spirit", "category": "Animals", "animated": False},
    {"id": "holo-crown", "name": "Holographic Crown", "category": "Fantasy", "animated": False},
    {"id": "butterfly", "name": "Butterfly Wings", "category": "Beauty", "animated": False},
    {"id": "robo-helmet", "name": "Robo Helmet", "category": "SciFi", "animated": True},
    {"id": "celestial-halo", "name": "Celestial Halo", "category": "Aesthetic", "animated": False},
    {"id": "neon-mask", "name": "Neon Glow Mask", "category": "SciFi", "animated": False},
    {"id": "dragon", "name": "Dragon Breath", "category": "Fantasy", "animated": True},
)

LENS_CATEGORIES = sorted({lens["category"] for lens in LENSES})

#: Web application feature areas -> capabilities they can actually service.
APP_FEATURES: dict[str, tuple[str, ...]] = {
    "auth": ("auth.signup", "auth.signin", "auth.confirm", "auth.logout"),
    "profile": ("profile.read", "profile.update"),
    "feed": ("feed.read", "feed.comment", "feed.like"),
    "discover": ("discover.search", "discover.follow"),
    "create_upload": ("media.select_file", "media.request_upload_url",
                      "media.upload_object", "post.compose_caption", "post.publish"),
    "reels": ("reel.watch", "reel.create", "reel.react"),
    "messages": ("msg.read", "msg.send", "msg.draft_reply", "msg.summarize_thread"),
    "theme": ("ui.toggle_theme",),
    "lens_engine": ("lens.open", "lens.close", "lens.switch", "tracking.start_face",
                    "tracking.stop_face", "capture.save_photo", "capture.discard",
                    "lens.favorite", "lens.rank", "lens.record_usage", "lens.reset_prefs"),
}

#: Features users ask for that this application genuinely does not implement.
CAPABILITY_GAPS: dict[str, str] = {
    "photo_editing": "Crush.X can capture with a lens but has no photo editor (no crop, "
                     "filter, retouch or background removal).",
    "video_editing": "Crush.X can publish a reel but cannot trim, cut or transition a clip.",
    "avatar": "There is no avatar runtime or avatar conversation surface.",
    "payments": "There is no payment surface in the application.",
    "device_control": "The application does not control device settings.",
}


# ---------------------------------------------------------------------------
# capability surface
# ---------------------------------------------------------------------------
def app_capability_ids() -> list[str]:
    out: list[str] = []
    for caps in APP_FEATURES.values():
        out.extend(caps)
    return sorted(set(out))


def verify_app_surface(registry: Registry) -> dict[str, Any]:
    """Check that every capability claimed for the app exists in the registry."""
    missing = [cap for cap in app_capability_ids() if not registry.has_capability(cap)]
    statuses: dict[str, int] = {}
    for cap_id in app_capability_ids():
        if cap_id in missing:
            continue
        status = registry.capability(cap_id).status
        statuses[status] = statuses.get(status, 0) + 1
    return {
        "features": len(APP_FEATURES),
        "capabilities": len(app_capability_ids()),
        "missing_from_registry": missing,
        "status_breakdown": statuses,
        "gaps": CAPABILITY_GAPS,
    }


def features_for_capability(capability_id: str) -> list[str]:
    return [name for name, caps in APP_FEATURES.items() if capability_id in caps]


# ---------------------------------------------------------------------------
# messaging helpers (local, no network)
# ---------------------------------------------------------------------------
_TONE_OPENERS = {
    "friendly": ["Hey!", "Hi!", "Hello!"],
    "warm": ["Hey you,", "Hi there,", "Hello,"],
    "formal": ["Hello,", "Good day,"],
    "brief": ["", "Ok -", "Noted -"],
}

_TONE_CLOSERS = {
    "friendly": ["Talk soon!", "Catch you later.", "Sounds good?"],
    "warm": ["Hope your day is good.", "Thinking of you.", "Take care!"],
    "formal": ["Kind regards.", "Thank you.", "Best regards."],
    "brief": ["Ok?", "Fine?", "Confirm?"],
}


def draft_reply(thread: str, tone: str = "friendly", max_words: int = 60) -> dict[str, Any]:
    """Draft a reply to a thread without sending it.

    This is template-based and says so: the production system is expected to use
    the fine-tuned adapter for this capability, and the interface is identical.
    """
    tone = tone if tone in _TONE_OPENERS else "friendly"
    text = (thread or "").strip()
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    last = sentences[-1] if sentences else ""
    question = last.endswith("?")
    summarised = summarize(last or text, 1).value if (last or text) else None
    core = summarised["summary"] if summarised and summarised.get("summary") else text[:160]

    parts = [_TONE_OPENERS[tone][0]]
    if question:
        parts.append("Good question - ")
    parts.append(core.rstrip("."))
    parts.append(".")
    parts.append(_TONE_CLOSERS[tone][0])
    draft = re.sub(r"\s+", " ", " ".join(p for p in parts if p)).strip()
    words = draft.split()
    if len(words) > max_words:
        draft = " ".join(words[:max_words]) + "..."
    return {
        "draft": draft,
        "tone": tone,
        "method": "template_v1",
        "requires_approval_to_send": True,
        "sent": False,
    }


def summarize_thread(thread: str, max_sentences: int = 3) -> dict[str, Any]:
    result = summarize(thread or "", max_sentences)
    return {
        "summary": (result.value or {}).get("summary", "") if result.ok else "",
        "sentences_used": (result.value or {}).get("sentences", []) if result.ok else [],
        "method": "extractive_v1",
        "ok": result.ok,
        "detail": result.detail,
    }


# ---------------------------------------------------------------------------
# captions and lens recommendations
# ---------------------------------------------------------------------------
_CAPTION_TEMPLATES = {
    "warm": ["Golden hour and good company.", "Soft light, slower days.",
             "Some moments just glow."],
    "playful": ["Caught in 4K and loving it.", "No thoughts, just vibes.",
                "POV: the lens did all the work."],
    "minimal": ["Light.", "Quiet frame.", "Just this."],
    "cinematic": ["Between takes.", "Wide frame, small moment.", "A scene worth keeping."],
}


def caption_suggestions(topic: str, tone: str = "warm", limit: int = 3) -> dict[str, Any]:
    """Caption options for the create screen. Respects the app's 100 MB media rule
    indirectly by being text-only: no media is inspected or uploaded here."""
    tone = tone if tone in _CAPTION_TEMPLATES else "warm"
    base = _CAPTION_TEMPLATES[tone][:limit]
    topic = re.sub(
        r"^(?:please\s+)?(?:write|draft|suggest|give me|help me write)\s+(?:a|an|some)?\s*"
        r"(?:caption|text)\s*(?:for|about)?\s*", "", (topic or "").strip(), flags=re.I).strip()
    topic = re.sub(r"^(?:my|this|the)\s+", "", topic, flags=re.I).strip(" .?!")
    captions = [f"{c} #{topic.replace(' ', '')}" if topic and i == 0 else c
                for i, c in enumerate(base)]
    return {"captions": captions, "tone": tone, "method": "template_v1"}


def lens_recommendations(
    favorites: Iterable[str] = (),
    usage: dict[str, int] | None = None,
    category: str | None = None,
    limit: int = 3,
) -> dict[str, Any]:
    """Rank the ten real lenses; never recommends a lens that does not exist."""
    usage = usage or {}
    favorites = set(favorites)
    scored = []
    for lens in LENSES:
        score = 3.0 * (lens["id"] in favorites) + 0.2 * usage.get(lens["id"], 0)
        if category and lens["category"].lower() == category.lower():
            score += 2.0
        scored.append((score, lens))
    scored.sort(key=lambda kv: (-kv[0], kv[1]["id"]))
    out = []
    for score, lens in scored[:limit]:
        reason = []
        if lens["id"] in favorites:
            reason.append("favourite")
        if usage.get(lens["id"]):
            reason.append(f"used {usage[lens['id']]}x")
        if category:
            reason.append(f"{lens['category']} match")
        out.append({
            "lens": lens["id"],
            "name": lens["name"],
            "category": lens["category"],
            "score": round(score, 3),
            "reason": ", ".join(reason) or "not used yet",
        })
    return {"recommendations": out, "catalog_size": len(LENSES)}


def supported_user_intents() -> dict[str, Any]:
    """What the assistant may offer the user — derived from the registry, not prose."""
    return {
        "features": {name: list(caps) for name, caps in APP_FEATURES.items()},
        "lens_count": len(LENSES),
        "lens_categories": LENS_CATEGORIES,
        "gaps": CAPABILITY_GAPS,
    }
