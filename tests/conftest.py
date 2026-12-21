"""Shared fixtures.

Every fixture here loads the *real* registry, router and pipeline artifacts. If
an artifact is missing the test fails loudly instead of being skipped, because a
silently skipped safety test is worse than no safety test.
"""

from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

import pytest

from aurax.pipeline.memory import MemoryStore
from aurax.pipeline.orchestration import AuraPipeline
from aurax.pipeline.permission import PermissionLayer
from aurax.registry import load as load_registry


@pytest.fixture(scope="session")
def registry():
    return load_registry(strict=True)


@pytest.fixture(scope="session")
def predictor(registry):
    from aurax.router.predictor import RouterPredictor

    p = RouterPredictor(registry)
    p.warmup()
    return p


@pytest.fixture()
def tmp_audit(tmp_path: Path) -> Path:
    return tmp_path / "audit.jsonl"


@pytest.fixture()
def permission(registry, tmp_audit):
    return PermissionLayer(registry, audit_path=tmp_audit)


@pytest.fixture()
def memory(tmp_path: Path):
    return MemoryStore(tmp_path / "memory.json")


@pytest.fixture()
def pipeline(registry, predictor, permission, memory):
    return AuraPipeline(registry, predictor, memory=memory, permission=permission)


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return Path(__file__).resolve().parents[1]


@pytest.fixture()
def workdir():
    path = Path(tempfile.mkdtemp(prefix="aurax-test-"))
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)
