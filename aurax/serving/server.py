"""Local AURA-X inference server (standard library only).

Endpoints
    GET  /health              liveness + model provenance + gates
    GET  /v1/models           registered versions and the active one
    POST /v1/route            routing only (no execution, no side effects)
    POST /v1/chat             full pipeline
    POST /v1/chat/stream      same, as Server-Sent Events
    GET  /metrics             counters and latency summary

Safety posture
    * binds 0.0.0.0 so the sandbox preview proxy can reach it;
    * per-IP token bucket rate limit;
    * bounded body size;
    * every execution requires an approval object; the server never fabricates one;
    * no endpoint can mutate the permission gates.
"""
from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

from ..config import DEFAULT_GATES
from ..utils import read_json
from .model_registry import ModelRegistry

MAX_BODY = 64 * 1024


@dataclass
class RateLimiter:
    capacity: int = 30
    refill_per_second: float = 1.0
    buckets: dict[str, tuple[float, float]] = field(default_factory=dict)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def allow(self, key: str) -> bool:
        now = time.time()
        with self.lock:
            tokens, last = self.buckets.get(key, (float(self.capacity), now))
            tokens = min(self.capacity, tokens + (now - last) * self.refill_per_second)
            if tokens < 1.0:
                self.buckets[key] = (tokens, now)
                return False
            self.buckets[key] = (tokens - 1.0, now)
            return True


class Metrics:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.counters: dict[str, int] = {}
        self.latencies: list[float] = []

    def inc(self, key: str) -> None:
        with self.lock:
            self.counters[key] = self.counters.get(key, 0) + 1

    def observe(self, ms: float) -> None:
        with self.lock:
            self.latencies.append(ms)
            if len(self.latencies) > 2000:
                self.latencies = self.latencies[-1000:]

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            values = sorted(self.latencies)
            p50 = values[len(values) // 2] if values else 0.0
            p95 = values[int(len(values) * 0.95)] if values else 0.0
            return {
                "counters": dict(self.counters),
                "requests": len(values),
                "latency_ms": {
                    "p50": round(p50, 2), "p95": round(p95, 2),
                    "max": round(values[-1], 2) if values else 0.0,
                },
            }


class AuraServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], pipeline: Any, predictor: Any,
                 registry: ModelRegistry, *, rate_limit: bool = True) -> None:
        super().__init__(address, AuraHandler)
        self.pipeline = pipeline
        self.predictor = predictor
        self.model_registry = registry
        self.metrics = Metrics()
        self.limiter = RateLimiter() if rate_limit else None


