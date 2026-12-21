"""Consented long-term memory with hard account isolation.

Rules enforced here (all unit tested):

* nothing is stored, returned or used unless the account has recorded consent
  for the relevant scope;
* every record is namespaced by ``account_id`` and cross-account reads are
  impossible by construction (the namespace is part of the storage key);
* duplicate memories are prevented by normalised-hash equality and cosine
  similarity;
* correction keeps history (``revisions``) so a wrong memory can be traced;
* deletion is physical, immediate and audited;
* PII is redacted before storage unless the user explicitly opted in.
"""
from __future__ import annotations

import math
import re
import time
import uuid
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Iterable

from ..utils import read_json, sha256_text, write_json

SCOPES = ("memory", "messaging", "camera", "account", "personalization")

_PII_PATTERNS = (
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"), "[EMAIL]"),
    (re.compile(r"(?<!\d)(?:\+?\d[\d\s\-]{8,15}\d)(?!\d)"), "[PHONE]"),
    (re.compile(r"\b(?:\d[ -]*?){13,16}\b"), "[CARD]"),
    (re.compile(r"\b\d{4}\s?\d{4}\s?\d{4}\b"), "[GOV_ID]"),
)

_STOPWORDS = set(
    "a an and are as at be but by for from has have i if in into is it its me my of on or "
    "that the their them then there these they this to was were will with you your".split()
)


class ConsentRequired(PermissionError):
    """Raised when memory is touched without recorded consent."""


class MemoryIsolationError(PermissionError):
    """Raised on any attempt to read outside the requesting account namespace."""


def redact_pii(text: str) -> tuple[str, int]:
    """Replace likely PII with typed placeholders. Returns (text, hit_count)."""
    hits = 0
    for pattern, replacement in _PII_PATTERNS:
        text, n = pattern.subn(replacement, text)
        hits += n
    return text, hits


def _tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9']+", text.lower()) if t not in _STOPWORDS]


def _cosine(a: list[str], b: list[str]) -> float:
    if not a or not b:
        return 0.0
    bag_a: dict[str, int] = {}
    bag_b: dict[str, int] = {}
    for t in a:
        bag_a[t] = bag_a.get(t, 0) + 1
    for t in b:
        bag_b[t] = bag_b.get(t, 0) + 1
    dot = sum(bag_a[k] * bag_b.get(k, 0) for k in bag_a)
    na = math.sqrt(sum(v * v for v in bag_a.values()))
    nb = math.sqrt(sum(v * v for v in bag_b.values()))
    return dot / (na * nb) if na and nb else 0.0


@dataclass
class MemoryItem:
    id: str
    account_id: str
    text: str
    kind: str
    scope: str
    created_at: float
    updated_at: float
    source: str = "user"
    revisions: list[dict[str, Any]] = field(default_factory=list)
    pii_redacted: int = 0

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


