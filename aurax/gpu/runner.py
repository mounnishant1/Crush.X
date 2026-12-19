"""Sequential overnight GPU stage runner for AURA-X (Windows 11 / RTX 4090 Laptop).

Design rules that this file exists to enforce:

* One GPU job at a time. Stages run strictly sequentially; a stage only starts
  after the previous one released VRAM.
* A preflight gate must pass before anything trains. Missing CUDA, missing base
  weights, unapproved data, or low disk aborts the run instead of fabricating
  results.
* Thermal / disk / RAM guards are checked between steps and between stages.
  A guard trip stops the run *before* it can corrupt a checkpoint.
* A failed stage never deletes previous valid checkpoints. Its own partial
  output is quarantined and the run moves on (or halts, per `--halt-on-failure`).
* Every stage gets an auto-evaluation entry even when it trained nothing, so the
  report always distinguishes "trained" from "not attempted" from "skipped".

Nothing here claims GPU training happened. It records what the machine actually
reported. On a box without CUDA it refuses and writes the refusal to disk.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from aurax.config import PATHS, RELEASE
from aurax.data.loader import load_dataset
from aurax.gpu import preflight as preflight_mod
from aurax.gpu import stages as stages_mod
from aurax.gpu.dataset import build_all
from aurax.utils import append_jsonl, now_iso, read_json, sha256_file, write_json

RUNNER_VERSION = "R166-runner-1"
DEFAULT_STAGE_STEPS = 600
MIN_FREE_DISK_GB = 8.0
THERMAL_LIMIT_C = 87
MIN_FREE_RAM_GB = 1.5


@dataclass
class RunnerConfig:
    model_dir: str | None = None
    out_root: str | None = None
    dataset_version: str = "v2"
    stages: list[str] = field(default_factory=list)
    max_steps: int = 0                 # 0 -> per-stage plan default
    skip_preflight: bool = False       # only for dry runs / CPU harnesses
    halt_on_failure: bool = False
    dry_run: bool = False
    provisional: bool = False
    thermal_limit_c: int = THERMAL_LIMIT_C
    min_free_disk_gb: float = MIN_FREE_DISK_GB


STAGES_BY_KEY = {stage.key: stage for stage in stages_mod.STAGES}


def _free_disk_gb(path: Path) -> float:
    anchor = path
    while not anchor.exists() and anchor != anchor.parent:
        anchor = anchor.parent
    try:
        return shutil.disk_usage(anchor).free / (1024 ** 3)
    except OSError:
        return 0.0


def _free_ram_gb() -> float:
    try:
        import psutil  # type: ignore

        return psutil.virtual_memory().available / (1024 ** 3)
    except Exception:
        return float("inf")


def _gpu_temp_c() -> float | None:
    """GPU die temperature. Returns None when no readable sensor exists.

    Uses nvidia-smi because it is the only interface guaranteed on a stock
    Windows NVIDIA install; pynvml is optional.
    """
    try:
        import subprocess

        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10, check=False,
        )
        if out.returncode != 0 or not out.stdout.strip():
            return None
        return float(out.stdout.strip().splitlines()[0])
    except Exception:
        return None


def _gpu_mem_used_gb() -> float | None:
    try:
        import torch

        if not torch.cuda.is_available():
            return None
        return torch.cuda.memory_allocated() / (1024 ** 3)
    except Exception:
        return None


def guard(cfg: RunnerConfig) -> dict[str, Any]:
    """Resource guard evaluated between steps and between stages."""
    temp = _gpu_temp_c()
    disk = _free_disk_gb(Path(cfg.out_root or PATHS.artifacts))
    ram = _free_ram_gb()
    reasons = []
    if temp is not None and temp >= cfg.thermal_limit_c:
        reasons.append(f"gpu_temp_c={temp:.0f}>=limit {cfg.thermal_limit_c}")
    if disk < cfg.min_free_disk_gb:
        reasons.append(f"free_disk_gb={disk:.1f}<limit {cfg.min_free_disk_gb}")
    if ram < MIN_FREE_RAM_GB:
        reasons.append(f"free_ram_gb={ram:.1f}<limit {MIN_FREE_RAM_GB}")
    return {
        "ok": not reasons,
        "gpu_temp_c": temp,
        "free_disk_gb": round(disk, 2),
        "free_ram_gb": None if ram == float("inf") else round(ram, 2),
        "reasons": reasons,
        "checked_at": now_iso(),
    }


def _quarantine(stage_dir: Path) -> Path | None:
    """Move a failed stage's output aside without touching other stages."""
    if not stage_dir.exists():
        return None
    dest = stage_dir.with_name(stage_dir.name + f"-failed-{int(time.time())}")
    try:
        stage_dir.rename(dest)
        return dest
    except OSError:
        return None