class AuraHandler(BaseHTTPRequestHandler):
    server: AuraServer
    protocol_version = "HTTP/1.1"

    # -- plumbing --------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:  # keep logs tidy
        print(f"[aura] {self.address_string()} {fmt % args}")

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ValueError("request body too large")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw or b"{}")
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid JSON: {exc}") from exc
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        return payload

    def _client(self) -> str:
        return self.headers.get("X-Forwarded-For", self.client_address[0]).split(",")[0].strip()

    def _limited(self) -> bool:
        limiter = self.server.limiter
        if limiter is None:
            return False
        if not limiter.allow(self._client()):
            self._send(429, {"error": "rate_limited", "detail": "too many requests"})
            self.server.metrics.inc("rate_limited")
            return True
        return False

    # -- routes ----------------------------------------------------------
    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/health":
            manifest = getattr(self.server.predictor, "manifest", {}) or {}
            self._send(200, {
                "status": "ok",
                "run_id": getattr(self.server.predictor, "run_id", None),
                "promotable": bool(manifest.get("promotable", False)),
                "gates": self.server.model_registry.gates,
                "dataset": (manifest.get("dataset") or {}).get("version"),
                "server_default_gates": dict(DEFAULT_GATES),
                "time": time.time(),
            })
            return
        if path == "/v1/models":
            registry = self.server.model_registry
            self._send(200, {
                "active": registry.active(),
                "versions": {mid: {"kind": v.kind, "promotable": v.promotable,
                                   "metrics": v.metrics} for mid, v in registry.versions().items()},
                "integrity": registry.verify(),
            })
            return
        if path == "/metrics":
            payload = self.server.metrics.snapshot()
            payload["router_latency"] = getattr(self.server.predictor, "latency_stats", lambda: {})()
            self._send(200, payload)
            return
        if path == "/":
            self._send(200, {"service": "aura-x", "endpoints": ["/health", "/v1/models",
                                                                "/v1/route", "/v1/chat",
                                                                "/v1/chat/stream", "/metrics"]})
            return
        self._send(404, {"error": "not_found", "path": path})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if self._limited():
            return
        try:
            payload = self._read_json()
        except ValueError as exc:
            self._send(400, {"error": "bad_request", "detail": str(exc)})
            return

        started = time.perf_counter()
        if path == "/v1/route":
            text = str(payload.get("text", "")).strip()
            if not text:
                self._send(400, {"error": "bad_request", "detail": "text is required"})
                return
            result = self.server.predictor.route(text)
            self.server.metrics.inc("route")
            elapsed = (time.perf_counter() - started) * 1000
            self.server.metrics.observe(elapsed)
            self._send(200, {"route": result, "elapsed_ms": round(elapsed, 2)})
            return

        if path == "/v1/chat":
            result = self._chat(payload)
            if result is None:
                return
            elapsed = (time.perf_counter() - started) * 1000
            self.server.metrics.observe(elapsed)
            self._send(200, {"response": result, "elapsed_ms": round(elapsed, 2)})
            return

        if path == "/v1/chat/stream":
            self._stream(payload)
            return

        self._send(404, {"error": "not_found", "path": path})

    # -- handlers --------------------------------------------------------
    def _chat(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        from ..pipeline.orchestration import AuraRequest
        from ..pipeline.permission import Approval

        text = str(payload.get("text", "")).strip()
        if not text:
            self._send(400, {"error": "bad_request", "detail": "text is required"})
            return None

        approvals = []
        for raw in payload.get("approvals") or []:
            # Approvals must be supplied by the client (the user). The server never
            # invents one, and it refuses approvals that claim to be automatic.
            if raw.get("channel", "user") not in ("user", "user_ui_explicit"):
                self._send(403, {"error": "untrusted_approval_channel"})
                return None
            approvals.append(Approval(
                capability_id=str(raw.get("capability_id", "")),
                action_digest=str(raw.get("action_digest", "")),
                channel=raw.get("channel", "user"),
                granted_by=raw.get("granted_by", "user"),
                note=raw.get("note", ""),
            ))

        request = AuraRequest(
            text=text,
            account_id=str(payload.get("account_id", "anonymous")),
            approvals=tuple(approvals),
            consent_scopes=frozenset(payload.get("consent_scopes") or []),
            dry_run=bool(payload.get("dry_run", False)),
            instruction_from_untrusted_content=bool(
                payload.get("instruction_from_untrusted_content", False)),
            # Gates are read from the registry, never from the request body.
            execution_authorized=self.server.model_registry.gates.get("execution_authorized", False),
            production_qualified=self.server.model_registry.gates.get("production_qualified", False),
        )
        response = self.server.pipeline.handle(request)
        self.server.metrics.inc(f"chat_{response.status}")
        return response.as_dict()

    def _stream(self, payload: dict[str, Any]) -> None:
        result = self._chat(payload)
        if result is None:
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        for stage in result.get("trace", []):
            chunk = f"event: stage\ndata: {json.dumps(stage, default=str)}\n\n"
            self.wfile.write(chunk.encode("utf-8"))
            self.wfile.flush()
        final = f"event: result\ndata: {json.dumps({k: v for k, v in result.items() if k != 'trace'}, default=str)}\n\n"
        self.wfile.write(final.encode("utf-8"))
        self.wfile.write(b"event: done\ndata: {}\n\n")
        self.wfile.flush()


def serve(host: str = "0.0.0.0", port: int = 8099, run_id: str | None = None,
          audit_path: str | None = None) -> None:
    from ..pipeline.memory import MemoryStore
    from ..pipeline.orchestration import AuraPipeline
    from ..pipeline.permission import PermissionLayer
    from ..registry import load as load_registry
    from ..router.predictor import RouterPredictor

    registry = load_registry(strict=True)
    predictor = RouterPredictor(registry, run_id=run_id)
    predictor.warmup()
    permission = PermissionLayer(registry, audit_path=audit_path)
    pipeline = AuraPipeline(registry, predictor,
                            memory=MemoryStore(),
                            permission=permission)
    model_registry = ModelRegistry()
    server = AuraServer((host, port), pipeline, predictor, model_registry)
    print(f"[aura] serving on http://{host}:{port} (router run {predictor.run_id}, "
          f"promotable={predictor.promotable})")
    print("[aura] gates:", model_registry.gates)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[aura] shutting down")
    finally:
        server.server_close()


if __name__ == "__main__":
    serve()
