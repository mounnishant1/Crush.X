<#
.SYNOPSIS
  CrushX AURA-X R169 Windows GPU training + qualification runner.

.DESCRIPTION
  SEPARATE from application release verification (CrushX-WINDOWS-MASTER-VERIFY.ps1).
  This runner only touches the AURA-X training/qualification platform:
    1. GPU preflight        (RTX 4090 + CUDA + torch CUDA + disk headroom)
    2. Registry integrity   (35 agents / 86 capabilities / 20 engines, verify())
    3. Dataset gate         (approved data only; provisional stays unpromotable)
    4. Training run         (stage plan from aurax gpu plan; refusal paths first)
    5. Evaluation           (held-out metrics recorded to artifacts/)
    6. Qualification verdict(honest report; NEVER auto-promotes, NEVER deploys)

  Hard rules enforced by the platform itself and re-asserted here:
    - unqualified adapters are never promoted;
    - non-approved training data is refused unless --provisional (and
      provisional results can never be promoted);
    - human approval gates stay in front of any promotion or release use.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\CrushX-AURA-R169-WINDOWS-GPU.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\CrushX-AURA-R169-WINDOWS-GPU.ps1 -RunId R169-cpu-r1 -CpuOnly
#>
[CmdletBinding()]
param(
    [string]$SourceRoot = '',
    [string]$RunId = '',
    [switch]$CpuOnly,
    [switch]$SkipTraining,
    [int]$MaxSteps = 0,
    [string]$ModelDir = '',
    [string]$DataFile = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $SourceRoot) {
    $here = Split-Path -Parent $MyInvocation.MyCommand.Path
    foreach ($candidate in @($here, (Split-Path -Parent $here))) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'aurax\cli.py')) { $SourceRoot = $candidate; break }
    }
}
if (-not $SourceRoot -or -not (Test-Path -LiteralPath (Join-Path $SourceRoot 'aurax\cli.py'))) {
    throw 'CrushX source root not found. Pass -SourceRoot <path-to-CrushX-checkout> (must contain aurax\cli.py).'
}
$SourceRoot = (Resolve-Path -LiteralPath $SourceRoot).Path
# All python invocations run from the source root so `python -m aurax.cli`
# resolves regardless of the caller's working directory.
Push-Location $SourceRoot
$EvidenceRoot = Join-Path $SourceRoot 'evidence\final-master\aura-r169'
New-Item -ItemType Directory -Force -Path $EvidenceRoot | Out-Null
if (-not $RunId) { $RunId = 'R169-' + (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss') }

$py = $null
foreach ($candidate in @('py', 'python')) { $c = Get-Command $candidate -ErrorAction SilentlyContinue; if ($c) { $py = $c; break } }
if (-not $py) { throw 'Python not found (py -3 / python).' }
function Invoke-Py([string[]]$Arguments, [string]$LogName, [int]$TimeoutMin = 120) {
    $prefix = if ($py.Name -eq 'py') { @('-3') } else { @() }
    $log = Join-Path $EvidenceRoot $LogName
    $p = Start-Process -FilePath $py.Source -ArgumentList ($prefix + $Arguments) -NoNewWindow -PassThru `
        -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    if (-not $p.WaitForExit($TimeoutMin * 60000)) { try { $p.Kill() } catch { }; throw "$LogName exceeded $TimeoutMin minutes." }
    return $p.ExitCode
}

$results = [ordered]@{}
function Set-Step([string]$Key, [string]$Status, [string]$Detail) {
    $results[$Key] = [pscustomobject]@{ status = $Status; detail = $Detail }
    Write-Host ("[{0}] {1} → {2}: {3}" -f (Get-Date).ToString('HH:mm:ss'), $Key, $Status, $Detail)
    [pscustomobject]@{ runId = $RunId; updatedAt = (Get-Date).ToUniversalTime().ToString('o'); steps = ([pscustomobject]$results) } |
        ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $EvidenceRoot 'checkpoint.json') -Encoding utf8
}

Write-Host "AURA-X GPU runner — run=$RunId root=$SourceRoot cpuOnly=$CpuOnly"

# 1. GPU preflight -----------------------------------------------------------
if ($CpuOnly) {
    Set-Step 'gpu-preflight' 'passed' 'CpuOnly explicitly requested — CUDA not required for this run'
} else {
    $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
    if (-not $smi) { Set-Step 'gpu-preflight' 'failed' 'nvidia-smi not found — RTX 4090 workstation required (or rerun with -CpuOnly)'; exit 1 }
    $name = (& nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1)
    if ($name -notmatch '4090') { Set-Step 'gpu-preflight' 'failed' "expected RTX 4090, found '$name' (or rerun with -CpuOnly)"; exit 1 }
    $exit = Invoke-Py @('-c', 'import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0))') 'gpu-preflight.log' 10
    if ($exit -ne 0) { Set-Step 'gpu-preflight' 'failed' 'torch cannot see CUDA — check driver/CUDA install (or -CpuOnly)'; exit 1 }
    Set-Step 'gpu-preflight' 'passed' "$name CUDA visible to torch"
}

# 2. Registry integrity ------------------------------------------------------
$exit = Invoke-Py @('-c', 'from aurax.registry import load; from aurax.registry.verify import verify, report; r=load(strict=True); res=verify(r); rep=report(r,res,out_path="registry/evidence_report.json"); print(f"{rep.checked} checked, {rep.failed} failed"); raise SystemExit(1 if rep.failed else 0)') 'registry-verify.log' 10
if ($exit -ne 0) { Set-Step 'registry' 'failed' 'registry verify() reported failures — see registry-verify.log'; exit 1 }
Set-Step 'registry' 'passed' ((Get-Content -LiteralPath (Join-Path $EvidenceRoot 'registry-verify.log') -Raw).Trim())

# 3. Dataset gate ------------------------------------------------------------
$datasetArgs = @('-m', 'aurax.cli', 'gpu', 'dataset')
$exit = Invoke-Py $datasetArgs 'dataset.log' 30
if ($exit -ne 0) { Set-Step 'dataset' 'failed' 'dataset gate failed (approved data required) — see dataset.log'; exit 1 }
Set-Step 'dataset' 'passed' 'dataset gate ok (approved data only)'

# 4. Training (refusals run before any heavy import; no promotion, ever) -----
if ($SkipTraining) {
    Set-Step 'train' 'skipped' 'operator selected -SkipTraining'
} else {
    $trainArgs = @('-m', 'aurax.cli', 'gpu', 'train', '--stage', 'B')
    if ($ModelDir) { $trainArgs += @('--model-dir', $ModelDir) }
    if ($DataFile) { $trainArgs += @('--data', $DataFile) }
    if ($MaxSteps -gt 0) { $trainArgs += @('--max-steps', [string]$MaxSteps) }
    $exit = Invoke-Py $trainArgs "train-$RunId.log" 720
    if ($exit -ne 0) {
        # Refusals (non-approved data, missing model dir, disk floor) are honest
        # outcomes: recorded, never bypassed.
        Set-Step 'train' 'failed' "training exited $exit — refusal or error recorded in train-$RunId.log (nothing was promoted)"
        exit 1
    }
    Set-Step 'train' 'passed' "training run completed (run id=$RunId); artifacts under artifacts/gpu/"
}

# 5. Evaluation --------------------------------------------------------------
$exit = Invoke-Py @('-m', 'aurax.cli', 'gpu', 'eval') 'eval.log' 60
if ($exit -ne 0) { Set-Step 'eval' 'failed' 'evaluation failed — see eval.log'; exit 1 }
Set-Step 'eval' 'passed' 'held-out evaluation recorded to artifacts/'

# 6. Qualification verdict (honest; auto-promote stays false) ----------------
$exit = Invoke-Py @('-c', @'
import json, pathlib, sys
out = {}
rp = pathlib.Path("reports/FINAL_QUALIFICATION.md")
out["existingQualificationPresent"] = rp.exists()
# Promotion is structurally impossible from this runner: aurax persists
# promotable=false / execution_authorized=false unless a human-approved flow
# says otherwise. Re-read whatever the platform wrote and record it.
for p in sorted(pathlib.Path("artifacts").rglob("*.json")):
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        continue
    if isinstance(data, dict) and ("promotable" in data or "auto_promote" in data):
        out.setdefault("platformFlags", []).append({"file": str(p), "promotable": data.get("promotable"), "auto_promote": data.get("auto_promote"), "mode": data.get("mode")})
out["runnerGuarantees"] = ["no promotion", "no deploy", "no release", "human approval required"]
pathlib.Path(r"evidence/final-master/aura-r169/qualification-record.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
print(json.dumps(out, indent=2))
sys.exit(0)
'@) 'qualification.log' 10
if ($exit -ne 0) { Set-Step 'qualification' 'failed' 'qualification record failed — see qualification.log'; exit 1 }
Set-Step 'qualification' 'passed' 'qualification record written (no promotion performed)'

Write-Host "`nAURA-X run $RunId finished. Evidence: $EvidenceRoot"
Write-Host 'Model promotion / release use still requires the human approval gate — this runner never promotes.'
Pop-Location
exit 0
