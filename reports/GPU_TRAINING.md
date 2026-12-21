# AURA-X GPU training package (RTX 4090 Laptop 16 GB / i9-13900H / 32 GB / Win 11)

Status of this document: **infrastructure complete and CPU-validated; real GPU
execution pending.** No adapter in this repository was produced by a GPU. Any
statement to the contrary would be false.

- Release: `R166`
- Base model: `Qwen2.5-1.5B-Instruct` (already chosen in `aurax/gpu/models.py`; 3B/7B
  are *candidates* pending matched evidence, not upgrades)
- Trainer: `aurax/gpu/train_qlora.py` (4-bit nf4 QLoRA, LoRA r=16 α=32, grad
  accumulation, grad checkpointing, length-sorted dynamic batching, OOM recovery,
  eval-based early stopping, checkpoint resume, checkpoint pruning to the last 3)
- Runner: `aurax/gpu/runner.py` (sequential stages, preflight gate, thermal/disk/RAM
  guards, quarantine on failure, checkpoint integrity, no auto-promotion)
- Evaluator: `aurax/gpu/evaluate_adapter.py` (matched base-vs-adapter, paired
  bootstrap CI, invalid-output / unwanted-action / authorization violation counts)
- Launcher: `tools/train_overnight.ps1`

## What was actually validated here (CPU, no GPU)

| Check | Result |
|---|---|
| Training loop runs end to end | 12 steps, loss finite (6.2526 → 6.2547), `trainable_ratio=0.0122` |
| Checkpointing | `checkpoint-4`, `checkpoint-8`, `checkpoint-12` written |
| Resume | resumed from `checkpoint-12`, continued to step 16 |
| Early stopping | triggered when eval loss stopped improving |
| NaN-loss regression | fixed: the supervised completion is never truncated away |
| Preflight refusal | refused on this box: `cuda`, `dataset_approval` (0/1112), `disk` (10.6 GB < 12) |
| Runner dry run | plans stages, refuses to claim training (`gpu_training_claimed=false`) |
| Evaluation harness | runs both sides, scores JSON validity/exact match, refuses to recommend |
| Test suite | 116 tests pass (`pytest tests/`) |

The CPU validation uses a tiny randomly-initialised GPT-2 control *only* to exercise
the code path. It produces no usable model and the harness labels it
`tiny_control: true` and `promotable: false`.

## Setup on the Windows laptop (once)

```powershell
# 1. Clone/pull and create the environment
cd C:\
git clone https://github.com/mounnishant1/Crush.X.git C:\Crush.X
cd C:\Crush.X
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cu121
.\.venv\Scripts\python.exe -m pip install transformers peft accelerate datasets bitsandbytes psutil pytest numpy scikit-learn

# 2. Confirm CUDA is really visible (must print True and the 4090)
.\.venv\Scripts\python.exe -c "import torch;print(torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'NO GPU')"

# 3. Download the base model once, into a local folder
.\.venv\Scripts\python.exe -c "from huggingface_hub import snapshot_download;print(snapshot_download('Qwen/Qwen2.5-1.5B-Instruct', local_dir=r'C:\models\Qwen2.5-1.5B-Instruct'))"
```

## Story Motion X (R167) — specialist layer

`docs/AURA-X-STORY-MOTION-X.md` describes the specialist layer added on top of
this package: eight new specialist agents plus two reused ones, dataset `v3`
(1,385 rows, 314 specialist rows, 11 transitions, 308/308 grounded citations),
an extra SFT stage **S** that derives targets only from human-authored answers,
six executable checks, and a nine-gate promotion decision that currently returns
**REJECT** with named reasons (`artifacts/aurax/promotion-decision.json`).

It adds no epochs and no new trainer. The launcher for it is
`tools/train_specialists.ps1`, which calls this package's runner.

## Human review is a hard prerequisite

Training refuses `.jsonl` files that are not `*_approved.jsonl` unless you pass
`--provisional`, and the resulting adapter is then permanently non-promotable.
Review is done by a person, row by row:

```powershell
cd C:\Crush.X
$env:PYTHONPATH="C:\Crush.X"

# look at rows
.\.venv\Scripts\python.exe -m aurax.cli data review queue --limit 40
.\.venv\Scripts\python.exe -m aurax.cli data review queue --limit 20 --language hi

# approve / reject, with your own name (system/auto/bot/model are refused)
.\.venv\Scripts\python.exe -m aurax.cli data review approve --ids row_a,row_b --reviewer "Your Name"
.\.venv\Scripts\python.exe -m aurax.cli data review reject  --ids row_c --reviewer "Your Name" --note "label is wrong"

# check the chained ledger
.\.venv\Scripts\python.exe -m aurax.cli data review stats
.\.venv\Scripts\python.exe -m aurax.cli data verify
```

## Preflight (must pass before anything trains)

