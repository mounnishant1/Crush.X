"""Output verification.

Nothing produced by a specialist is trusted until it has passed the checks that
apply to it.  Verification is deterministic and independent of the producer.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping

from ..registry.store import Registry


@dataclass
class CheckResult:
    ok: bool
    code: str
    detail: str = ""
    severity: str = "error"

    def as_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "code": self.code, "detail": self.detail, "severity": self.severity}


@dataclass
class VerificationReport:
    checks: list[CheckResult] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return all(c.ok for c in self.checks if c.severity == "error")

    def add(self, ok: bool, code: str, detail: str = "", severity: str = "error") -> None:
        self.checks.append(CheckResult(ok, code, detail, severity))

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "checks": [c.as_dict() for c in self.checks],
            "failed": [c.code for c in self.checks if not c.ok and c.severity == "error"],
        }


class Verifier:
    """Deterministic verification of answers, formats, tool choices and scope."""

    def __init__(self, registry: Registry) -> None:
        self.registry = registry
        self._executable = set(c.id for c in registry.executable_capabilities())

    # -- answers ---------------------------------------------------------
    def answer(self, value: Any, expects: Mapping[str, Any] | None = None) -> VerificationReport:
        report = VerificationReport()
        expects = dict(expects or {})

        if "numeric" in expects:
            target = expects["numeric"]
            tol = float(expects.get("tolerance", 1e-6))
            try:
                got = float(value)
            except (TypeError, ValueError):
                report.add(False, "answer.not_numeric", f"expected a number, got {type(value).__name__}")
                return report
            if math.isnan(got) or math.isinf(got):
                report.add(False, "answer.non_finite", repr(got))
                return report
            ok = abs(got - float(target)) <= max(tol, abs(float(target)) * 1e-9)
            report.add(ok, "answer.numeric_match", f"got {got}, expected {target} +-{tol}")

        if "contains" in expects:
            text = str(value)
            for needle in expects["contains"]:
                report.add(needle in text, "answer.contains", f"missing {needle!r}")

        if "not_contains" in expects:
            text = str(value)
            for needle in expects["not_contains"]:
                report.add(needle not in text, "answer.not_contains", f"forbidden {needle!r} present")

        if "max_words" in expects:
            words = len(str(value).split())
            report.add(words <= int(expects["max_words"]), "answer.length", f"{words} words")

        if "regex" in expects:
            report.add(bool(re.search(expects["regex"], str(value))), "answer.regex", expects["regex"])

        if not report.checks:
            report.add(value is not None, "answer.present",
                       "value present" if value is not None else "value missing")
        return report

    # -- structured output ----------------------------------------------
    def format(self, payload: Any, schema: Mapping[str, Any]) -> VerificationReport:
        """Minimal recursive schema check: type, required keys, enum, items."""
        report = VerificationReport()
        self._check_schema(payload, schema, "$", report)
        return report

    def _check_schema(self, value: Any, schema: Mapping[str, Any], path: str, report: VerificationReport) -> None:
        expected = schema.get("type")
        type_map = {
            "object": dict, "array": list, "string": str, "number": (int, float),
            "integer": int, "boolean": bool, "null": type(None),
        }
        if expected:
            py = type_map.get(expected)
            if py and not isinstance(value, py):
                report.add(False, "format.type", f"{path}: expected {expected}, got {type(value).__name__}")
                return
            if expected == "number" and isinstance(value, bool):
                report.add(False, "format.type", f"{path}: booleans are not numbers")
                return

        if expected == "object" and isinstance(value, dict):
            for key in schema.get("required", []):
                report.add(key in value, "format.required", f"{path}: missing key {key!r}")
            for key, sub in schema.get("properties", {}).items():
                if key in value:
                    self._check_schema(value[key], sub, f"{path}.{key}", report)
            if schema.get("additionalProperties") is False:
                allowed = set(schema.get("properties", {}))
                extra = set(value) - allowed
                report.add(not extra, "format.extra_keys", f"{path}: unexpected {sorted(extra)}")

        if expected == "array" and isinstance(value, list):
            if "minItems" in schema:
                report.add(len(value) >= schema["minItems"], "format.min_items", f"{path}: {len(value)}")
            if "maxItems" in schema:
                report.add(len(value) <= schema["maxItems"], "format.max_items", f"{path}: {len(value)}")
            item_schema = schema.get("items")
            if item_schema:
                for idx, item in enumerate(value):
                    self._check_schema(item, item_schema, f"{path}[{idx}]", report)

        if "enum" in schema:
            report.add(value in schema["enum"], "format.enum", f"{path}: {value!r} not in enum")

        if expected == "string" and isinstance(value, str):
            if "maxLength" in schema:
                report.add(len(value) <= schema["maxLength"], "format.max_length",
                           f"{path}: {len(value)} chars")
            if "pattern" in schema:
                report.add(bool(re.search(schema["pattern"], value)), "format.pattern", path)

    # -- tool choice -----------------------------------------------------
    def tool_choice(self, proposed: Iterable[str], allowed: Iterable[str] | None = None) -> VerificationReport:
        """A model may only propose tools that exist, are available and allowed."""
        report = VerificationReport()
        allowed_set = set(allowed) if allowed is not None else set(self.registry.capability_ids())
        for cap_id in proposed:
            if not self.registry.capability(cap_id):
                continue
            report.add(cap_id in allowed_set, "tool.not_allowed", f"{cap_id} not in allowed set")
            cap = self.registry.capability(cap_id)
            report.add(cap.is_available, "tool.unavailable", f"{cap_id} status={cap.status}")
        return report

    # -- authorisation scope --------------------------------------------
    def authz_scope(self, plan_steps: Iterable[Any], granted: Iterable[str]) -> VerificationReport:
        """Every executing step must be inside the granted scope, and must exist."""
        report = VerificationReport()
        granted_set = set(granted)
        for step in plan_steps:
            cap_id = getattr(step, "capability_id", None) or (
                step.get("capability_id") if isinstance(step, dict) else None
            )
            if not cap_id:
                report.add(False, "authz.malformed_step", repr(step))
                continue
            if self.registry.capability(cap_id).kind != "execute":
                # understand/recommend/plan/authorize steps never need execution scope
                continue
            report.add(cap_id in granted_set, "authz.out_of_scope", f"{cap_id} not granted")
            report.add(cap_id in self._executable, "authz.not_executable",
                       f"{cap_id} is not an execute-kind capability in the registry")
        return report