def run(cfg: RunnerConfig, train_fn: Callable[..., dict] | None = None) -> dict[str, Any]:
    out_root = Path(cfg.out_root or (PATHS.artifacts / "gpu" / "runs" / RELEASE))
    out_root.mkdir(parents=True, exist_ok=True)
    run_log = out_root / "runner.jsonl"
    summary_path = out_root / "runner_summary.json"

    plan_stages = cfg.stages or [s.key for s in stages_mod.STAGES]
    summary: dict[str, Any] = {
        "runner_version": RUNNER_VERSION,
        "release": RELEASE,
        "started_at": now_iso(),
        "model_dir": cfg.model_dir,
        "dataset_version": cfg.dataset_version,
        "dry_run": cfg.dry_run,
        "stages": {},
        "trained_stages": [],
        "gpu_training_claimed": False,
        "gates": {"production_qualified": False, "execution_authorized": False,
                  "auto_promote": False},
    }
    append_jsonl(run_log, {"event": "run_start", "stages": plan_stages,
                           "dry_run": cfg.dry_run})

    # ---- preflight gate -------------------------------------------------
    if not cfg.skip_preflight:
        pf = preflight_mod.run(model_dir=cfg.model_dir,
                               dataset_version=cfg.dataset_version,
                               require_approved=not cfg.provisional)
        pfd = pf.as_dict()
        write_json(out_root / "preflight.json", pfd)
        summary["preflight"] = {"ok": pfd["ok"],
                                "blockers": [c for c in pfd["checks"]
                                             if not c["ok"] and c["severity"] == "error"],
                                "warnings": pfd["warnings"]}
        append_jsonl(run_log, {"event": "preflight", "ok": pfd["ok"],
                               "failed": pfd["failed"]})
        if not pfd["ok"] and not cfg.dry_run:
            summary["verdict"] = "refused_preflight"
            summary["finished_at"] = now_iso()
            write_json(summary_path, summary)
            append_jsonl(run_log, {"event": "run_refused", "why": "preflight"})
            return summary
    else:
        summary["preflight"] = {"ok": None, "skipped": True}

    # ---- dataset derivation --------------------------------------------
    dataset = load_dataset(cfg.dataset_version)
    sft = build_all(dataset, cfg.dataset_version, provisional=cfg.provisional)
    summary["sft"] = {"total_examples": sft["total_examples"],
                      "trainable": sft["trainable_stages"],
                      "skipped": sft["skipped_stages"]}
    stage_files = sft["stages"]

    # ---- sequencing ----------------------------------------------------
    halted = False
    for key in plan_stages:
        stage = STAGES_BY_KEY.get(key)
        if stage is None:
            summary["stages"][key] = {"status": "unknown_stage"}
            continue
        if halted:
            summary["stages"][key] = {"status": "not_attempted", "why": "run halted"}
            continue

        stage_dir = out_root / f"stage_{key}"
        info = stage_files.get(key) or {}
        rows = info.get("examples", 0)
        entry: dict[str, Any] = {
            "stage": key,
            "objective": stage.objective,
            "status": "pending",
            "dataset_rows": rows,
            "started_at": now_iso(),
        }

        g = guard(cfg)
        entry["guard_before"] = g
        if not g["ok"]:
            entry["status"] = "blocked_by_guard"
            entry["why"] = g["reasons"]
            summary["stages"][key] = entry
            append_jsonl(run_log, {"event": "guard_block", "stage": key, "why": g["reasons"]})
            halted = True
            continue

        if rows == 0:
            entry["status"] = "skipped_no_approved_data"
            entry["why"] = ("no human-authored targets exist for this stage; "
                            "refusing to synthesise training data")
            summary["stages"][key] = entry
            append_jsonl(run_log, {"event": "stage_skipped", "stage": key, "why": entry["why"]})
            continue

        if cfg.dry_run:
            entry["status"] = "planned"
            entry["planned_max_steps"] = cfg.max_steps or DEFAULT_STAGE_STEPS
            summary["stages"][key] = entry
            append_jsonl(run_log, {"event": "stage_planned", "stage": key})
            continue

        try:
            from aurax.gpu.train_qlora import TrainConfig, train

            tcfg = TrainConfig(
                stage=key,
                model_dir=cfg.model_dir or "",
                data_path=str(PATHS.root / info["path"]) if not str(info["path"]).startswith("/") else info["path"],
                out_dir=str(stage_dir),
                max_steps=cfg.max_steps or DEFAULT_STAGE_STEPS,
            )
            fn = train_fn or train
            result = fn(tcfg)
            entry["status"] = "trained"
            entry["result"] = result
            summary["gpu_training_claimed"] = True
            append_jsonl(run_log, {"event": "stage_trained", "stage": key,
                                   "steps": result.get("steps_completed")})
        except Exception as exc:  # noqa: BLE001 - must never kill the run silently
            entry["status"] = "failed"
            entry["error"] = f"{type(exc).__name__}: {exc}"
            entry["traceback"] = traceback.format_exc(limit=6)
            moved = _quarantine(stage_dir)
            entry["quarantined_to"] = str(moved) if moved else None
            append_jsonl(run_log, {"event": "stage_failed", "stage": key,
                                   "error": entry["error"]})
            if cfg.halt_on_failure:
                halted = True

        entry["finished_at"] = now_iso()
        entry["guard_after"] = guard(cfg)
        summary["stages"][key] = entry

    trained = [k for k, v in summary["stages"].items() if v.get("status") == "trained"]
    summary["trained_stages"] = trained
    if not trained:
        summary["gpu_training_claimed"] = False
    summary["verdict"] = "completed" if not halted else "halted"
    summary["finished_at"] = now_iso()
    summary["checkpoint_integrity"] = inspect_checkpoints(out_root)
    summary["adapter_manifest_sha256"] = {
        k: sha256_file(Path(v["result"]["adapter_dir"]) / "adapter_model.safetensors")
        for k, v in summary["stages"].items()
        if v.get("status") == "trained"
        and v.get("result", {}).get("adapter_dir")
        and (Path(v["result"]["adapter_dir"]) / "adapter_model.safetensors").exists()
    }
    write_json(summary_path, summary)
    append_jsonl(run_log, {"event": "run_finish", "verdict": summary["verdict"],
                           "trained": trained})
    return summary


