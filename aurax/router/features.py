"""Feature extraction for the CPU routers.

Word n-grams capture the request vocabulary; character n-grams carry the
morphology that matters for Hinglish/Punjabi transliteration and for typos.
Both are combined with TF-IDF and kept deliberately small so the whole router
trains in seconds on CPU and runs in single-digit milliseconds at inference.
"""
from __future__ import annotations

from typing import Any

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion

WORD_FEATURES = dict(
    analyzer="word",
    ngram_range=(1, 2),
    sublinear_tf=True,
    min_df=1,
    strip_accents="unicode",
    lowercase=True,
    token_pattern=r"(?u)\b\w[\w'-]+\b",
)

CHAR_FEATURES = dict(
    analyzer="char_wb",
    ngram_range=(2, 5),
    sublinear_tf=True,
    min_df=1,
    lowercase=True,
)


def build_vectorizer(kind: str = "word+char") -> Any:
    if kind == "word":
        return TfidfVectorizer(**WORD_FEATURES)
    if kind == "char":
        return TfidfVectorizer(**CHAR_FEATURES)
    if kind == "word+char":
        return FeatureUnion(
            [("word", TfidfVectorizer(**WORD_FEATURES)), ("char", TfidfVectorizer(**CHAR_FEATURES))]
        )
    raise ValueError(f"unknown feature kind {kind!r}")


def feature_names(vectorizer: Any) -> list[str]:
    """Flattened feature names, in the same order the model sees them."""
    if hasattr(vectorizer, "get_feature_names_out") and not hasattr(vectorizer, "transformer_list"):
        return list(vectorizer.get_feature_names_out())
    names: list[str] = []
    for name, transformer in vectorizer.transformer_list:
        names.extend(f"{name}:{feat}" for feat in transformer.get_feature_names_out())
    return names


def feature_offsets(vectorizer: Any) -> dict[str, tuple[int, int]]:
    """Map each sub-vectoriser to its column slice in the union."""
    if not hasattr(vectorizer, "transformer_list"):
        return {"all": (0, len(feature_names(vectorizer)))}
    offsets: dict[str, tuple[int, int]] = {}
    start = 0
    for name, transformer in vectorizer.transformer_list:
        size = len(transformer.get_feature_names_out())
        offsets[name] = (start, start + size)
        start += size
    return offsets
