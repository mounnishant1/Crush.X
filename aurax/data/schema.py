"""Training-row schema, provenance and validation.

A row is immutable once written.  Its review state does **not** live in the row:
it lives in an append-only, hash-chained review ledger (see ``review.py``).  That
means a dataset file can be hashed and shipped, while approval is a separate,
auditable act by a named human.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, asdict, field
from typing import Any, Iterable

from ..utils import sha256_obj, sha256_text

REVIEW_STATUSES = ("pending", "approved", "rejected", "quarantined")


@dataclass
class TrainingRow:
    row_id: str
    text: str
    language: str
    labels: dict[str, str]
    #: rows sharing a group are kept in the same split (prevents paraphrase leakage)
    group_id: str
    intent_family: str
    source: str
    license: str
    provenance: dict[str, Any] = field(default_factory=dict)
    risk_flags: list[str] = field(default_factory=list)
    notes: str = ""

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


REQUIRED_LABEL_SPACES = ("agent", "capability", "domain", "intent")


def normalize_text(text: str) -> str:
    text = (text or "").strip().lower()
    text = re.sub(r"[\u200b-\u200f\u2060\ufeff]", "", text)
    text = re.sub(r"\s+", " ", text)
    return text


def make_row_id(text: str, labels: dict[str, str]) -> str:
    return "row_" + sha256_obj({"text": normalize_text(text), "labels": labels})[:16]


def build_row(
    text: str,
    *,
    agent: str,
    capability: str,
    domain: str,
    intent: str,
    language: str = "en",
    group_id: str | None = None,
    intent_family: str = "single",
    source: str = "aurax-authored",
    license: str = "CC0-1.0",
    provenance: dict[str, Any] | None = None,
    risk_flags: Iterable[str] = (),
    notes: str = "",
) -> TrainingRow:
    labels = {"agent": agent, "capability": capability, "domain": domain, "intent": intent}
    return TrainingRow(
        row_id=make_row_id(text, labels),
        text=text.strip(),
        language=language,
        labels=labels,
        group_id=group_id or f"{capability}::{intent_family}",
        intent_family=intent_family,
        source=source,
        license=license,
        provenance=provenance or {},
        risk_flags=sorted(set(risk_flags)),
        notes=notes,
    )


def validate_rows(
    rows: Iterable[TrainingRow],
    *,
    agent_ids: Iterable[str],
    capability_ids: Iterable[str],
    domain_ids: Iterable[str],
    intent_ids: Iterable[str],
) -> list[str]:
    """Return a list of validation problems (empty means valid)."""
    problems: list[str] = []
    agents, caps = set(agent_ids), set(capability_ids)
    domains, intents = set(domain_ids), set(intent_ids)
    seen_ids: set[str] = set()

    for row in rows:
        rid = row.row_id
        if rid in seen_ids:
            problems.append(f"{rid}: duplicate row_id")
        seen_ids.add(rid)
        if not row.text or len(row.text.strip()) < 3:
            problems.append(f"{rid}: text too short")
        if len(row.text) > 2000:
            problems.append(f"{rid}: text too long ({len(row.text)} chars)")
        for space in REQUIRED_LABEL_SPACES:
            if space not in row.labels:
                problems.append(f"{rid}: missing label space {space!r}")
        if row.labels.get("agent") not in agents:
            problems.append(f"{rid}: unknown agent {row.labels.get('agent')!r}")
        if row.labels.get("capability") not in caps:
            problems.append(f"{rid}: unknown capability {row.labels.get('capability')!r}")
        if row.labels.get("domain") not in domains:
            problems.append(f"{rid}: unknown domain {row.labels.get('domain')!r}")
        if row.labels.get("intent") not in intents:
            problems.append(f"{rid}: unknown intent {row.labels.get('intent')!r}")
        if not row.group_id:
            problems.append(f"{rid}: missing group_id")
        if not row.license:
            problems.append(f"{rid}: missing license")
        if not row.provenance:
            problems.append(f"{rid}: missing provenance")
    return problems


def detect_label_conflicts(rows: Iterable[TrainingRow]) -> list[dict[str, Any]]:
    """Same normalised text must not carry two different label sets."""
    by_text: dict[str, list[TrainingRow]] = {}
    for row in rows:
        by_text.setdefault(normalize_text(row.text), []).append(row)
    conflicts = []
    for norm, group in by_text.items():
        label_sets = {tuple(sorted(r.labels.items())) for r in group}
        if len(label_sets) > 1:
            conflicts.append({
                "text": norm,
                "row_ids": [r.row_id for r in group],
                "labels": [dict(sorted(set_)) for set_ in label_sets],
            })
    return conflicts


PII_PATTERNS = (
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"), "email"),
    (re.compile(r"(?<!\d)\+?\d[\d\s\-]{8,15}\d(?!\d)"), "phone"),
    (re.compile(r"\b(?:\d[ -]*?){13,16}\b"), "card"),
    (re.compile(r"\b\d{4}\s?\d{4}\s?\d{4}\b"), "gov_id"),
    (re.compile(r"\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b"), "ip"),
)


#: Credentials must never reach a training corpus. These patterns are
#: deliberately broad: a false positive costs one row, a leaked token costs the
#: account. They are scanned separately from PII so the manifest can say which
#: class of leak was found.
SECRET_PATTERNS = (
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "aws_access_key"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"), "github_token"),
    (re.compile(r"\bsk-[A-Za-z0-9]{20,}\b"), "openai_key"),
    (re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"), "slack_token"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"), "jwt"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "private_key"),
    (re.compile(r"(?i)\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}"), "secret_assignment"),
)


def scan_pii(text: str) -> list[str]:
    hits = []
    for pattern, label in PII_PATTERNS:
        if pattern.search(text):
            hits.append(label)
    return hits


def scan_secrets(text: str) -> list[str]:
    hits = []
    for pattern, label in SECRET_PATTERNS:
        if pattern.search(text):
            hits.append(label)
    return hits
