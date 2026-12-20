# CrushX AURA-X R169 Windows GPU Runner

Package: `CrushX-AURA-R169-WINDOWS-GPU.zip`
Script: `CrushX-AURA-R169-WINDOWS-GPU.ps1`

This package is **separate from application release verification**
(`CrushX-WINDOWS-MASTER-VERIFY.ps1`). Training never gates, and is never
gated by, release checks; promotion never happens from either runner.

## Contents

- `CrushX-AURA-R169-WINDOWS-GPU.ps1` — the runner (6 steps, checkpoint JSON).
- `docs/AURA-R169-GPU-RUNNER.md` — this file.
- `requirements.txt` / `requirements-gpu.txt` / `pytest.ini` — exact Python deps.
- `manifest.json` — SHA-256 of every file in the package.

The runner operates **on a full CrushX checkout** (it needs `aurax/`,
`registry/`, `datasets/`, `artifacts/`), passed via `-SourceRoot` or detected
from its own location. It does not duplicate the platform inside the zip.

## Prerequisites (Windows workstation)

1. Python ≥ 3.10 (`py -3`).
2. NVIDIA RTX 4090 + working driver/CUDA (or `-CpuOnly` for a refusal-path
   smoke — CPU runs are valid verification, never a GPU claim).
3. Python deps:
   ```powershell
   py -3 -m pip install -r requirements.txt
   py -3 -m pip install torch peft transformers accelerate   # CUDA build on Windows
   ```
4. Approved training data only (the platform refuses anything else unless
   `--provisional`, and provisional results can never be promoted).

## Run

```powershell
powershell -ExecutionPolicy Bypass -File .\CrushX-AURA-R169-WINDOWS-GPU.ps1 `
    -SourceRoot C:\src\Crush.X -RunId R169-20261220-01
# refusal-path / no-GPU verification:
powershell -ExecutionPolicy Bypass -File .\CrushX-AURA-R169-WINDOWS-GPU.ps1 -CpuOnly -SkipTraining
```

Steps: GPU preflight → registry integrity (35/86/20 + verify 141/141) →
dataset gate → training (`aurax.cli gpu train`, refusal guards run before any
heavy import) → evaluation → qualification record.

Evidence lands in `evidence/final-master/aura-r169/`
(`checkpoint.json`, `*.log`, `qualification-record.json`).

## Hard rules (enforced, not aspirational)

- No promotion, no deploy, no release — human approval stays required.
- Unqualified adapters stay unqualified (`production_qualified:false` is
  preserved until a real qualified run says otherwise).
- Refusals are recorded as outcomes, never bypassed.
- R166 artifacts and evidence are preserved untouched.