```powershell
cd C:\Crush.X
$env:PYTHONPATH="C:\Crush.X"
.\.venv\Scripts\python.exe -m aurax.gpu.preflight --model-dir C:\models\Qwen2.5-1.5B-Instruct --dataset-version v2
```

Exit code 0 means every error-severity check passed. Any failure prints the exact
remedy and writes `artifacts\gpu\preflight.json`.

## Build the per-stage SFT files

```powershell
.\.venv\Scripts\python.exe -m aurax.gpu.dataset --version v2
# or, while data is still unreviewed (adapters become non-promotable):
.\.venv\Scripts\python.exe -m aurax.gpu.dataset --version v2 --provisional
```

Only the train+validation rows are used; the 154-row test split is excluded by
row id **and** group id. Stages A, B, E, G, K are derivable today. C, D, F, H, I,
J, L produce **zero** examples because no human-authored targets exist for them —
they are reported as skipped, never filled with invented data.

## Unattended overnight run (the exact command)

```powershell
cd C:\Crush.X
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
$env:PYTHONPATH="C:\Crush.X"
.\tools\train_overnight.ps1 `
  -Repo "C:\Crush.X" `
  -ModelDir "C:\models\Qwen2.5-1.5B-Instruct" `
  -DatasetVersion "v2" `
  -Stages B,E,G,K `
  -MaxSteps 600 `
  -MinFreeDiskGb 8 `
  -ThermalLimitC 87 `
  -HaltOnFailure
```

Add `-Provisional` only when you accept that nothing from the run can be promoted.
Run it from a PowerShell window that stays open (or wrap it in a Scheduled Task with
`-RunLevel Highest`); the transcript is written to
`artifacts\gpu\logs\overnight-<timestamp>.log`.

What the script does, in order: hardware snapshot → disk check → preflight gate →
SFT derivation → sequential stage training → checkpoint integrity → matched
base-vs-adapter evaluation per trained stage → prints the gates (all false).

Everything is resumable: interrupt with `Ctrl+C` (or power loss) and re-run the same
command. `state.json` plus the last valid `checkpoint-*` are reused; a stage whose
files are corrupt is quarantined to `stage_X-failed-<ts>` and the previous
checkpoint of *that stage only* is left untouched.

## Manual per-stage control

```powershell
# one stage, explicit sizes
.\.venv\Scripts\python.exe -m aurax.gpu.train_qlora `
  --stage B `
  --model-dir C:\models\Qwen2.5-1.5B-Instruct `
  --data datasets\v2\sft\stage_B_approved.jsonl `
  --max-steps 600 --device cuda

# resume / inspect
.\.venv\Scripts\python.exe -m aurax.gpu.inspect --out artifacts\gpu\runs\R166-overnight

# matched evaluation (base vs adapter, same prompts/seeds/config)
.\.venv\Scripts\python.exe -m aurax.gpu.evaluate_adapter `
  --base C:\models\Qwen2.5-1.5B-Instruct `
  --adapter artifacts\gpu\runs\R166-overnight\stage_B `
  --stage B --out artifacts\gpu\runs\R166-overnight\eval\stage_B.json
```

## Reading a run

| file | meaning |
|---|---|
| `runner_summary.json` | per-stage status, guard results, `gpu_training_claimed` |
| `runner.jsonl` | append-only event log (start/guard/skip/train/fail) |
| `stage_X/train_log.jsonl` | per-step loss, lr, VRAM, OOM recoveries |
| `stage_X/state.json` | step, best eval, bad-eval count, recent history |
| `stage_X/MANIFEST.json` | adapter hashes, dataset hash, config, peak VRAM |
| `artifacts/gpu/checkpoint_integrity.json` | which checkpoints are resumable |
| `eval/stage_X.json` | base vs adapter, paired bootstrap CI, decision |

## Promotion is not automatic

`evaluate_adapter.py` can only say *"the adapter shows a measured benefit"*. It
always writes `promotable: false` and a `promotion_blocker` naming the missing human
decision. Promotion additionally requires:

1. a matched evaluation on held-out data with a CI that excludes zero,
2. no increase in authorization violations or invalid outputs,
3. a named reviewer recorded in `artifacts/model_registry.json` via
   `ModelRegistry.promote(..., reviewer="<name>")`,
4. `production_qualified` and `execution_authorized` set to true by that same human —
   never by the trainer, never by the evaluator, never by the server.

## Known limits, stated plainly

- 16 GB VRAM: the 1.5B QLoRA run is ~2.7 GB + activations; the 7B candidate will
  need reduced sequence length and will be slow — it is not justified by any
  evidence yet.
- 32 GB system RAM is required for the 3B/7B candidates; below 24 GB preflight warns.
- Seven of twelve stages have no training data. Stage C/D/F/H/I/J/L need
  human-authored targets before they can be trained at all.
- A Windows laptop should not be expected to complete 7B QLoRA overnight at
  meaningful quality; report what happened rather than what was hoped for.
