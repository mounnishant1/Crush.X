"""Version-aware retrieval over repository documentation (Phase 4)."""
from .index import (
    DEFAULT_DOCS,
    Chunk,
    Hit,
    KnowledgeIndex,
    build_default_index,
    chunk_markdown,
)

__all__ = [
    "DEFAULT_DOCS",
    "Chunk",
    "Hit",
    "KnowledgeIndex",
    "build_default_index",
    "chunk_markdown",
]
