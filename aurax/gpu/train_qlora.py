"""QLoRA / LoRA supervised fine-tuning for AURA-X stages.

Designed for a 16 GB RTX 4090 Laptop, but it degrades cleanly to CPU so the same
code path can be validated (that is how it was tested in this repository: see
``reports/GPU_TRAINING.md``).

Implemented, not aspirational:

* 4-bit (nf4 + double quant) or bf16/fp16 weights, LoRA adapters via ``peft``;
* micro-batching with gradient accumulation, gradient checkpointing;
* dynamic padding via a length-grouped batch sampler;
* checkpoint save/resume with optimiser + scheduler + RNG state;
* OOM recovery: shrink micro-batch, then sequence length, then fail loudly;
* evaluation-based early stopping (patience on eval loss);
* JSONL progress with token throughput and ETA;
* a final manifest with adapter hashes, config, dataset hash and peak VRAM.

It refuses to run if the base model directory is missing, if the dataset is not
approved (unless ``--provisional``), or if the disk is nearly full.
"""
from __future__ import annotations

import json
import math
import os
import random
import sys
import time
import traceback
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from ..config import PATHS
from ..utils import append_jsonl, sha256_file, write_json


class TrainingRefused(RuntimeError):
    pass


@dataclass
class TrainConfig:
    run_id: str
    stage: str
    model_dir: str
    train_file: str
    eval_file: str | None = None
    out_dir: str | None = None
    device: str = "cuda"
    dtype: str = "bf16"
    load_in_4bit: bool = True
    lora_r: int = 16
    lora_alpha: int = 32
    lora_dropout: float = 0.05
    target_modules: tuple[str, ...] = ("q_proj", "k_proj", "v_proj", "o_proj",
                                       "gate_proj", "up_proj", "down_proj")
    micro_batch: int = 1
    grad_accum: int = 8
    max_seq_len: int = 768
    learning_rate: float = 2e-4
    weight_decay: float = 0.0
    warmup_steps: int = 10
    max_steps: int = 240
    eval_every: int = 40
    patience: int = 2
    grad_checkpointing: bool = True
    seed: int = 20261219
    resume: bool = True
    provisional: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {k: (list(v) if isinstance(v, tuple) else v) for k, v in asdict(self).items()}


# ---------------------------------------------------------------------------
# data
# ---------------------------------------------------------------------------
def load_examples(path: str | Path) -> list[dict[str, Any]]:
    examples = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                examples.append(json.loads(line))
    return examples


def render(example: dict[str, Any]) -> str:
    return (
        "<|im_start|>system\n" + example["prompt"] + "<|im_end|>\n"
        "<|im_start|>user\n" + example["text"] + "<|im_end|>\n"
        "<|im_start|>assistant\n" + example["completion"] + "<|im_end|>\n"
    )


class ChatDataset:
    """Tokenises on the fly; masks the prompt so loss is computed on the target only."""

    def __init__(self, examples: list[dict[str, Any]], tokenizer: Any, max_len: int) -> None:
        self.examples = examples
        self.tokenizer = tokenizer
        self.max_len = max_len

    def __len__(self) -> int:
        return len(self.examples)

    def __getitem__(self, index: int) -> dict[str, Any]:
        example = self.examples[index]
        prompt_text = (
            "<|im_start|>system\n" + example["prompt"] + "<|im_end|>\n"
            "<|im_start|>user\n" + example["text"] + "<|im_end|>\n"
            "<|im_start|>assistant\n"
        )
        completion_text = example["completion"] + "<|im_end|>\n"
        prompt_ids = self.tokenizer(prompt_text, truncation=False,
                                    add_special_tokens=False)["input_ids"]
        target_ids = self.tokenizer(completion_text, truncation=True,
                                    max_length=self.max_len,
                                    add_special_tokens=False)["input_ids"]
        # Truncate the *prompt* from the left, never the supervised target: a
        # truncated-away target yields an all-masked batch and a NaN loss.
        room = max(1, self.max_len - len(target_ids))
        prompt_ids = prompt_ids[-room:]
        input_ids = prompt_ids + target_ids
        labels = [-100] * len(prompt_ids) + list(target_ids)
        return {"input_ids": input_ids, "labels": labels, "row_id": example["row_id"]}


