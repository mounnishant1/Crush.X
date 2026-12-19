"""Environment preflight for GPU training (runs on the Windows laptop).

Checks, in order, everything that would otherwise waste an overnight run:

  hardware -> drivers -> python packages -> dataset -> approvals -> disk space

Exit code 0 means "safe to train".  Anything else prints the exact remedy.
Every check is also written to ``artifacts/gpu/preflight.json`` so the final
qualification report can cite it.
"""
from __future__ import annotations

import json
import os
import platform
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..config import PATHS
from ..utils import write_json


@dataclass
class Check:
    name: str
    ok: bool
    detail: str
    remedy: str = ""
    severity: str = "error"

    def as_dict(self) -> dict[str, Any]:
        return {
            "name": self.name, "ok": self.ok, "detail": self.detail,
            "remedy": self.remedy, "severity": self.severity,
        }


@dataclass
class PreflightResult:
    checks: list[Check] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return all(c.ok for c in self.checks if c.severity == "error")

    def add(self, *args: Any, **kwargs: Any) -> None:
        self.checks.append(Check(*args, **kwargs))

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "platform": platform.platform(),
            "python": sys.version.split()[0],
            "checks": [c.as_dict() for c in self.checks],
            "failed": [c.name for c in self.checks if not c.ok and c.severity == "error"],
            "warnings": [c.name for c in self.checks if not c.ok and c.severity == "warn"],
        }


def _torch_report(result: PreflightResult) -> dict[str, Any]:
    try:
        import torch
    except ImportError:
        result.add("torch", False, "torch is not installed",
                   "pip install torch --index-url https://download.pytorch.org/whl/cu121")
        return {}
    info: dict[str, Any] = {
        "version": torch.__version__,
        "cuda_build": torch.version.cuda,
        "cuda_available": torch.cuda.is_available(),
    }
    result.add("torch", True, f"torch {torch.__version__} (cuda build {torch.version.cuda})")
    if not torch.cuda.is_available():
        result.add("cuda", False,
                   "CUDA is not available to torch",
                   "Update the NVIDIA driver, then install the CUDA 12.1 wheel of torch. "
                   "If you only want CPU validation, run with --device cpu.",
                   severity="error")
        return info

    count = torch.cuda.device_count()
    info["device_count"] = count
    if count < 1:
        result.add("gpu", False, "no CUDA device visible", severity="error")
        return info
    props = torch.cuda.get_device_properties(0)
    total_gb = props.total_memory / 1e9
    info.update({
        "name": props.name,
        "total_vram_gb": round(total_gb, 2),
        "capability": f"{props.major}.{props.minor}",
    })
    result.add("gpu", True, f"{props.name} with {total_gb:.1f} GB VRAM")
    if total_gb < 14:
        result.add("vram", False,
                   f"only {total_gb:.1f} GB VRAM detected; the 16 GB profile assumes ~16 GB",
                   "Use micro-batch 1 and 4-bit, or drop to the 1.5B model.",
                   severity="warn")
    if props.major < 8:
        result.add("compute_capability", False,
                   f"compute capability {props.major}.{props.minor} < 8.0 (no bf16)",
                   "Set --dtype fp16 in the runner.", severity="warn")
    try:
        import bitsandbytes as bnb
        info["bitsandbytes"] = bnb.__version__
        result.add("bitsandbytes", True, f"bitsandbytes {bnb.__version__}")
    except Exception as exc:
        info["bitsandbytes"] = None
        result.add("bitsandbytes", False, f"bitsandbytes unavailable ({exc})",
                   "pip install bitsandbytes>=0.43 ; on Windows use the prebuilt wheel "
                   "matching your CUDA version.", severity="warn")
    return info


def _package_report(result: PreflightResult) -> None:
    for name, remedy in (
        ("transformers", "pip install transformers>=4.44"),
        ("peft", "pip install peft>=0.12"),
        ("accelerate", "pip install accelerate>=0.33"),
        ("datasets", "pip install datasets>=2.20"),
    ):
        try:
            module = __import__(name)
            version = getattr(module, "__version__", "?")
            result.add(f"pkg:{name}", True, f"{name} {version}")
        except ImportError:
            result.add(f"pkg:{name}", False, f"{name} missing", remedy)


def _dataset_report(result: PreflightResult, version: str | None, require_approved: bool) -> dict:
    try:
        from ..data.loader import load_dataset
        dataset = load_dataset(version)
    except Exception as exc:
        result.add("dataset", False, f"cannot load dataset: {exc}",
                   "python -m aurax.data.build --version v2")
        return {}
    integrity = dataset.verify_integrity()
    result.add("dataset_integrity", integrity["ok"],
               "hashes match manifest" if integrity["ok"] else str(integrity["problems"]),
               "Rebuild the dataset version; do not edit files in place.")

    approval = dataset.approval_state()
    if require_approved:
        ok = approval["state"] == "approved"
        result.add("dataset_approval", ok,
                   f"{approval['approved']}/{approval['total']} rows approved",
                   "Run: python -m aurax.cli data review approve --reviewer <your-name> "
                   "--all-pending")
    else:
        result.add("dataset_approval", False,
                   f"{approval['approved']}/{approval['total']} rows approved (provisional mode)",
                   "Provisional runs cannot be promoted.", severity="warn")
    return {
        "version": dataset.version,
        "rows": len(dataset.rows),
        "approval": approval,
        "integrity": integrity,
        "split_digest": dataset.manifest.get("split_digest"),
    }


