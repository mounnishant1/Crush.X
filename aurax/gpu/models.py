"""Approved base-model candidates for the target laptop (RTX 4090 Laptop, 16 GB).

VRAM figures are *estimates* computed from parameter count and precision, not
measurements taken on the user's machine. They are deliberately conservative and
the preflight/trainer re-measures actual peak usage at runtime.

The Qwen2.5-1.5B-Instruct checkpoint is the model the mission brief says was
already acquired locally. Nothing here downloads anything: the trainer takes a
local snapshot directory and refuses to run if it is missing.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass
class ModelCandidate:
    key: str
    hub_id: str
    params_b: float
    default_precision: str
    context: int
    license: str
    notes: str
    #: whether it was the model already acquired for this project
    preexisting: bool = False

    def vram_estimate_gb(self, *, qlora_4bit: bool = True, lora_r: int = 16,
                         seq_len: int = 1024, batch: int = 1) -> dict[str, float]:
        """Rough training VRAM: weights + LoRA grads/optimiser + activations."""
        bytes_per_param = 0.5 if qlora_4bit else 2.0
        weights = self.params_b * bytes_per_param
        lora_params = self.params_b * (lora_r / 512.0)  # ~r/512 of params are adapted
        lora_state = lora_params * (2 + 8)  # fp16 grads + fp32 Adam states
        activations = 0.35 * seq_len * batch * 0.001 * (self.params_b ** 0.85)
        total = weights + lora_state + activations + 0.8  # cuda context overhead
        return {
            "weights_gb": round(weights, 2),
            "lora_state_gb": round(lora_state, 2),
            "activations_gb": round(activations, 2),
            "total_gb": round(total, 2),
            "fits_16gb": total < 14.5,
        }

    def as_dict(self) -> dict:
        return asdict(self)


CANDIDATES: tuple[ModelCandidate, ...] = (
    ModelCandidate(
        "qwen2.5-1.5b-instruct", "Qwen/Qwen2.5-1.5B-Instruct", 1.5, "bf16", 32768,
        "Apache-2.0",
        "The model already acquired for AURA-X. Primary Stage A-L target: fastest "
        "iteration, lowest risk of OOM on 16 GB.",
        preexisting=True,
    ),
    ModelCandidate(
        "qwen2.5-3b-instruct", "Qwen/Qwen2.5-3B-Instruct", 3.0, "bf16", 32768,
        "Qwen Research Licence",
        "Stronger reasoning; QLoRA fits 16 GB with gradient checkpointing. Evaluate "
        "only after the 1.5B adapter has a matched baseline.",
    ),
    ModelCandidate(
        "llama-3.2-3b-instruct", "meta-llama/Llama-3.2-3B-Instruct", 3.2, "bf16", 8192,
        "Llama 3.2 Community Licence",
        "Alternative 3B family for an independent architecture comparison.",
    ),
    ModelCandidate(
        "qwen2.5-7b-instruct", "Qwen/Qwen2.5-7B-Instruct", 7.6, "bf16", 32768,
        "Apache-2.0",
        "Upper bound on 16 GB: 4-bit weights only, micro-batch 1, heavy "
        "checkpointing. Expect slow steps and no room for a second GPU job.",
    ),
    ModelCandidate(
        "mistral-7b-instruct", "mistralai/Mistral-7B-Instruct-v0.3", 7.2, "bf16", 32768,
        "Apache-2.0",
        "Alternative 7B; same VRAM constraints as Qwen2.5-7B.",
    ),
)

BY_KEY = {c.key: c for c in CANDIDATES}


def table() -> list[dict]:
    return [{**c.as_dict(), "vram": c.vram_estimate_gb()} for c in CANDIDATES]


def recommend() -> dict:
    """Pick the starting model from evidence, not from size."""
    primary = BY_KEY["qwen2.5-1.5b-instruct"]
    return {
        "primary": primary.key,
        "reason": (
            "It is the model already acquired for this project, it fits comfortably in "
            "16 GB so failures are cheap to recover from, and it is the only candidate "
            "for which a matched base-vs-adapter comparison can be completed tonight. "
            "Larger models are evaluated only if the 1.5B run clears its stages."
        ),
        "escalation_order": ["qwen2.5-3b-instruct", "llama-3.2-3b-instruct",
                             "qwen2.5-7b-instruct"],
        "vram": primary.vram_estimate_gb(),
    }
