"""Extractive, attributed answers over the knowledge index.

This is deliberately not a language model. It selects the sentences from
retrieved documentation that best overlap the question and returns them with
their citations. That makes it useless for synthesis and excellent for the two
jobs Phase 4 actually needs: **grounded answers with source attribution**, and a
control condition that shows how often the *generative* path drifts from the
documents. If it cannot find a confident source it abstains instead of guessing.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Sequence

from .index import KnowledgeIndex, _tokens

SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")


@dataclass
class GroundedAnswer:
    answered: bool
    text: str
    citations: list[str] = field(default_factory=list)
    confidence: float = 0.0
    reason: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "answered": self.answered,
            "text": self.text,
            "citations": self.citations,
            "confidence": round(self.confidence, 4),
            "reason": self.reason,
        }


def answer_question(question: str, index: KnowledgeIndex, *, k: int = 3,
                    min_score: float = 1.0, max_sentences: int = 3) -> GroundedAnswer:
    search = index.search(question, k=k)
    if search.get("blocked"):
        return GroundedAnswer(False, "", reason=f"blocked:{search['reason']}")
    hits = search["hits"]
    if not hits:
        return GroundedAnswer(False, "", reason="no_documentation_match")
    if hits[0]["score"] < min_score:
        return GroundedAnswer(False, "", reason="low_confidence_match",
                              citations=[hits[0]["citation"]])

    query_terms = set(_tokens(question))
    candidates: list[tuple[float, str, str]] = []
    by_citation = {chunk.citation: chunk for chunk in index.chunks}
    for hit in hits:
        chunk = by_citation.get(hit["citation"])
        if chunk is None:
            continue
        for sentence in SENTENCE.split(chunk.text):
            sentence = sentence.strip().lstrip("#-* ").strip()
            terms = set(_tokens(sentence))
            if len(terms) < 3:
                continue
            overlap = len(terms & query_terms) / max(1, len(query_terms))
            if overlap > 0:
                candidates.append((overlap, sentence, chunk.citation))

    if not candidates:
        return GroundedAnswer(False, "", reason="no_supporting_sentence",
                              citations=[h["citation"] for h in hits])
    candidates.sort(key=lambda item: (-item[0], item[2]))
    chosen: list[tuple[float, str, str]] = []
    seen: set[str] = set()
    for item in candidates:
        if item[1] in seen:
            continue
        seen.add(item[1])
        chosen.append(item)
        if len(chosen) >= max_sentences:
            break

    citations: list[str] = []
    for _, _, citation in chosen:
        if citation not in citations:
            citations.append(citation)
    text = " ".join(sentence for _, sentence, _ in chosen)
    return GroundedAnswer(
        True,
        text,
        citations=citations,
        confidence=round(min(1.0, hits[0]["score"] / 10), 4),
        reason="extractive",
    )


__all__ = ["GroundedAnswer", "answer_question"]
