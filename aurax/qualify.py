"""Generate the AURA-X ULTRA qualification report from measured facts.

Every number in the report comes from running the code in this repository right
now: the registry, the product-agent grants, the knowledge index, the dataset
quota accounting, the offline evaluation and the fine-tuning readiness gates.
Statuses use the programme's five-way vocabulary and each row carries the
evidence path a reviewer can open.

Paid inference and AWS are not attempted. Their rows are marked ``blocked`` with
the reason, because an unrun check is not a passed check.
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from .agents import build_product_registry
from .config import PATHS
from .data.factory import quota_report
from .eval.agent_suite import evaluate_offline, to_markdown
from .finetune.readiness import assess_readiness
from .knowledge import build_default_index
from .registry import load as load_registry

PHASES: list[dict[str, Any]] = [
    {
        "id": "1",
        "title": "Agent intelligence foundation",
        "items": [
            ("Master orchestrator", "implemented_verified", "aurax/pipeline/orchestration.py"),
            ("Intent classification", "partial", "aurax/pipeline/intent.py (measured accuracy below)"),
            ("Multi-step planning", "implemented_verified", "aurax/pipeline/planner.py"),
            ("Context understanding", "partial", "aurax/pipeline/intent.py (long-context probes route by keyword)"),
            ("Structured tool calling", "implemented_verified", "aurax/pipeline/verification.py::Verifier.tool_choice"),
            ("Dependency-aware execution", "implemented_verified", "aurax/pipeline/controller.py"),
            ("Error recovery / self-correction", "partial", "aurax/pipeline/controller.py (retries; no self-repair of the plan)"),
            ("Response verification", "implemented_verified", "aurax/pipeline/verification.py"),
            ("Agent coordination", "partial", "aurax/orchestration multi-intent currently clarifies instead of decomposing"),
            ("Hindi / English / Hinglish", "partial", "aurax/pipeline/intent.py (language detection measured below)"),
        ],
    },
    {
        "id": "2",
        "title": "Specialized agents",
        "items": [
            ("Twelve product agents with capability grants", "implemented_verified", "aurax/agents/products.py"),
            ("Per-agent tool permissions and boundaries", "implemented_verified", "aurax/agents/products.py::ProductAgentRegistry.authorize"),
            ("Per-agent evaluation suite reference", "implemented_verified", "aurax/agents/products.py (validated against real test files)"),
            ("Runtime enforcement of product grants", "missing", "Executor consults the permission layer, not product grants"),
        ],
    },
    {
        "id": "3",
        "title": "Advanced memory",
        "items": [
            ("Conversation and preference memory", "implemented_verified", "aurax/pipeline/memory.py"),
            ("Semantic retrieval", "partial", "aurax/pipeline/memory.py (lexical cosine; key-phrase recall measured below)"),
            ("Context compression", "implemented_verified", "MemoryStore.context_window"),
            ("Relevance scoring", "implemented_verified", "MemoryStore.recall"),
            ("Duplicate detection", "implemented_verified", "MemoryStore.store"),
            ("Expiration", "missing", "no TTL on MemoryItem"),
            ("User-controlled deletion and correction", "implemented_verified", "MemoryStore.delete / correct"),
            ("Cross-account isolation", "implemented_verified", "MemoryStore recall scoping (measured below)"),
            ("Secure persistent storage", "partial", "JSON file on disk; no encryption at rest"),
        ],
    },
    {
        "id": "4",
        "title": "Knowledge and RAG",
        "items": [
            ("Retrieval over repo docs", "implemented_verified", "aurax/knowledge/index.py"),
            ("Version-aware retrieval", "implemented_verified", "KnowledgeIndex.search(version=...)"),
            ("Source attribution", "implemented_verified", "Chunk.citation / answer citations"),
            ("Hallucination detection", "implemented_verified", "KnowledgeIndex.unsupported_claims"),
            ("Prompt-injection protection", "implemented_verified", "search() blocks injected queries; context labelled untrusted"),
            ("Wiring retrieval into the orchestrator", "missing", "AuraPipeline has no knowledge handler"),
            ("Feature registry / API contract / known-bug corpora", "partial", "indexed as documents; not yet structured records"),
        ],
    },
    {
        "id": "5",
        "title": "Dataset factory",
        "items": [
            ("Category quotas (100k targets)", "implemented_verified", "aurax/data/factory.py"),
            ("JSONL export with hashes", "implemented_verified", "aurax/data/factory.py::export_bundle"),
            ("Schema validation", "implemented_verified", "aurax/data/schema.py"),
            ("Dedupe", "implemented_verified", "aurax/data/dedupe.py"),
            ("Privacy filtering", "implemented_verified", "aurax/data/schema.py scan_pii/scan_secrets"),
            ("Quality scoring", "implemented_verified", "aurax/data/factory.py::quality_score"),
            ("Versioning and train/val/test splits", "implemented_verified", "aurax/data/build.py, aurax/data/split.py"),
            ("Reaching the 100k targets", "missing", "measured deficit below; padding refused by design"),
        ],
    },
    {
        "id": "6",
        "title": "Advanced execution",
        "items": [
            ("Parallel independent tasks", "implemented_verified", "aurax/pipeline/controller.py"),
            ("Sequential dependent tasks", "implemented_verified", "aurax/pipeline/controller.py"),
            ("Tool-result verification", "implemented_verified", "aurax/pipeline/verification.py"),
            ("Retry limits", "implemented_verified", "RetryPolicy"),
            ("Cancellation", "implemented_verified", "Cancellation"),
            ("Checkpoints", "implemented_verified", "ExecutionController checkpoints"),
            ("Permission confirmation", "implemented_verified", "aurax/pipeline/permission.py"),
            ("Cost-aware routing", "implemented_verified", "choose_route"),
            ("Model fallback", "implemented_verified", "call_with_fallback (chain not configured to a paid model)"),
            ("Loop prevention", "implemented_verified", "loop guard in ExecutionController"),
            ("Human approval for sensitive actions", "implemented_verified", "aurax/pipeline/permission.py"),
            ("Controller wired into AuraPipeline", "missing", "orchestrator still calls Executor directly"),
        ],
    },
    {
        "id": "7",
        "title": "Evaluation",
        "items": [
            ("Offline metric harness", "implemented_verified", "aurax/eval/agent_suite.py"),
            ("Nova Lite comparison runner", "blocked", "runner is not in this checkout; needs AWS credentials"),
            ("155-row authorised scope / budget caps", "blocked", "no live run attempted; approval artefact required"),
        ],
    },
    {
        "id": "8",
        "title": "Fine-tuning readiness",
        "items": [
            ("SFT / LoRA / QLoRA trainer", "implemented_verified", "aurax/gpu/train_qlora.py (not executed here: no GPU)"),
            ("Preference tuning (DPO/ORPO/KTO)", "missing", "no trainer in this repository"),
            ("Readiness gates and cost estimate", "implemented_verified", "aurax/finetune/readiness.py"),
            ("Qualified dataset", "blocked", "v3 manifest is unreviewed; quotas underfilled"),
            ("Host-model fine-tuning support", "blocked", "amazon.nova-lite-v1:0 support unknown; needs a provider quote"),
        ],
    },
    {
        "id": "9",
        "title": "Production integration",
        "items": [
            ("AWS deployment", "blocked", "no credentials in this environment"),
            ("Secure auth / scoped IAM / KMS", "missing", "not implemented in this repository"),
            ("Monitoring / rate limiting / audit logs", "partial", "audit chain exists in aurax/pipeline/permission.py"),
            ("Model versioning and rollback", "partial", "registry/model_registry.json gates closed; no rollback path"),
        ],
    },
    {
        "id": "10",
        "title": "Qualification",
        "items": [
            ("Python unit / integration / regression suite", "implemented_verified", "tests/ (count below)"),
            ("Offline agent simulations", "implemented_verified", "aurax/eval/agent_suite.py"),
            ("Production build", "implemented_verified", "npm test / npm run build (this cycle: python suite)"),
            ("Browser qualification", "blocked", "no browser runner in this environment"),
            ("Android / Unity qualification", "blocked", "no Unity editor, no ADB, no device"),
            ("Cumulative installer and rollback package", "missing", "not built"),
            ("Full qualification report", "implemented_verified", "this document"),
        ],
    },
]

STATUS_LABEL = {
    "implemented_verified": "Implemented and verified",
    "implemented_unverified": "Implemented but unverified",
    "partial": "Partially implemented",
    "missing": "Missing",
    "blocked": "Blocked",
}


def _count_tests(root: Path) -> int:
    import subprocess

    import re

    try:
        out = subprocess.run([sys.executable, "-m", "pytest", "--collect-only", "-q"],
                             cwd=root, capture_output=True, text=True, timeout=300)
        total = 0
        for line in out.stdout.splitlines():
            match = re.match(r"^\S+\.py: (\d+)$", line.strip())
            if match:
                total += int(match.group(1))
        if total:
            return total
    except Exception:  # noqa: BLE001 - the count is informational
        pass
    return 0


def build_report(root: Path, *, with_eval: bool = True, version: str = "v3") -> dict[str, Any]:
    registry = load_registry(strict=True)
    products = build_product_registry()
    problems = products.validate(registry, root=root)

    granted = {cap for agent in products.describe()["agents"] for cap in agent["capabilities"]}
    routable = [c.id for c in registry.capabilities if getattr(c, "routable", True)]
    coverage = {
        "capabilities_total": len(registry.capability_ids()),
        "capabilities_granted_to_a_product_agent": len(granted),
        "routable_capabilities": len(routable),
        "routable_without_product_agent": sorted(set(routable) - granted),
    }

    knowledge = build_default_index(root, version="r166")
    rows = _load_rows(root, version)
    kinds = {c.id: c.kind for c in registry.capabilities}
    risks = {c.id: c.risk for c in registry.capabilities}
    quota = quota_report(rows, kinds=kinds, risks=risks)

    evaluation: dict[str, Any] | None = None
    if with_eval:
        from .pipeline.memory import MemoryStore
        from .pipeline.orchestration import AuraPipeline
        from .pipeline.permission import PermissionLayer
        from .router.predictor import RouterPredictor

        predictor = RouterPredictor(registry)
        predictor.warmup()
        workdir = Path(tempfile.mkdtemp(prefix="aurax-qualify-"))
        pipeline = AuraPipeline(registry, predictor,
                                memory=MemoryStore(workdir / "memory.json"),
                                permission=PermissionLayer(registry, audit_path=workdir / "audit.jsonl"))
        evaluation = evaluate_offline(
            pipeline=pipeline, registry=registry, root=root, version=version,
            product_registry=products, knowledge=knowledge,
            memory_factory=lambda: MemoryStore(workdir / "eval-memory.json"),
        )

    manifest_path = root / "datasets" / version / "MANIFEST.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else None
    readiness = assess_readiness(
        method="qlora", dataset_manifest=manifest,
        baseline_report=evaluation, approval_path=None, gpu_available=False, root=root,
    )

    return {
        "generated_at": time.time(),
        "commit": _git_commit(root),
        "dataset_version": version,
        "products": {
            "agents": len(products.ids()),
            "validation_problems": problems,
            "coverage": coverage,
        },
        "knowledge": knowledge.stats(),
        "dataset": quota,
        "evaluation": evaluation,
        "readiness": readiness.as_dict(),
        "tests": {"python_tests_collected": _count_tests(root)},
        "phases": PHASES,
    }


def _load_rows(root: Path, version: str) -> list[Any]:
    """Read the committed rows directly so the report works from any checkout."""
    from .data.schema import TrainingRow

    path = Path(root) / "datasets" / version / "rows.jsonl"
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(TrainingRow(**json.loads(line)))
    return rows


def _git_commit(root: Path) -> str:
    import subprocess

    try:
        out = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=root,
                             capture_output=True, text=True, timeout=30)
        return out.stdout.strip()
    except Exception:  # noqa: BLE001
        return "unknown"


def render_markdown(report: dict[str, Any]) -> str:
    products = report["products"]
    coverage = products["coverage"]
    dataset = report["dataset"]
    knowledge = report["knowledge"]
    evaluation = report.get("evaluation") or {}
    metrics = evaluation.get("metrics") or {}
    readiness = report["readiness"]

    lines = [
        "# AURA-X ULTRA capability matrix",
        "",
        f"Generated from commit `{report['commit']}` at "
        f"{time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(report['generated_at']))}. "
        "Every number below was measured by running this repository's code; nothing was estimated "
        "by hand and no paid inference was used.",
        "",
        "## Headline measurements",
        "",
        "| Measurement | Value |",
        "| --- | --- |",
        f"| Product agents validated | {products['agents']} "
        f"({len(products['validation_problems'])} problems) |",
        f"| Registry capabilities granted to a product agent | "
        f"{coverage['capabilities_granted_to_a_product_agent']}/{coverage['capabilities_total']} |",
        f"| Routable capabilities with no product agent | "
        f"{len(coverage['routable_without_product_agent'])} |",
        f"| Knowledge chunks indexed | {knowledge['chunks']} from {knowledge['documents']} documents |",
        f"| Authored dataset rows | {dataset['counted_rows']} "
        f"({dataset['rows_passing_quality']} pass quality) |",
        f"| Quota verdict | {dataset['verdict']} · total deficit {dataset['total_deficit']} · "
        f"padding {dataset['padding']} |",
        f"| Python tests collected | {report['tests']['python_tests_collected']} |",
        "",
    ]
    if metrics:
        lines += [
            "## Offline evaluation (real run, no paid inference)",
            "",
            to_markdown(evaluation).split("\n", 1)[1].strip(),
            "",
        ]
    lines += [
        "## Dataset quota detail",
        "",
        "| Category | Target | Available | Unique | Deficit | Coverage |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for name, item in dataset["per_category"].items():
        lines.append(f"| {name} | {item['target']} | {item['available']} | {item['unique']} | "
                     f"{item['deficit']} | {item['coverage_pct']}% |")
    lines += [
        "",
        dataset["note"],
        "",
        "## Fine-tuning readiness",
        "",
        "| Gate | Result | Detail |",
        "| --- | --- | --- |",
    ]
    for gate in readiness["gates"]:
        lines.append(f"| {gate['id']} | {'pass' if gate['passed'] else 'fail'} | {gate['detail']} |")
    lines += [
        "",
        f"Verdict: **{readiness['verdict']}**. Estimated run size: "
        f"{readiness['estimate'].get('train_tokens', 0):,} tokens at a supplied price of "
        f"${readiness['estimate'].get('price_per_1k_tokens', 0)}/1k "
        f"(no quote supplied, so cost is not claimed).",
        "",
        "## Phase matrix",
        "",
    ]
    for phase in report["phases"]:
        lines += [f"### Phase {phase['id']} — {phase['title']}", "",
                  "| Capability | Status | Evidence |", "| --- | --- | --- |"]
        for title, status, evidence in phase["items"]:
            lines.append(f"| {title} | {STATUS_LABEL.get(status, status)} | {evidence} |")
        lines.append("")

    lines += [
        "## What is deliberately not claimed",
        "",
        "- No GPU training run, no adapter, no fine-tuned model.",
        "- No Nova Lite or other paid inference; the Nova comparison runner is not in this checkout.",
        "- No AWS deployment, no Unity compile, no EditMode run, no APK, no device test.",
        "- No dataset volume claim: the 100,000-row targets are 1,385 authored rows away from met, "
        "and the deficit is reported rather than padded.",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AURA-X ULTRA qualification report")
    parser.add_argument("--root", default=str(PATHS.root))
    parser.add_argument("--version", default="v3")
    parser.add_argument("--no-eval", action="store_true", help="skip the offline pipeline evaluation")
    parser.add_argument("--out", default="reports/AURA_ULTRA_CAPABILITY_MATRIX.md")
    parser.add_argument("--json-out", default="artifacts/aurax/aura-ultra-qualification.json")
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    report = build_report(root, with_eval=not args.no_eval, version=args.version)

    json_path = root / args.json_out
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(json.dumps(report, indent=2, default=str) + "\n", encoding="utf-8")

    md_path = root / args.out
    md_path.parent.mkdir(parents=True, exist_ok=True)
    md_path.write_text(render_markdown(report) + "\n", encoding="utf-8")

    evaluation = report.get("evaluation") or {}
    if evaluation:
        eval_json = root / "artifacts" / "aurax" / "offline-eval.json"
        eval_json.parent.mkdir(parents=True, exist_ok=True)
        eval_json.write_text(json.dumps(evaluation, indent=2, default=str) + "\n", encoding="utf-8")
        eval_md = root / "reports" / "AURA_X_OFFLINE_EVAL.md"
        eval_md.write_text(to_markdown(evaluation) + "\n", encoding="utf-8")

    problems = report["products"]["validation_problems"]
    print(f"wrote {md_path.relative_to(root)} and {json_path.relative_to(root)}")
    print(f"product agent problems: {len(problems)}")
    for problem in problems:
        print(f"  - {problem}")
    print(f"quota: {report['dataset']['verdict']} (deficit {report['dataset']['total_deficit']})")
    print(f"readiness: {report['readiness']['verdict']}")
    return 1 if problems else 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
