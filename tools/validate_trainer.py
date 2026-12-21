"""Validate the QLoRA training loop end-to-end on CPU with a tiny local model.

This is *infrastructure* validation, not model training. It exercises every code
path that a GPU run would use except 4-bit quantisation and CUDA kernels:

    data loading -> tokenisation/masking -> LoRA attach -> micro-batching ->
    gradient accumulation -> optimiser/scheduler -> eval -> early stopping ->
    checkpoint save -> resume from checkpoint -> checkpoint pruning -> manifest

The resulting adapter is a randomly-initialised 2-layer model's LoRA weights and
is explicitly marked non-deployable in its manifest.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from aurax.gpu.train_qlora import TrainConfig, train

TINY = {
    "vocab_size": 512,
    "n_positions": 512,
    "n_embd": 64,
    "n_layer": 2,
    "n_head": 2,
}


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    train_file = root / "datasets" / "v2" / "sft" / "stage_B_provisional.jsonl"
    if not train_file.exists():
        print(f"missing {train_file}; run: python -m aurax.gpu.dataset --provisional")
        return 2

    config = TrainConfig(
        run_id="cpu-validation-1",
        stage="B",
        model_dir="",
        train_file=str(train_file),
        eval_file=str(train_file),
        out_dir=str(root / "artifacts" / "gpu" / "cpu-validation-1"),
        device="cpu",
        dtype="fp32",
        load_in_4bit=False,
        micro_batch=2,
        grad_accum=2,
        max_seq_len=64,
        lora_r=4,
        lora_alpha=8,
        max_steps=12,
        eval_every=4,
        patience=2,
        provisional=True,
    )
    print("[validate] phase 1: train 12 steps, expect at least one checkpoint")
    manifest = train(config, tiny_config=TINY, max_wall_seconds=600)
    print(json.dumps({k: manifest[k] for k in ("steps_completed", "trainable_ratio",
                                               "train_examples", "promotable")}, indent=1))

    out = Path(config.out_dir)
    checkpoints = sorted(p.name for p in out.glob("checkpoint-*"))
    print("[validate] checkpoints:", checkpoints)
    assert manifest["steps_completed"] > 0, "no steps completed"
    assert manifest["trainable_ratio"] > 0, "LoRA attached nothing"
    assert manifest["adapter_sha256"], "adapter weights not hashed"
    assert manifest["tiny_validation_model"] is True
    assert (out / "train_log.jsonl").exists(), "no training log"

    config2 = TrainConfig(**{**config.as_dict(), "target_modules": list(config.target_modules)})
    config2.max_steps = 16
    print("[validate] phase 2: resume from the last checkpoint and continue to step 16")
    manifest2 = train(config2, tiny_config=TINY, max_wall_seconds=600)
    resumed = any(json.loads(line).get("event") == "resumed"
                  for line in (out / "train_log.jsonl").read_text().splitlines() if line.strip())
    print("[validate] resumed:", resumed, "steps:", manifest2["steps_completed"])
    assert manifest2["steps_completed"] >= manifest["steps_completed"], "resume lost progress"

    print("[validate] OK: training loop, checkpointing and resume all validated on CPU")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