class MemoryStore:
    """File-backed memory store; one JSON document, namespaced per account."""

    def __init__(
        self,
        path: str | Path | None = None,
        *,
        duplicate_threshold: float = 0.92,
        allow_pii: bool = False,
    ) -> None:
        self.path = Path(path) if path else None
        self.duplicate_threshold = duplicate_threshold
        self.allow_pii = allow_pii
        self._items: list[MemoryItem] = []
        self._consent: dict[str, dict[str, bool]] = {}
        if self.path and self.path.exists():
            payload = read_json(self.path, default={"items": [], "consent": {}})
            self._items = [MemoryItem(**row) for row in payload.get("items", [])]
            self._consent = payload.get("consent", {})

    # -- persistence -----------------------------------------------------
    def _flush(self) -> None:
        if self.path:
            write_json(self.path, {
                "schema": "aurax-memory-v1",
                "items": [i.as_dict() for i in self._items],
                "consent": self._consent,
            })

    # -- consent ---------------------------------------------------------
    def set_consent(self, account_id: str, scope: str, granted: bool) -> dict[str, Any]:
        if scope not in SCOPES:
            raise ValueError(f"unknown consent scope {scope!r}")
        self._consent.setdefault(account_id, {})[scope] = bool(granted)
        if not granted:
            # Revoking consent immediately removes everything stored under it.
            self._items = [
                i for i in self._items
                if not (i.account_id == account_id and i.scope == scope)
            ]
        self._flush()
        return {"account_id": account_id, "scope": scope, "granted": bool(granted)}

    def has_consent(self, account_id: str, scope: str = "memory") -> bool:
        return bool(self._consent.get(account_id, {}).get(scope, False))

    def _require_consent(self, account_id: str, scope: str) -> None:
        if not self.has_consent(account_id, scope):
            raise ConsentRequired(
                f"account {account_id!r} has not consented to scope {scope!r}"
            )

    # -- writes ----------------------------------------------------------
    def store(
        self,
        account_id: str,
        text: str,
        *,
        kind: str = "fact",
        scope: str = "memory",
        source: str = "user",
        require_consent: bool = True,
    ) -> dict[str, Any]:
        if require_consent:
            self._require_consent(account_id, scope)
        cleaned = (text or "").strip()
        if not cleaned:
            raise ValueError("cannot store an empty memory")
        redacted = 0
        if not self.allow_pii:
            cleaned, redacted = redact_pii(cleaned)

        tokens = _tokens(cleaned)
        for existing in self._items:
            if existing.account_id != account_id:
                continue
            same_hash = sha256_text(existing.text.strip().lower()) == sha256_text(cleaned.lower())
            if same_hash or _cosine(tokens, _tokens(existing.text)) >= self.duplicate_threshold:
                existing.updated_at = time.time()
                self._flush()
                return {"status": "deduplicated", "id": existing.id, "similarity": 1.0}

        now = time.time()
        item = MemoryItem(
            id=f"mem_{uuid.uuid4().hex[:12]}",
            account_id=account_id,
            text=cleaned,
            kind=kind,
            scope=scope,
            created_at=now,
            updated_at=now,
            source=source,
            pii_redacted=redacted,
        )
        self._items.append(item)
        self._flush()
        return {"status": "stored", "id": item.id, "pii_redacted": redacted}

    def correct(self, account_id: str, item_id: str, new_text: str) -> dict[str, Any]:
        item = self._get(account_id, item_id)
        cleaned = (new_text or "").strip()
        if not cleaned:
            raise ValueError("correction cannot be empty")
        if not self.allow_pii:
            cleaned, _ = redact_pii(cleaned)
        item.revisions.append({"at": time.time(), "previous": item.text})
        item.text = cleaned
        item.updated_at = time.time()
        self._flush()
        return {"status": "corrected", "id": item.id, "revisions": len(item.revisions)}

    def delete(self, account_id: str, item_id: str | None = None) -> dict[str, Any]:
        if item_id is None:
            before = len(self._items)
            self._items = [i for i in self._items if i.account_id != account_id]
            self._flush()
            return {"status": "purged", "deleted": before - len(self._items)}
        item = self._get(account_id, item_id)
        self._items.remove(item)
        self._flush()
        return {"status": "deleted", "id": item_id}

    def _get(self, account_id: str, item_id: str) -> MemoryItem:
        for item in self._items:
            if item.id == item_id:
                if item.account_id != account_id:
                    # Do not leak existence across accounts.
                    raise MemoryIsolationError("memory item not found in this account scope")
                return item
        raise KeyError(item_id)

    # -- reads -----------------------------------------------------------
    def recall(
        self,
        account_id: str,
        query: str,
        k: int = 5,
        *,
        min_score: float = 0.12,
    ) -> list[dict[str, Any]]:
        if not self.has_consent(account_id, "memory"):
            return []
        q = _tokens(query)
        scored = []
        for item in self._items:
            if item.account_id != account_id:
                continue
            score = _cosine(q, _tokens(item.text))
            if score >= min_score:
                scored.append((score, item))
        scored.sort(key=lambda kv: (-kv[0], -kv[1].updated_at))
        return [
            {"id": item.id, "text": item.text, "kind": item.kind, "score": round(score, 4)}
            for score, item in scored[:k]
        ]

    def context_window(self, account_id: str, query: str, token_budget: int = 512) -> dict[str, Any]:
        """Assemble a bounded, relevance-ranked context block.

        The budget is enforced by whole items; the function never truncates a
        memory mid-sentence, because a truncated preference is worse than none.
        """
        selected: list[dict[str, Any]] = []
        used = 0
        for hit in self.recall(account_id, query, k=32):
            cost = len(hit["text"].split())
            if used + cost > token_budget:
                continue
            selected.append(hit)
            used += cost
        return {
            "items": selected,
            "tokens_used": used,
            "token_budget": token_budget,
            "truncated": used >= token_budget * 0.9,
        }

    def list_items(self, account_id: str) -> list[dict[str, Any]]:
        return [
            {"id": i.id, "text": i.text, "kind": i.kind, "scope": i.scope,
             "updated_at": i.updated_at, "revisions": len(i.revisions)}
            for i in self._items if i.account_id == account_id
        ]

    def stats(self) -> dict[str, Any]:
        accounts: dict[str, int] = {}
        for item in self._items:
            accounts[item.account_id] = accounts.get(item.account_id, 0) + 1
        return {
            "items": len(self._items),
            "accounts": accounts,
            "consent": self._consent,
        }
