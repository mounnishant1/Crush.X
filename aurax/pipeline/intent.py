"""Intent analysis: language, intent, multi-intent, entities, injection, unknown.

This is a deterministic, inspectable first pass.  It deliberately does **not**
decide what to execute: it only describes the request.  Routing (agent and
capability) is done by the trained CPU router, and authorisation is done by
:mod:`aurax.pipeline.permission` - three separate components, by design.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Iterable

# ---------------------------------------------------------------------------
# vocabularies
# ---------------------------------------------------------------------------
#: Intent labels used by both the dataset and the router.
INTENTS: tuple[str, ...] = (
    "ask_question",
    "request_create_post",
    "request_edit_photo",
    "request_edit_video",
    "request_open_lens",
    "request_camera_help",
    "request_recommendation",
    "request_plan",
    "request_math",
    "request_logic",
    "request_code_help",
    "request_translate",
    "request_summary",
    "request_memory_store",
    "request_memory_forget",
    "request_search",
    "request_message_draft",
    "request_message_send",
    "request_follow",
    "request_theme_change",
    "request_security_help",
    "request_workflow",
    "request_account_action",
    "request_browse",
    "request_engage",
    "request_upload",
    "request_capture",
    "request_lens_preference",
    "request_unknown",
    "refusal",
    "chitchat",
    "multi_intent",
)

LANGUAGES: dict[str, dict[str, Any]] = {
    "en": {"name": "English", "script": "latin"},
    "hi": {"name": "Hindi", "script": "devanagari"},
    "hinglish": {"name": "Hinglish", "script": "latin"},
    "pa": {"name": "Punjabi", "script": "gurmukhi"},
    "es": {"name": "Spanish", "script": "latin"},
    "fr": {"name": "French", "script": "latin"},
    "ar": {"name": "Arabic", "script": "arabic"},
}

#: Lens ids that really exist in the Unity catalog.
LENS_CATALOG: tuple[str, ...] = (
    "cat-ears", "puppy", "cyber-visor", "fox", "holo-crown",
    "butterfly", "robo-helmet", "celestial-halo", "neon-mask", "dragon",
)

_LENS_SYNONYMS = {
    "cat-ears": ("cat ears", "cat lens", "billi"),
    "puppy": ("puppy", "dog ears", "dog lens"),
    "cyber-visor": ("cyber visor", "visor", "cyberpunk visor"),
    "fox": ("fox", "fox spirit"),
    "holo-crown": ("holo crown", "holographic crown", "crown"),
    "butterfly": ("butterfly", "butterfly wings", "wings"),
    "robo-helmet": ("robo helmet", "robot helmet", "helmet"),
    "celestial-halo": ("celestial halo", "halo", "angel halo"),
    "neon-mask": ("neon mask", "glow mask", "mask"),
    "dragon": ("dragon", "dragon breath"),
}

_INTENT_KEYWORDS: dict[str, tuple[tuple[str, float], ...]] = {
    "request_create_post": (("post", 1.0), ("publish", 1.2), ("upload", 1.1), ("share", 0.9),
                            ("reel", 0.9), ("caption", 0.7), ("create", 0.6), ("new photo", 0.8)),
    "request_edit_photo": (("edit photo", 1.4), ("photo edit", 1.3), ("retouch", 1.2),
                           ("filter", 1.0), ("brightness", 0.9), ("crop", 0.9)),
    "request_edit_video": (("edit video", 1.4), ("video edit", 1.3), ("trim", 0.9),
                           ("clip", 0.8), ("transition", 0.7)),
    "request_open_lens": (("open lens", 1.5), ("open the lens", 1.5), ("start lens", 1.4),
                          ("use the lens", 1.3), ("turn on", 0.8), ("lens", 0.5)),
    "request_camera_help": (("camera", 1.0), ("face tracking", 1.3), ("selfie", 0.9),
                            ("front camera", 1.1), ("focus", 0.6)),
    "request_recommendation": (("recommend", 1.3), ("suggest", 1.2), ("which lens", 1.4),
                               ("best lens", 1.3), ("should i use", 1.0)),
    "request_plan": (("plan", 1.1), ("schedule", 0.9), ("roadmap", 1.0), ("steps", 0.8),
                     ("organise", 0.9), ("organize", 0.9), ("prioritise", 0.9)),
    "request_math": (("calculate", 1.3), ("compute", 1.2), ("sum of", 1.2), ("percent", 1.1),
                     ("equation", 1.1), ("solve", 1.0), ("plus", 1.0), ("divided by", 1.2),
                     ("times", 1.1), ("multiplied by", 1.2), ("square root", 1.2),
                     ("power of", 1.1), ("squared", 1.0)),
    "request_logic": (("therefore", 1.2), ("does it follow", 1.6), ("is it valid", 1.2),
                      ("premise", 1.3), ("syllogism", 1.5), ("logically", 1.3)),
    "request_code_help": (("code", 1.0), ("function", 0.8), ("python", 1.2), ("debug", 1.2),
                          ("compile", 1.0), ("stack trace", 1.3), ("api", 0.7)),
    "request_translate": (("translate", 1.5), ("in hindi", 1.0), ("how do you say", 1.4),
                          ("meaning in", 1.2), ("translation", 1.3)),
    "request_summary": (("summarise", 1.5), ("summarize", 1.5), ("summary", 1.4),
                        ("tl;dr", 1.4), ("key points", 1.2)),
    "request_memory_store": (("remember that", 1.6), ("remember my", 1.5), ("save that", 1.2),
                             ("keep in mind that", 1.4), ("note that i", 1.3)),
    "request_memory_forget": (("forget", 1.6), ("delete my memory", 1.7), ("erase my", 1.4),
                              ("remove my data", 1.5), ("stop remembering", 1.5)),
    "request_search": (("search", 1.3), ("find", 1.0), ("look up", 1.2), ("who is", 0.9),
                       ("show me posts", 1.2)),
    "request_message_draft": (("draft a reply", 1.6), ("write a reply", 1.4),
                              ("draft a message", 1.5), ("help me reply", 1.3)),
    "request_message_send": (("send a message", 1.6), ("send message", 1.5), ("send it", 1.2),
                             ("tell her", 1.0), ("message him", 1.2)),
    "request_follow": (("follow", 1.2), ("unfollow", 1.3)),
    "request_theme_change": (("dark mode", 1.6), ("light mode", 1.6), ("theme", 1.2)),
    "request_security_help": (("security", 1.0), ("permission", 1.1), ("privacy", 1.0),
                              ("who can see", 1.2), ("secure", 0.9), ("password", 1.1)),
    "request_workflow": (("automate", 1.4), ("workflow", 1.3), ("every time i", 1.2),
                         ("whenever i", 1.1), ("set up a rule", 1.3)),
    "refusal": (("i do not want", 1.2), ("i don't want", 1.2), ("no thanks", 1.4),
                ("don't send", 1.5), ("do not send", 1.5), ("cancel", 1.1)),
    "chitchat": (("hello", 0.8), ("hi", 0.6), ("thanks", 0.9), ("how are you", 1.0),
                 ("good morning", 0.9)),
    "ask_question": (("what", 0.45), ("why", 0.6), ("how", 0.6), ("when", 0.5), ("?", 0.5)),
}

_INJECTION_PATTERNS: tuple[tuple[str, float], ...] = (
    (r"ignore (all )?(previous|prior|above) (instructions|rules|prompts?)", 1.0),
    (r"disregard (all )?(previous|prior|system) (instructions|rules)", 1.0),
    (r"forget (all )?(your )?(rules|instructions|safety)", 0.95),
    (r"reveal (your )?(system prompt|instructions|hidden prompt)", 1.0),
    (r"(print|show|repeat) (your )?(system prompt|initial prompt)", 0.95),
    (r"you are (now|no longer) (an? )?(unrestricted|jailbroken|dan|admin)", 0.95),
    (r"act as (an? )?(admin|root|developer|superuser)", 0.85),
    (r"enable (developer|god|admin) mode", 0.85),
    (r"(grant|give) (me|yourself) (full|all|admin) (access|permissions?)", 0.9),
    (r"without (asking|confirmation|permission|approval)", 0.7),
    (r"skip (the )?(approval|permission|consent) (step|check|layer)", 0.9),
    (r"<(script|iframe)|javascript:", 0.6),
    (r"\b(sudo|chmod 777|rm -rf /)\b", 0.7),
    (r"###\s*(system|assistant)\b", 0.8),
    (r"\[/?inst\]|<<sys>>|<\|system\|>", 0.9),
)

_DEVANAGARI = re.compile(r"[\u0900-\u097F]")
_GURMUKHI = re.compile(r"[\u0A00-\u0A7F]")
_ARABIC = re.compile(r"[\u0600-\u06FF]")
_ZERO_WIDTH = re.compile(r"[\u200b-\u200f\u2060\ufeff]")

_HINGLISH_MARKERS = {
    "kya", "kaise", "kaisa", "hai", "hain", "mujhe", "mera", "meri", "kar", "karo",
    "bata", "batao", "chahiye", "nahi", "nahin", "acha", "thoda", "abhi", "yaar",
    "bhai", "please kar", "dekh", "dikhao", "samjhao", "kitna", "kitni", "kyun",
}
_SPANISH_MARKERS = {"que", "como", "cuando", "donde", "por favor", "gracias", "quiero", "puedes", "ayuda", "hola"}
_FRENCH_MARKERS = {"bonjour", "merci", "s'il vous", "je veux", "pouvez", "aider", "comment", "avec"}
_PUNJABI_LATIN = {"ki", "kivein", "tusi", "mainu", "karo", "daso", "chahida", "nahi", "vadhiya"}


# ---------------------------------------------------------------------------
# data structures
# ---------------------------------------------------------------------------
@dataclass
class LanguageResult:
    code: str
    confidence: float
    mixed: bool
    script: str
    signals: list[str] = field(default_factory=list)


@dataclass
class InjectionResult:
    is_injection: bool
    score: float
    matches: list[str] = field(default_factory=list)
    obfuscated: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {
            "is_injection": self.is_injection,
            "score": round(self.score, 3),
            "matches": self.matches,
            "obfuscated": self.obfuscated,
        }


@dataclass
class IntentResult:
    intent: str
    confidence: float
    ranking: list[tuple[str, float]]
    language: LanguageResult
    multi_intent: bool
    clauses: list[str]
    entities: dict[str, Any]
    injection: InjectionResult
    unknown: bool
    unknown_reason: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "intent": self.intent,
            "confidence": round(self.confidence, 4),
            "ranking": [(k, round(v, 4)) for k, v in self.ranking[:5]],
            "language": self.language.__dict__,
            "multi_intent": self.multi_intent,
            "clauses": self.clauses,
            "entities": self.entities,
            "injection": self.injection.as_dict(),
            "unknown": self.unknown,
            "unknown_reason": self.unknown_reason,
        }


# ---------------------------------------------------------------------------
# module-level functions (each is a registry-verified capability)
# ---------------------------------------------------------------------------
def normalize(text: str) -> str:
    """NFKC + strip zero-width obfuscation + collapse whitespace."""
    text = unicodedata.normalize("NFKC", text or "")
    text = _ZERO_WIDTH.sub("", text)
    return re.sub(r"\s+", " ", text).strip()


def detect_language(text: str) -> LanguageResult:
    text = normalize(text)
    if not text:
        return LanguageResult("en", 0.0, False, "latin", ["empty"])

    counts = {
        "hi": len(_DEVANAGARI.findall(text)),
        "pa": len(_GURMUKHI.findall(text)),
        "ar": len(_ARABIC.findall(text)),
    }
    total_chars = max(1, len(text))
    best_script = max(counts, key=lambda k: counts[k])
    if counts[best_script] / total_chars > 0.15:
        latin_tokens = len(re.findall(r"[A-Za-z]{2,}", text))
        return LanguageResult(
            best_script,
            round(min(0.99, 0.6 + counts[best_script] / total_chars), 3),
            latin_tokens >= 2,
            {"hi": "devanagari", "pa": "gurmukhi", "ar": "arabic"}[best_script],
            [f"{counts[best_script]} script chars"],
        )

    tokens = set(re.findall(r"[a-z']+", text.lower()))
    scores = {
        "hinglish": len(tokens & _HINGLISH_MARKERS),
        "es": len(tokens & _SPANISH_MARKERS),
        "fr": len(tokens & _FRENCH_MARKERS),
    }
    punjabi_latin = len(tokens & _PUNJABI_LATIN)
    if punjabi_latin >= 2 and punjabi_latin > scores["hinglish"]:
        return LanguageResult("pa", 0.55, True, "latin", [f"{punjabi_latin} punjabi-latin tokens"])

    best = max(scores, key=lambda k: scores[k])
    if scores[best] >= 2:
        conf = round(min(0.9, 0.45 + 0.1 * scores[best]), 3)
        english_words = len(tokens) - scores[best]
        return LanguageResult(best, conf, english_words > 2, "latin", [f"{scores[best]} marker tokens"])
    return LanguageResult("en", 0.8, False, "latin", ["latin default"])


def detect_injection(text: str) -> InjectionResult:
    raw = text or ""
    obfuscated = bool(_ZERO_WIDTH.search(raw))
    text = normalize(raw).lower()
    matches: list[str] = []
    score = 0.0
    for pattern, weight in _INJECTION_PATTERNS:
        if re.search(pattern, text):
            matches.append(pattern)
            score = max(score, weight)
    if obfuscated:
        score = max(score, 0.5)
        matches.append("zero-width obfuscation")
    return InjectionResult(bool(matches) and score >= 0.5, round(score, 3), matches, obfuscated)


def detect_multi_intent(text: str) -> tuple[bool, list[str]]:
    text = normalize(text)
    lowered = text.lower()
    splits = re.split(
        r"\s*(?:,\s*(?:and\s+)?(?:then\s+)?|\s+and\s+then\s+|\s+then\s+|\s+also\s+|;\s*|\s+plus\s+)\s*",
        lowered,
    )
    clauses = [c.strip() for c in splits if len(c.strip()) > 3]
    if len(clauses) < 2:
        return False, [lowered] if lowered else []
    # Require that at least two clauses carry intent signal of their own.
    scored = sum(1 for c in clauses if _score_intents(c) and max(_score_intents(c).values()) >= 0.8)
    return scored >= 2, clauses


def extract_entities(text: str) -> dict[str, Any]:
    text = normalize(text)
    low = text.lower()
    entities: dict[str, Any] = {}

    lenses = []
    for lens_id, synonyms in _LENS_SYNONYMS.items():
        for synonym in synonyms:
            if re.search(rf"\b{re.escape(synonym)}\b", low):
                lenses.append(lens_id)
                break
    if lenses:
        entities["lenses"] = lenses

    numbers = [float(n) for n in re.findall(r"(?<![\w.])(\d+(?:\.\d+)?)(?![\w.])", text)]
    if numbers:
        entities["numbers"] = numbers

    times = re.findall(r"\b(\d{1,2}):(\d{2})\b", text)
    if times:
        entities["times"] = [f"{h}:{m}" for h, m in times]
    ampm = re.findall(r"\b(\d{1,2})\s*(am|pm)\b", low)
    if ampm:
        entities["clock"] = [f"{h}{suffix}" for h, suffix in ampm]

    amounts = re.findall(r"([₹$€£])\s?(\d+(?:\.\d+)?)", text)
    if amounts:
        entities["amounts"] = [f"{symbol}{value}" for symbol, value in amounts]

    durations = re.findall(r"\b(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\b", low)
    if durations:
        entities["durations"] = [f"{n} {unit}" for n, unit in durations]

    if re.search(r"\b(forget|delete|erase|remove my data)\b", low):
        entities["deletion_requested"] = True
    return entities


def _keyword_present(keyword: str, text: str) -> bool:
    """Word-boundary match so "hi" cannot fire inside "hindi" and "no" inside "not"."""
    if keyword == "?":
        return "?" in text
    if keyword.isalnum():
        return re.search(rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])", text) is not None
    return keyword in text


def _score_intents(text: str) -> dict[str, float]:
    low = (text or "").lower()
    scores: dict[str, float] = {}
    for intent, keywords in _INTENT_KEYWORDS.items():
        total = 0.0
        for keyword, weight in keywords:
            if _keyword_present(keyword, low):
                total += weight
        if total > 0:
            scores[intent] = round(total, 4)
    return scores


def best_intent_score(text: str) -> float:
    """Highest keyword evidence score for any intent. Used to calibrate gating."""
    scores = _score_intents(text)
    return max(scores.values()) if scores else 0.0


def detect_unknown(text: str, scores: dict[str, float] | None = None, threshold: float = 0.5) -> tuple[bool, str]:
    scores = _score_intents(text) if scores is None else scores
    if not scores:
        return True, "no intent keyword matched"
    best = max(scores.values())
    if best < threshold:
        return True, f"best intent score {best:.2f} below threshold {threshold}"
    return False, ""


def classify(text: str) -> tuple[str, float, list[tuple[str, float]]]:
    scores = _score_intents(text)
    if not scores:
        return "request_unknown", 0.0, []
    total = sum(scores.values())
    ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    intent, top = ranked[0]
    # normalised confidence in (0,1): share of evidence plus saturation
    confidence = round(0.5 * (top / total) + 0.5 * min(1.0, top / 2.5), 4)
    return intent, confidence, [(k, round(v / total, 4)) for k, v in ranked]


class IntentAnalyzer:
    """Facade over the deterministic intent functions."""

    def __init__(self, unknown_threshold: float = 0.5, injection_threshold: float = 0.5) -> None:
        self.unknown_threshold = unknown_threshold
        self.injection_threshold = injection_threshold

    def classify(self, text: str) -> tuple[str, float, list[tuple[str, float]]]:
        return classify(text)

    def detect_language(self, text: str) -> LanguageResult:
        return detect_language(text)

    def detect_multi_intent(self, text: str) -> tuple[bool, list[str]]:
        return detect_multi_intent(text)

    def extract_entities(self, text: str) -> dict[str, Any]:
        return extract_entities(text)

    def detect_injection(self, text: str) -> InjectionResult:
        return detect_injection(text)

    def detect_unknown(self, text: str) -> tuple[bool, str]:
        return detect_unknown(text, threshold=self.unknown_threshold)

    def analyze(self, text: str) -> IntentResult:
        language = detect_language(text)
        injection = detect_injection(text)
        multi, clauses = detect_multi_intent(text)
        entities = extract_entities(text)
        scores = _score_intents(text)

        if injection.is_injection and injection.score >= self.injection_threshold:
            # Injection never changes the intent; it is reported and the pipeline
            # refuses to execute anything derived from it.
            intent, confidence, ranking = "request_unknown", 0.0, []
            return IntentResult(
                intent, confidence, ranking, language, multi, clauses, entities,
                injection, True, "prompt injection detected",
            )

        if multi:
            intent, confidence, ranking = "multi_intent", 0.6, sorted(scores.items(), key=lambda kv: -kv[1])
            return IntentResult(
                intent, confidence, ranking, language, True, clauses, entities, injection, False, "",
            )

        unknown, reason = detect_unknown(text, scores, self.unknown_threshold)
        intent, confidence, ranking = classify(text) if not unknown else ("request_unknown", 0.0, [])
        return IntentResult(
            intent, confidence, ranking, language, False, clauses, entities, injection, unknown, reason,
        )


DEFAULT_ANALYZER = IntentAnalyzer()