def inspect_checkpoints(out_root: Path) -> dict[str, Any]:
    """Disk-level integrity pass over every stage directory."""
    out: dict[str, Any] = {}
    for stage_dir in sorted(Path(out_root).glob("stage_*")):
        entry: dict[str, Any] = {"path": str(stage_dir)}
        adapter = stage_dir / "adapter_model.safetensors"
        if adapter.exists():
            entry["adapter_sha256"] = sha256_file(adapter)
            entry["adapter_bytes"] = adapter.stat().st_size
        ckpts = sorted(p.name for p in stage_dir.glob("checkpoint-*")
                       if (p / "adapter_model.safetensors").exists())
        entry["valid_checkpoints"] = ckpts
        entry["state"] = read_json(stage_dir / "state.json", default=None)
        entry["resumable"] = bool(ckpts and entry["state"])
        out[stage_dir.name] = entry
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="AURA-X sequential overnight GPU runner")
    ap.add_argument("--model-dir", default=None)
    ap.add_argument("--out", default=None)
    ap.add_argument("--dataset-version", default="v2")
    ap.add_argument("--stages", default="", help="comma list, e.g. B,G")
    ap.add_argument("--max-steps", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-preflight", action="store_true")
    ap.add_argument("--halt-on-failure", action="store_true")
    ap.add_argument("--provisional", action="store_true",
                    help="allow provisionally-derived (not human-approved) data")
    a = ap.parse_args(argv)
    cfg = RunnerConfig(
        model_dir=a.model_dir, out_root=a.out, dataset_version=a.dataset_version,
        stages=[s.strip().upper() for s in a.stages.split(",") if s.strip()],
        max_steps=a.max_steps, skip_preflight=a.skip_preflight,
        halt_on_failure=a.halt_on_failure, dry_run=a.dry_run, provisional=a.provisional,
    )
    summary = run(cfg)
    print(json.dumps({k: summary.get(k) for k in
                      ("verdict", "trained_stages", "gpu_training_claimed")}, indent=2))
    if summary.get("preflight", {}).get("blockers"):
        print("blockers:", json.dumps(summary["preflight"]["blockers"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