def _disk_report(result: PreflightResult, minimum_gb: float = 12.0) -> dict[str, float]:
    target = Path(os.environ.get("AURAX_ARTIFACT_ROOT", str(PATHS.artifacts)))
    target.mkdir(parents=True, exist_ok=True)
    usage = shutil.disk_usage(target)
    free_gb = usage.free / 1e9
    result.add("disk", free_gb >= minimum_gb,
               f"{free_gb:.1f} GB free at {target}",
               f"Free at least {minimum_gb} GB: checkpoints for a 1.5B QLoRA run are "
               "~3 GB each and the runner keeps the last three.")
    return {"free_gb": round(free_gb, 2), "required_gb": minimum_gb}


def _model_report(result: PreflightResult, model_dir: str | None) -> dict:
    if not model_dir:
        result.add("base_model", False, "no --model-dir supplied",
                   "Point --model-dir at your local Qwen2.5-1.5B-Instruct snapshot.",
                   severity="warn")
        return {}
    path = Path(model_dir)
    if not path.exists():
        result.add("base_model", False, f"{path} does not exist",
                   "Download the snapshot once on the laptop (transformers will cache it) "
                   "or correct --model-dir.")
        return {}
    files = sorted(p.name for p in path.iterdir())
    has_config = any(f == "config.json" for f in files)
    has_weights = any(f.endswith((".safetensors", ".bin")) for f in files)
    result.add("base_model", has_config and has_weights,
               f"{len(files)} files, config={has_config}, weights={has_weights}",
               "Re-download the snapshot; it looks incomplete.")
    total_gb = sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) / 1e9
    return {"path": str(path), "files": len(files), "size_gb": round(total_gb, 2)}


def run(model_dir: str | None = None, dataset_version: str | None = None,
        require_approved: bool = True, cpu_only: bool = False) -> PreflightResult:
    result = PreflightResult()
    result.add("os", platform.system() in ("Windows", "Linux", "Darwin"),
               f"{platform.system()} {platform.release()}")
    report: dict[str, Any] = {
        "python": sys.version.split()[0],
        "cpu_count": os.cpu_count(),
    }
    try:
        import psutil
        report["ram_gb"] = round(psutil.virtual_memory().total / 1e9, 2)
        result.add("ram", psutil.virtual_memory().total / 1e9 >= 24,
                   f"{report['ram_gb']} GB RAM",
                   "32 GB is the target; below 24 GB the 3B/7B runs will thrash.",
                   severity="warn")
    except ImportError:
        result.add("ram", False, "psutil not installed", "pip install psutil", severity="warn")

    if cpu_only:
        result.add("cuda", False, "CPU-only mode requested", severity="warn")
        try:
            import torch
            report["torch"] = {"version": torch.__version__}
            result.add("torch", True, f"torch {torch.__version__} (CPU validation)")
        except ImportError:
            result.add("torch", False, "torch is not installed")
    else:
        report["torch"] = _torch_report(result)

    _package_report(result)
    report["dataset"] = _dataset_report(result, dataset_version, require_approved)
    report["disk"] = _disk_report(result)
    report["base_model"] = _model_report(result, model_dir)
    report["gates"] = {"production_qualified": False, "execution_authorized": False,
                       "auto_promote": False}
    write_json(PATHS.artifact_dir("gpu") / "preflight.json",
               {**result.as_dict(), "report": report})
    return result


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    model_dir = dataset_version = None
    require_approved = "--allow-unapproved" not in argv
    cpu_only = "--cpu" in argv
    for index, arg in enumerate(argv):
        if arg == "--model-dir" and index + 1 < len(argv):
            model_dir = argv[index + 1]
        if arg == "--dataset" and index + 1 < len(argv):
            dataset_version = argv[index + 1]
    result = run(model_dir, dataset_version, require_approved, cpu_only)
    width = max(len(c.name) for c in result.checks) + 2
    for check in result.checks:
        mark = "OK  " if check.ok else ("WARN" if check.severity == "warn" else "FAIL")
        print(f"[{mark}] {check.name:<{width}} {check.detail}")
        if not check.ok and check.remedy:
            print(f"         -> {check.remedy}")
    print()
    print("PREFLIGHT", "PASSED" if result.ok else "FAILED")
    return 0 if result.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