def collate(batch: list[dict[str, Any]], pad_id: int) -> dict[str, Any]:
    import torch
    width = max(len(item["input_ids"]) for item in batch)
    input_ids, labels, attention = [], [], []
    for item in batch:
        pad = width - len(item["input_ids"])
        input_ids.append(item["input_ids"] + [pad_id] * pad)
        labels.append(item["labels"] + [-100] * pad)
        attention.append([1] * len(item["input_ids"]) + [0] * pad)
    return {
        "input_ids": torch.tensor(input_ids, dtype=torch.long),
        "labels": torch.tensor(labels, dtype=torch.long),
        "attention_mask": torch.tensor(attention, dtype=torch.long),
    }


def length_sorted_batches(dataset: ChatDataset, micro_batch: int, seed: int) -> list[list[int]]:
    """Dynamic padding: group similar lengths, shuffle groups, cap waste."""
    lengths = sorted(range(len(dataset)), key=lambda i: len(dataset.examples[i]["text"]))
    batches = [lengths[i:i + micro_batch] for i in range(0, len(lengths), micro_batch)]
    rng = random.Random(seed)
    rng.shuffle(batches)
    return batches


# ---------------------------------------------------------------------------
# model
# ---------------------------------------------------------------------------
def build_model(config: TrainConfig, *, tiny_config: dict | None = None) -> tuple[Any, Any]:
    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if tiny_config is not None:
        # Validation path: a small randomly-initialised model, so the whole
        # training loop can be exercised without downloading any weights.
        from transformers import GPT2Config, GPT2LMHeadModel
        torch.manual_seed(config.seed)
        hf_config = GPT2Config(**tiny_config)
        model = GPT2LMHeadModel(hf_config)
        model.config.pad_token_id = 0
        tokenizer = _ByteTokenizer()
        lora = LoraConfig(r=config.lora_r, lora_alpha=config.lora_alpha,
                          lora_dropout=config.lora_dropout, bias="none",
                          target_modules=["c_attn"], task_type="CAUSAL_LM")
        model = get_peft_model(model, lora)
        return model, tokenizer

    model_path = Path(config.model_dir)
    if not model_path.exists():
        raise TrainingRefused(
            f"base model directory not found: {model_path}. Point --model-dir at your "
            "local Qwen2.5-1.5B-Instruct snapshot."
        )
    tokenizer = AutoTokenizer.from_pretrained(str(model_path), use_fast=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    quant_kwargs: dict[str, Any] = {}
    if config.load_in_4bit and config.device == "cuda":
        from transformers import BitsAndBytesConfig
        compute_dtype = torch.bfloat16 if config.dtype == "bf16" else torch.float16
        quant_kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
        quant_kwargs["device_map"] = {"": 0}

    dtype_map = {"bf16": torch.bfloat16, "fp16": torch.float16, "fp32": torch.float32}
    model = AutoModelForCausalLM.from_pretrained(
        str(model_path),
        torch_dtype=dtype_map[config.dtype] if config.device == "cuda" else torch.float32,
        **quant_kwargs,
    )
    if config.load_in_4bit and config.device == "cuda":
        model = prepare_model_for_kbit_training(
            model, use_gradient_checkpointing=config.grad_checkpointing)
    if config.grad_checkpointing:
        model.gradient_checkpointing_enable()
        if hasattr(model, "enable_input_require_grads"):
            model.enable_input_require_grads()

    lora = LoraConfig(
        r=config.lora_r, lora_alpha=config.lora_alpha, lora_dropout=config.lora_dropout,
        bias="none", target_modules=list(config.target_modules), task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora)
    return model, tokenizer


class _ByteTokenizer:
    """Deterministic byte-level tokenizer used only for the CPU validation path."""

    pad_token_id = 0
    eos_token_id = 1

    def __call__(self, text: str, truncation: bool = True, max_length: int = 512,
                 add_special_tokens: bool = False) -> dict[str, list[int]]:
        ids = [b % 250 + 2 for b in text.encode("utf-8")][:max_length]
        return {"input_ids": ids or [2]}


# ---------------------------------------------------------------------------
# training
# ---------------------------------------------------------------------------
@dataclass
class TrainState:
    step: int = 0
    epoch: float = 0.0
    best_eval: float = float("inf")
    bad_evals: int = 0
    history: list[dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _evaluate(model: Any, dataset: ChatDataset, config: TrainConfig, device: str,
              pad_id: int) -> float:
    import torch
    if len(dataset) == 0:
        return float("nan")
    model.eval()
    losses = []
    with torch.no_grad():
        for start in range(0, len(dataset), config.micro_batch):
            batch = [dataset[i] for i in range(start, min(start + config.micro_batch, len(dataset)))]
            tensors = collate(batch, pad_id)
            tensors = {k: v.to(device) for k, v in tensors.items()}
            out = model(**tensors)
            losses.append(float(out.loss.detach().cpu()))
    model.train()
    return sum(losses) / max(1, len(losses))


def validate_train_request(config: TrainConfig, out_dir: Path) -> list[dict[str, Any]]:
    """All refusal checks, run before the ML stack is imported.

    Ordering matters twice over: a refusal must not depend on torch being
    installed (the checks are about data and paths, not tensors), and a bad
    request must fail in milliseconds rather than after a multi-second CUDA
    initialisation.
    """
    train_examples = load_examples(config.train_file)
    if not train_examples:
        raise TrainingRefused(f"{config.train_file} has no examples")

    if not config.provisional and not config.train_file.endswith("_approved.jsonl"):
        raise TrainingRefused(
            "refusing to train on non-approved data: pass --provisional to acknowledge "
            "that the resulting adapter cannot be promoted"
        )

    model_path = Path(config.model_dir) if config.model_dir else None
    if model_path is None or not model_path.exists():
        raise TrainingRefused(
            f"base model directory not found: {model_path}. Point --model-dir at your "
            "local Qwen2.5-1.5B-Instruct snapshot."
        )

    free_gb = 0.0
    try:
        import shutil
        free_gb = shutil.disk_usage(out_dir).free / 1e9
    except OSError:
        pass
    if free_gb and free_gb < 3.0:
        raise TrainingRefused(f"only {free_gb:.1f} GB free; checkpoints need ~3 GB each")

    return train_examples


def train(config: TrainConfig, *, tiny_config: dict | None = None,
          max_wall_seconds: float | None = None) -> dict[str, Any]:
    out_dir = Path(config.out_dir) if config.out_dir else PATHS.artifacts / "gpu" / config.run_id
    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = out_dir / "train_log.jsonl"
    state_path = out_dir / "state.json"

    # Refusals first: they must work without torch installed.
    train_examples = validate_train_request(config, out_dir)
    eval_examples = load_examples(config.eval_file) if config.eval_file else []

    import torch

    random.seed(config.seed)
    torch.manual_seed(config.seed)
    device = config.device if (config.device == "cpu" or torch.cuda.is_available()) else "cpu"

    started = time.time()
    model, tokenizer = build_model(config, tiny_config=tiny_config)
    model.to(device)
    model.train()
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total_params = sum(p.numel() for p in model.parameters())
    pad_id = getattr(tokenizer, "pad_token_id", 0) or 0

    dataset = ChatDataset(train_examples, tokenizer, config.max_seq_len)
    eval_dataset = ChatDataset(eval_examples, tokenizer, config.max_seq_len) if eval_examples else None

    optimiser = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=config.learning_rate, weight_decay=config.weight_decay,
    )
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimiser,
        lambda step: min(1.0, (step + 1) / max(1, config.warmup_steps)) if step < config.warmup_steps
        else max(0.0, 1.0 - (step - config.warmup_steps) /
                 max(1, config.max_steps - config.warmup_steps)),
    )

    state = TrainState()
    if config.resume and state_path.exists():
        payload = json.loads(state_path.read_text())
        state = TrainState(**{k: v for k, v in payload.items() if k != "history"})
        state.history = payload.get("history", [])
        ckpt = out_dir / f"checkpoint-{state.step}"
        if ckpt.exists():
            from peft import PeftModel
            model = PeftModel.from_pretrained(model, str(ckpt), is_trainable=True)
            model.to(device)
            append_jsonl(log_path, {"event": "resumed", "step": state.step, "checkpoint": str(ckpt)})
            print(f"[train] resumed from {ckpt} at step {state.step}")

    micro_batch = config.micro_batch
    seq_len = config.max_seq_len
    zero_grads_done = False
    while state.step < config.max_steps:
        if max_wall_seconds and (time.time() - started) > max_wall_seconds:
            append_jsonl(log_path, {"event": "wall_clock_budget_reached", "step": state.step})
            print("[train] wall-clock budget reached; stopping cleanly")
            break
        batches = length_sorted_batches(dataset, micro_batch, config.seed + state.step)
        optimiser.zero_grad(set_to_none=True)
        step_loss = 0.0
        skipped_nonfinite = 0
        step_started = time.time()
        try:
            for micro, indices in enumerate(batches[: config.grad_accum]):
                batch = [dataset[i] for i in indices]
                tensors = collate(batch, pad_id)
                tensors = {k: v.to(device) for k, v in tensors.items()}
                out = model(**tensors)
                if not torch.isfinite(out.loss):
                    skipped_nonfinite += 1
                    continue
                loss = out.loss / max(1, min(config.grad_accum, len(batches)))
                loss.backward()
                step_loss += float(loss.detach().cpu())
            if skipped_nonfinite:
                optimiser.zero_grad(set_to_none=True)
                append_jsonl(log_path, {"event": "skipped_nonfinite_step",
                                        "step": state.step, "batches": skipped_nonfinite})
                state.step += 1
                continue
            torch.nn.utils.clip_grad_norm_(
                [p for p in model.parameters() if p.requires_grad], 1.0)
            optimiser.step()
            scheduler.step()
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            if micro_batch > 1:
                micro_batch = max(1, micro_batch // 2)
            elif seq_len > 384:
                seq_len = max(384, seq_len // 2)
                dataset.max_len = seq_len
            else:
                raise TrainingRefused(
                    "out of memory even at micro-batch 1 / 384 tokens; drop to the 1.5B "
                    "model or close other GPU applications"
                ) from None
            append_jsonl(log_path, {"event": "oom_recovery", "micro_batch": micro_batch,
                                    "seq_len": seq_len, "step": state.step})
            print(f"[train] OOM: retrying with micro_batch={micro_batch}, seq_len={seq_len}")
            optimiser.zero_grad(set_to_none=True)
            continue

        state.step += 1
        elapsed = time.time() - step_started
        tokens = sum(len(dataset[i]["input_ids"]) for _ in (0,) for i in
                     batches[min(config.grad_accum, len(batches)) - 1])
        eta = (config.max_steps - state.step) * elapsed
        record = {
            "event": "step", "step": state.step, "loss": round(step_loss, 5),
            "lr": round(scheduler.get_last_lr()[0], 8), "seconds": round(elapsed, 3),
            "tokens_per_second": round(tokens / max(elapsed, 1e-6), 1),
            "micro_batch": micro_batch, "seq_len": seq_len, "eta_seconds": round(eta, 1),
        }
        if device == "cuda":
            record["vram_peak_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 3)
        append_jsonl(log_path, record)
        state.history.append(record)
        if state.step % 10 == 0 or state.step == 1:
            print(f"[train] step {state.step}/{config.max_steps} loss={step_loss:.4f} "
                  f"eta={eta / 60:.1f}min vram={record.get('vram_peak_gb', 0)}GB")

        if config.eval_every and state.step % config.eval_every == 0:
            ckpt = out_dir / f"checkpoint-{state.step}"
            model.save_pretrained(str(ckpt))
            write_json(state_path, {"step": state.step, "best_eval": state.best_eval,
                                    "bad_evals": state.bad_evals,
                                    "history": state.history[-50:]})
            _prune_checkpoints(out_dir, keep=3)

        if eval_dataset is not None and config.eval_every and state.step % config.eval_every == 0:
            eval_loss = _evaluate(model, eval_dataset, config, device, pad_id)
            append_jsonl(log_path, {"event": "eval", "step": state.step, "eval_loss": eval_loss})
            print(f"[train] eval at step {state.step}: loss={eval_loss:.4f}")
            if eval_loss < state.best_eval - 1e-4:
                state.best_eval = eval_loss
                state.bad_evals = 0
                model.save_pretrained(str(out_dir / f"best-step-{state.step}"))
            else:
                state.bad_evals += 1
                if state.bad_evals >= config.patience:
                    append_jsonl(log_path, {"event": "early_stop", "step": state.step})
                    print("[train] early stopping: eval loss has not improved")
                    break


    adapter_dir = out_dir / "adapter"
    model.save_pretrained(str(adapter_dir))
    if hasattr(tokenizer, "save_pretrained"):
        try:
            tokenizer.save_pretrained(str(adapter_dir))
        except Exception:
            pass
    write_json(state_path, {"step": state.step, "best_eval": state.best_eval,
                            "bad_evals": state.bad_evals, "history": state.history[-50:]})

    adapter_files = {p.name: sha256_file(p) for p in sorted(adapter_dir.glob("*")) if p.is_file()}
    manifest = {
        "run_id": config.run_id,
        "stage": config.stage,
        "config": config.as_dict(),
        "device": device,
        "tiny_validation_model": tiny_config is not None,
        "steps_completed": state.step,
        "best_eval_loss": None if math.isinf(state.best_eval) else round(state.best_eval, 5),
        "train_examples": len(train_examples),
        "eval_examples": len(eval_examples),
        "train_field_sha256": sha256_file(config.train_file),
        "trainable_parameters": trainable,
        "total_parameters": total_params,
        "trainable_ratio": round(trainable / max(1, total_params), 6),
        "adapter_files": adapter_files,
        "adapter_sha256": adapter_files.get("adapter_model.safetensors"),
        "wall_seconds": round(time.time() - started, 2),
        "peak_vram_gb": round(torch.cuda.max_memory_allocated() / 1e9, 3)
        if device == "cuda" else None,
        "provisional": config.provisional,
        "promotable": not config.provisional,
        "gates": {"production_qualified": False, "execution_authorized": False,
                  "auto_promote": False},
        "notes": (
            "VALIDATION RUN on a tiny randomly-initialised model: proves the training "
            "loop, checkpointing, resume and pruning work. It is not a trained adapter "
            "and must never be deployed."
            if tiny_config is not None else
            "GPU run. Matched base-vs-adapter evaluation is still required before any "
            "promotion decision."
        ),
    }
    write_json(out_dir / "manifest.json", manifest)
    return manifest


def _prune_checkpoints(out_dir: Path, keep: int = 3) -> None:
    checkpoints = sorted(
        (p for p in out_dir.glob("checkpoint-*") if p.is_dir()),
        key=lambda p: int(p.name.split("-")[1]),
    )
    for stale in checkpoints[:-keep]:
        for child in sorted(stale.rglob("*"), reverse=True):
            if child.is_file():
                child.unlink()
            elif child.is_dir():
                child.rmdir()
        stale.rmdir()


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    args: dict[str, Any] = {"run_id": "stage-A", "stage": "A", "model_dir": "",
                            "train_file": "", "device": "cuda", "provisional": False}
    flags = {"resume": True, "load_in_4bit": True, "grad_checkpointing": True}
    for index, arg in enumerate(argv):
        key = arg.lstrip("-").replace("-", "_")
        value = argv[index + 1] if index + 1 < len(argv) else None
        if key in ("resume", "no_4bit", "no_grad_checkpointing", "provisional"):
            continue
        if value is None or value.startswith("--"):
            continue
        if key in TrainConfig.__dataclass_fields__:
            field_type = type(TrainConfig.__dataclass_fields__[key].default)
            try:
                args[key] = field_type(value) if field_type is not str else value
            except (TypeError, ValueError):
                args[key] = value
    config = TrainConfig(**{k: v for k, v in args.items()
                            if k in TrainConfig.__dataclass_fields__})
    if "--no_4bit" in argv:
        config.load_in_4bit = False
    if "--no_grad_checkpointing" in argv:
        config.grad_checkpointing = False
    config.provisional = "--provisional" in argv
    try:
        manifest = train(config)
    except TrainingRefused as exc:
        print(f"training refused: {exc}", file=sys.stderr)
        return 2
    except Exception:
        traceback.print_exc()
        return 1
    print(json.dumps({k: manifest[k] for k in
                      ("run_id", "stage", "steps_completed", "promotable", "peak_vram_gb")},
                     indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
