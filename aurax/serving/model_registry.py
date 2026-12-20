"""Versioned model registry with promotion gates and rollback.

Promotion is a *human* act.  This module can only ever:
  * register an artefact (immutable, hashed, with provenance),
  * move the "active" pointer between already-registered versions,
  * roll back to any previous active version.

It refuses to promote anything that is not ``promotable`` (i.e. trained on
approved data) or whose qualification report does not show every required gate
passing.  ``auto_promote`` is always false.
"""
from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from ..config import DEFAULT_GATES, PATHS
from ..utils import read_json, sha256_obj, write_json


class PromotionRefused(RuntimeError):
    pass


@dataclass
class ModelVersion:
    model_id: str
    kind: str                      # "cpu_router" | "lora_adapter" | "baseline"
    artifact_path: str
    artifact_sha256: str
    dataset_version: str | None
    run_id: str | None
    metrics: dict[str, Any] = field(default_factory=dict)
    promotable: bool = False
    registered_at: float = field(default_factory=time.time)
    notes: str = ""
    gates: dict[str, bool] = field(default_factory=lambda: dict(DEFAULT_GATES))

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


class ModelRegistry:
    def __init__(self, path: str | Path | None = None) -> None:
        self.path = Path(path) if path else PATHS.model_registry
        payload = read_json(self.path, default={
            "schema": "aurax-model-registry-v1",
            "versions": {},
            "active": {},
            "history": [],
            "gates": dict(DEFAULT_GATES),
        })
        self.payload = payload

    # -- persistence -----------------------------------------------------
    def _flush(self) -> None:
        write_json(self.path, self.payload)

    # -- reads -----------------------------------------------------------
    @property
    def gates(self) -> dict[str, bool]:
        return self.payload.setdefault("gates", dict(DEFAULT_GATES))

    def versions(self) -> dict[str, ModelVersion]:
        return {mid: ModelVersion(**v) for mid, v in self.payload.get("versions", {}).items()}

    def active(self, kind: str | None = None) -> dict[str, Any]:
        active = self.payload.get("active", {})
        if kind:
            return {kind: active.get(kind)}
        return active

    def get(self, model_id: str) -> ModelVersion:
        versions = self.payload.get("versions", {})
        if model_id not in versions:
            raise KeyError(model_id)
        return ModelVersion(**versions[model_id])

    # -- writes ----------------------------------------------------------
    def register(
        self,
        model_id: str,
        kind: str,
        artifact_path: str,
        artifact_sha256: str,
        *,
        dataset_version: str | None = None,
        run_id: str | None = None,
        metrics: dict[str, Any] | None = None,
        promotable: bool = False,
        notes: str = "",
    ) -> ModelVersion:
        if model_id in self.payload["versions"]:
            raise PromotionRefused(f"model id {model_id!r} already registered (immutable)")
        version = ModelVersion(
            model_id=model_id, kind=kind, artifact_path=artifact_path,
            artifact_sha256=artifact_sha256, dataset_version=dataset_version,
            run_id=run_id, metrics=metrics or {}, promotable=promotable, notes=notes,
        )
        self.payload["versions"][model_id] = version.as_dict()
        self.payload["history"].append({
            "action": "register", "model_id": model_id, "at": version.registered_at,
            "promotable": promotable,
        })
        self._flush()
        return version

    def promote(self, model_id: str, *, qualification: dict[str, Any] | None = None,
                reviewer: str | None = None) -> dict[str, Any]:
        """Move the active pointer. Requires promotability, gates and a named reviewer."""
        version = self.get(model_id)
        if not version.promotable:
            raise PromotionRefused(
                f"{model_id} is not promotable (trained on unreviewed data)"
            )
        if not reviewer or reviewer in {"auto", "system", "bot"}:
            raise PromotionRefused("promotion requires a named human reviewer")
        if not self.gates.get("production_qualified"):
            raise PromotionRefused(
                "production_qualified is false: promotion is blocked until the "
                "qualification report is signed off (registry/model_registry.json -> gates)"
            )
        if qualification is not None:
            failed = [g for g, ok in qualification.get("gates", {}).items() if not ok]
            if failed:
                raise PromotionRefused(f"unmet qualification gates: {failed}")

        previous = self.payload["active"].get(version.kind)
        self.payload["active"][version.kind] = {
            "model_id": model_id,
            "promoted_at": time.time(),
            "promoted_by": reviewer,
        }
        self.payload["history"].append({
            "action": "promote", "model_id": model_id, "kind": version.kind,
            "previous": previous, "at": time.time(), "reviewer": reviewer,
        })
        self._flush()
        return {"active": self.payload["active"][version.kind], "previous": previous}

    def rollback(self, kind: str, reviewer: str, to_model_id: str | None = None) -> dict[str, Any]:
        """Roll back to a previously active version (or an explicit one)."""
        history = [h for h in self.payload["history"]
                   if h.get("action") == "promote" and h.get("kind") == kind]
        if to_model_id is None:
            if len(history) < 2:
                raise PromotionRefused(f"no previous active version for kind {kind!r}")
            target = history[-2]["model_id"]
        else:
            target = to_model_id
        version = self.get(target)
        previous = self.payload["active"].get(kind)
        self.payload["active"][kind] = {
            "model_id": target, "promoted_at": time.time(),
            "promoted_by": reviewer, "rolled_back": True,
        }
        self.payload["history"].append({
            "action": "rollback", "model_id": target, "kind": kind,
            "previous": previous, "at": time.time(), "reviewer": reviewer,
        })
        self._flush()
        return {"active": self.payload["active"][kind], "rolled_back_from": previous,
                "artifact": version.artifact_path, "sha256": version.artifact_sha256}

    def set_gate(self, gate: str, value: bool, reviewer: str) -> dict[str, Any]:
        if gate not in DEFAULT_GATES:
            raise PromotionRefused(f"unknown gate {gate!r}")
        if not reviewer or reviewer in {"auto", "system", "bot"}:
            raise PromotionRefused("gate changes require a named human reviewer")
        self.gates[gate] = bool(value)
        self.payload["history"].append({
            "action": "set_gate", "gate": gate, "value": bool(value),
            "at": time.time(), "reviewer": reviewer,
        })
        self._flush()
        return dict(self.gates)

    # -- integrity -------------------------------------------------------
    def verify(self) -> dict[str, Any]:
        from ..utils import sha256_file
        problems = []
        for model_id, raw in self.payload.get("versions", {}).items():
            path = PATHS.root / raw["artifact_path"]
            if not path.exists():
                problems.append(f"{model_id}: artifact missing ({raw['artifact_path']})")
                continue
            if sha256_file(path) != raw["artifact_sha256"]:
                problems.append(f"{model_id}: artifact hash mismatch")
        return {
            "ok": not problems,
            "problems": problems,
            "versions": len(self.payload.get("versions", {})),
            "active": self.payload.get("active", {}),
            "gates": self.gates,
            "digest": sha256_obj(self.payload.get("active", {})),
        }
