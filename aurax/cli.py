"""AURA-X command line.

The review subcommands are the human-approval workflow: nothing in this
repository can approve a training row except a named person running them.

    python -m aurax.cli data review queue   --limit 40
    python -m aurax.cli data review approve --ids row_a,row_b --reviewer yourname
    python -m aurax.cli data review reject  --ids row_c --reviewer yourname --note "bad label"
    python -m aurax.cli data review stats
    python -m aurax.cli data verify
    python -m aurax.cli route "open the fox lens"
    python -m aurax.cli chat  "what is 45 times 12"
    python -m aurax.cli serve --port 8099
    python -m aurax.cli eval  --dataset-version v2
    python -m aurax.cli gpu   plan | preflight | dataset | train | eval | inspect
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from .config import PATHS, RELEASE
from .data.loader import load_dataset
from .data.review import ReviewLedger
from .utils import json_dumps


def _ledger() -> tuple[Any, ReviewLedger]:
    dataset = load_dataset()
    if dataset.ledger is None:
        raise SystemExit("dataset has no review ledger")
    return dataset, dataset.ledger


# --------------------------------------------------------------------- data
def cmd_data_review(args: argparse.Namespace) -> int:
    dataset, ledger = _ledger()
    if args.action == "queue":
        latest = ledger.latest()
        pending = [r for r in dataset.rows if latest.get(r.row_id, "pending") == "pending"]
        if args.language:
            pending = [r for r in pending if r.language == args.language]
        if args.capability:
            pending = [r for r in pending
                       if r.labels.get("capability") == args.capability]
        print(f"{len(pending)} pending rows of {len(dataset.rows)} "
              f"(dataset {dataset.version})")
        for row in pending[: args.limit]:
            print(f"\n{row.row_id}  [{row.language}]  {row.labels.get('capability')}")
            print(f"  text   : {row.text}")
            print(f"  labels : {json.dumps(row.labels, sort_keys=True)}")
            print(f"  source : {row.source}  license: {row.license}")
            if row.risk_flags:
                print(f"  risk   : {', '.join(row.risk_flags)}")
        if len(pending) > args.limit:
            print(f"\n... {len(pending) - args.limit} more (use --limit)")
        return 0

    if args.action in {"approve", "reject", "quarantine"}:
        if not args.ids:
            raise SystemExit("--ids is required (comma-separated row ids)")
        if not args.reviewer:
            raise SystemExit("--reviewer is required: a named human must approve rows")
        ids = [i.strip() for i in args.ids.split(",") if i.strip()]
        known = {r.row_id for r in dataset.rows}
        unknown = [i for i in ids if i not in known]
        if unknown:
            raise SystemExit(f"unknown row ids: {unknown[:5]}")
        decision = {"approve": "approved", "reject": "rejected",
                    "quarantine": "quarantined"}[args.action]
        from .data.review import ReviewError

        try:
            entries = ledger.record_many(ids, decision, args.reviewer,
                                        dataset_sha256=dataset.manifest.get("sha256", ""),
                                        note=args.note or "")
        except ReviewError as exc:
            print(f"refused: {exc}", file=sys.stderr)
            return 2
        print(f"recorded {len(entries)} {decision} entries by {args.reviewer}")
        stats = ledger.stats([r.row_id for r in dataset.rows])
        print(json_dumps(stats["counts"]))
        return 0

    stats = ledger.stats([r.row_id for r in dataset.rows])
    print(json_dumps(stats))
    ok, message = ledger.verify()
    print(f"ledger integrity: {'ok' if ok else 'FAILED'} - {message}")
    return 0 if ok else 1


def cmd_data_verify(args: argparse.Namespace) -> int:
    dataset = load_dataset(args.version)
    report = dataset.verify_integrity()
    print(json_dumps(report))
    ok = report.get("ok", report.get("integrity_ok", False))
    if dataset.ledger:
        ledger_ok, message = dataset.ledger.verify()
        print(f"review ledger: {'ok' if ledger_ok else 'FAILED'} - {message}")
        ok = ok and ledger_ok
    return 0 if ok else 1


# -------------------------------------------------------------------- route
def cmd_route(args: argparse.Namespace) -> int:
    from .registry import load as load_registry
    from .router.predictor import RouterPredictor

    predictor = RouterPredictor(load_registry(strict=True))
    predictor.warmup()
    print(json_dumps(predictor.route(args.text)))
    return 0


def cmd_chat(args: argparse.Namespace) -> int:
    from .pipeline.memory import MemoryStore
    from .pipeline.orchestration import AuraPipeline, AuraRequest
    from .pipeline.permission import PermissionLayer
    from .registry import load as load_registry
    from .router.predictor import RouterPredictor

    registry = load_registry(strict=True)
    predictor = RouterPredictor(registry)
    predictor.warmup()
    pipeline = AuraPipeline(registry, predictor, memory=MemoryStore(),
                            permission=PermissionLayer(registry))
    response = pipeline.handle(AuraRequest(text=args.text, account_id=args.account,
                                           dry_run=args.dry_run))
    print(json_dumps(response.as_dict()))
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    from .serving.server import serve

    serve(host=args.host, port=args.port, run_id=args.run_id,
          audit_path=args.audit)
    return 0


def cmd_eval(args: argparse.Namespace) -> int:
    from .eval.report import main as eval_main

    argv = ["--dataset-version", args.dataset_version, "--split", args.split]
    if args.out_dir:
        argv += ["--out-dir", args.out_dir]
    return eval_main(argv)


# ---------------------------------------------------------------------- gpu
def cmd_gpu(args: argparse.Namespace) -> int:
    if args.action == "plan":
        from .gpu.stages import plan

        for stage in plan():
            print(f"{stage['key']}: {stage['name']} -> {stage['metric']} "
                  f">= {stage['target']}")
        return 0
    if args.action == "preflight":
        from .gpu import preflight

        result = preflight.run(model_dir=args.model_dir,
                               dataset_version=args.dataset_version,
                               cpu_only=args.cpu)
        print(json_dumps(result.as_dict()))
        return 0 if result.ok else 1
    if args.action == "dataset":
        from .gpu import dataset as gpu_dataset

        argv = ["--version", args.dataset_version]
        if args.provisional:
            argv.append("--provisional")
        return gpu_dataset.main(argv)
    if args.action == "train":
        from .gpu.train_qlora import main as train_main

        argv = ["--stage", args.stage, "--model-dir", args.model_dir or ""]
        if args.data:
            argv += ["--data", args.data]
        if args.max_steps:
            argv += ["--max-steps", str(args.max_steps)]
        if args.provisional:
            argv.append("--provisional")
        if args.device:
            argv += ["--device", args.device]
        return train_main(argv)
    if args.action == "eval":
        from .gpu.evaluate_adapter import main as eval_adapter

        argv = ["--stage", args.stage]
        if args.model_dir:
            argv += ["--base", args.model_dir]
        if args.adapter:
            argv += ["--adapter", args.adapter]
        if args.limit:
            argv += ["--limit", str(args.limit)]
        if args.tiny:
            argv.append("--tiny")
        return eval_adapter(argv)
    if args.action == "inspect":
        from .gpu.inspect import main as inspect_main

        argv = ["--out", args.out] if args.out else []
        return inspect_main(argv)
    if args.action == "runner":
        from .gpu.runner import main as runner_main

        argv = []
        if args.model_dir:
            argv += ["--model-dir", args.model_dir]
        if args.stages:
            argv += ["--stages", args.stages]
        if args.max_steps:
            argv += ["--max-steps", str(args.max_steps)]
        if args.dry_run:
            argv.append("--dry-run")
        if args.provisional:
            argv.append("--provisional")
        return runner_main(argv)
    raise SystemExit(f"unknown gpu action {args.action!r}")


# ------------------------------------------------------------- specialists
def cmd_specialists(args: argparse.Namespace) -> int:
    if args.action == "manifest":
        from .registry import load as load_registry
        from .registry.specialists import as_manifest
        from .utils import write_json

        registry = load_registry(strict=True)
        payload = as_manifest(registry.agent_ids(), registry.capability_ids())
        out = PATHS.registry / "specialists.json"
        write_json(out, payload)
        print(json_dumps({"written": str(out), "counts": payload["counts"],
                          "ok": payload["ok"]}))
        return 0 if payload["ok"] else 1
    if args.action == "eval":
        from .eval.specialists import main as eval_main

        argv = ["--dataset-version", args.dataset_version]
        if args.candidate_adapter:
            argv += ["--candidate-adapter", args.candidate_adapter]
        if args.base_model_dir:
            argv += ["--base-model-dir", args.base_model_dir]
        if args.out_dir:
            argv += ["--out-dir", args.out_dir]
        return eval_main(argv)
    if args.action == "report":
        from .eval.reports import main as report_main

        argv = []
        if args.report:
            argv += ["--eval", args.report]
        if args.decision:
            argv += ["--decision", args.decision]
        if args.out_dir:
            argv += ["--out-dir", args.out_dir]
        return report_main(argv)
    if args.action == "decide":
        from .eval.promotion import main as decide_main

        argv = ["--dataset-version", args.dataset_version]
        if args.report:
            argv += ["--report", args.report]
        if args.candidate_adapter:
            argv += ["--adapter", args.candidate_adapter]
        if args.out:
            argv += ["--out", args.out]
        return decide_main(argv)
    raise SystemExit(f"unknown specialists action {args.action!r}")


# --------------------------------------------------------------------- main
def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="aurax", description=f"AURA-X {RELEASE} CLI")
    ap.add_argument("--version", action="version", version=f"AURA-X {RELEASE}")
    sub = ap.add_subparsers(dest="group", required=True)

    data = sub.add_parser("data", help="dataset review and verification")
    data_sub = data.add_subparsers(dest="data_cmd", required=True)

    review = data_sub.add_parser("review", help="human review queue and ledger")
    review.add_argument("action", choices=["queue", "approve", "reject", "quarantine",
                                           "stats"])
    review.add_argument("--ids", default="")
    review.add_argument("--reviewer", default="")
    review.add_argument("--note", default="")
    review.add_argument("--limit", type=int, default=20)
    review.add_argument("--language", default=None)
    review.add_argument("--capability", default=None)
    review.set_defaults(func=cmd_data_review)

    verify = data_sub.add_parser("verify", help="verify dataset integrity and ledger")
    verify.add_argument("--version", default=None)
    verify.set_defaults(func=cmd_data_verify)

    route = sub.add_parser("route", help="route one request")
    route.add_argument("text")
    route.set_defaults(func=cmd_route)

    chat = sub.add_parser("chat", help="run the full pipeline on one request")
    chat.add_argument("text")
    chat.add_argument("--account", default="cli")
    chat.add_argument("--dry-run", action="store_true")
    chat.set_defaults(func=cmd_chat)

    serve = sub.add_parser("serve", help="start the HTTP server")
    serve.add_argument("--host", default="0.0.0.0")
    serve.add_argument("--port", type=int, default=8099)
    serve.add_argument("--run-id", default=None)
    serve.add_argument("--audit", default=None)
    serve.set_defaults(func=cmd_serve)

    ev = sub.add_parser("eval", help="per-agent / per-capability evaluation")
    ev.add_argument("--dataset-version", default="v2")
    ev.add_argument("--split", default="test", choices=["test", "all"])
    ev.add_argument("--out-dir", default=None)
    ev.set_defaults(func=cmd_eval)

    gpu = sub.add_parser("gpu", help="GPU training operations")
    gpu.add_argument("action", choices=["plan", "preflight", "dataset", "train",
                                        "eval", "inspect", "runner"])
    gpu.add_argument("--model-dir", default=None)
    gpu.add_argument("--data", default=None)
    gpu.add_argument("--adapter", default=None)
    gpu.add_argument("--out", default=None)
    gpu.add_argument("--stage", default="B")
    gpu.add_argument("--stages", default="")
    gpu.add_argument("--dataset-version", default="v2")
    gpu.add_argument("--max-steps", type=int, default=0)
    gpu.add_argument("--limit", type=int, default=0)
    gpu.add_argument("--device", default=None)
    gpu.add_argument("--cpu", action="store_true")
    gpu.add_argument("--provisional", action="store_true")
    gpu.add_argument("--tiny", action="store_true")
    gpu.add_argument("--dry-run", action="store_true")
    gpu.set_defaults(func=cmd_gpu)

    spec = sub.add_parser("specialists", help="Story Motion X specialist datasets and gates")
    spec.add_argument("action", choices=["manifest", "eval", "decide", "report"])
    spec.add_argument("--dataset-version", default="v3")
    spec.add_argument("--candidate-adapter", default=None)
    spec.add_argument("--base-model-dir", default=None)
    spec.add_argument("--out-dir", default=None)
    spec.add_argument("--report", default=None)
    spec.add_argument("--decision", default=None)
    spec.add_argument("--out", default=None)
    spec.set_defaults(func=cmd_specialists)
    return ap


def main(argv: list[str] | None = None) -> int:
    ap = build_parser()
    args = ap.parse_args(argv)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    sys.exit(main())
