<#
    AURA-X Story Motion X - specialist training and qualification (Windows 11)

    This wrapper adds the specialist layer on top of the existing overnight
    launcher. It does not reimplement training and it does not invent results:

      1. specialist manifest + registry evidence check
      2. dataset build (v3, immutable) and leakage/grounding audit
      3. preflight, SFT derivation, sequential QLoRA training  -> train_overnight.ps1
      4. GPU telemetry capture for the run (nvidia-smi samples)
      5. held-out specialist evaluation and base-vs-candidate comparison
      6. promotion gate  ->  PROMOTE or REJECT with reasons (no override flag)

    If any mandatory gate fails, the accepted model is preserved, the candidate
    is rejected, and the exact reasons are written to
    artifacts\aurax\promotion-decision.json.

    Requirements on the GPU host (RTX 4090 Laptop 16 GB):
      - Windows 11, driver with CUDA 12.x, Python 3.11 virtualenv at .venv
      - Qwen2.5-1.5B-Instruct downloaded to $ModelDir
      - a named human has approved the training rows (review ledger)
#>
[CmdletBinding()]
param(
    [string]$Repo = "C:\Crush.X",
    [string]$ModelDir = "C:\models\Qwen2.5-1.5B-Instruct",
    [string]$DatasetVersion = "v3",
    [string[]]$Stages = @("S", "B", "E", "G", "K"),
    [int]$MaxSteps = 600,
    [double]$MinFreeDiskGb = 12.0,
    [switch]$Provisional,
    [switch]$SkipTraining,          # evaluate an existing adapter only
    [string]$AdapterPath = "",      # required with -SkipTraining
    [switch]$AllowUnapprovedData
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Write-Section([string]$Text) {
    Write-Host ""
    Write-Host ("=" * 78) -ForegroundColor DarkCyan
    Write-Host $Text -ForegroundColor Cyan
    Write-Host ("=" * 78) -ForegroundColor DarkCyan
}

function Invoke-Aurax {
    param([string[]]$Arguments, [switch]$AllowFailure)
    $exe = Join-Path $Repo ".venv\Scripts\python.exe"
    if (-not (Test-Path $exe)) { $exe = "python" }
    Write-Host "`n> $exe -m $($Arguments -join ' ')" -ForegroundColor DarkGray
    $env:PYTHONPATH = $Repo
    $env:HF_HUB_DISABLE_TELEMETRY = "1"
    $env:TOKENIZERS_PARALLELISM = "false"
    & $exe -m @Arguments
    $code = $LASTEXITCODE
    if ($code -ne 0 -and -not $AllowFailure) {
        throw "Command failed with exit code $code : $($Arguments -join ' ')"
    }
    return $code
}

$runRoot = Join-Path $Repo "artifacts\gpu\runs\R167-story-motion-x"
$telemetryDir = Join-Path $Repo "artifacts\gpu\telemetry"
$logDir = Join-Path $Repo "artifacts\gpu\logs"
New-Item -ItemType Directory -Force -Path $runRoot, $telemetryDir, $logDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
Start-Transcript -Path (Join-Path $logDir "specialists-$stamp.log") -Force | Out-Null

# GPU telemetry: sampled in the background for the whole run. This is evidence,
# not decoration - it records what the GPU actually did while training.
$telemetryPath = Join-Path $telemetryDir "gpu-$stamp.csv"
$telemetryJob = $null

try {
    Write-Section "AURA-X Story Motion X specialist training (repo: $Repo)"
    Write-Host "model dir : $ModelDir"
    Write-Host "dataset   : $DatasetVersion"
    Write-Host "stages    : $($Stages -join ', ')"
    Write-Host "run root  : $runRoot"

    $disk = Get-PSDrive -Name ((Get-Item $Repo).PSDrive.Name)
    if (($disk.Free / 1GB) -lt $MinFreeDiskGb) {
        throw "Only $([math]::Round($disk.Free / 1GB, 1)) GB free; need $MinFreeDiskGb GB."
    }

    Write-Section "1. specialist manifest and registry evidence"
    Invoke-Aurax -Arguments @("aurax.cli", "specialists", "manifest") | Out-Null
    Invoke-Aurax -Arguments @("aurax.registry.verify") -AllowFailure | Out-Null
    $evidence = Get-Content (Join-Path $Repo "registry\evidence_report.json") -Raw | ConvertFrom-Json
    Write-Host ("evidence: {0}/{1} references verified" -f $evidence.passed, $evidence.checked)
    if ($evidence.failed -ne 0) {
        throw "registry evidence failed ($($evidence.failed) references); fix the registry first."
    }

    Write-Section "2. dataset v$DatasetVersion build (immutable)"
    $datasetPath = Join-Path $Repo "datasets\$DatasetVersion\MANIFEST.json"
    if (-not (Test-Path $datasetPath)) {
        Invoke-Aurax -Arguments @("aurax.data.build", "--version", $DatasetVersion) | Out-Null
    } else {
        Write-Host "dataset $DatasetVersion already exists - not rebuilding (versions are immutable)."
    }
    $manifest = Get-Content $datasetPath -Raw | ConvertFrom-Json
    Write-Host ("rows: {0}  train/val/test: {1}/{2}/{3}" -f
        $manifest.counts.after_dedupe,
        $manifest.split.counts.train, $manifest.split.counts.validation, $manifest.split.counts.test)
    Write-Host ("leakage ok      : {0}" -f $manifest.leakage_audit.ok)
    Write-Host ("label conflicts : {0}" -f $manifest.label_conflicts.count)
    Write-Host ("specialist rows : {0}  grounding: {1}" -f
        $manifest.specialists.rows, $manifest.specialists.grounding.status)
    if (-not $manifest.leakage_audit.ok) { throw "leakage audit failed; refusing to train." }
    if ($manifest.specialists.grounding.status -ne "grounded") {
        throw "specialist source grounding failed; refusing to train on ungrounded rows."
    }

    Write-Section "3. preflight + SFT + sequential QLoRA training"
    if ($SkipTraining) {
        if (-not $AdapterPath) { throw "-SkipTraining requires -AdapterPath." }
        Write-Host "skipping training; evaluating existing adapter: $AdapterPath"
    } else {
        $overnight = Join-Path $Repo "tools\train_overnight.ps1"
        $args = @(
            "-Repo", $Repo, "-ModelDir", $ModelDir,
            "-DatasetVersion", $DatasetVersion,
            "-Stages", ($Stages -join ","),
            "-MaxSteps", $MaxSteps,
            "-HaltOnFailure", "-MinFreeDiskGb", $MinFreeDiskGb
        )
        if ($Provisional -or $AllowUnapprovedData) { $args += "-Provisional" }
        # Telemetry sampler runs alongside the training job.
        $telemetryJob = Start-Job -ScriptBlock {
            param($path)
            "timestamp_utc,name,temp_c,util_pct,mem_used_mb,power_w" | Out-File -FilePath $path -Encoding utf8
            while ($true) {
                $line = & nvidia-smi --query-gpu=timestamp,name,temperature.gpu,utilization.gpu,memory.used,power.draw `
                                     --format=csv,noheader,nounits 2>$null
                if ($line) { ($line -replace ' ', '') | Out-File -FilePath $path -Append -Encoding utf8 }
                Start-Sleep -Seconds 15
            }
        } -ArgumentList $telemetryPath
        & powershell -NoProfile -ExecutionPolicy Bypass -File $overnight @args
        if ($LASTEXITCODE -ne 0) { throw "training launcher failed (exit $LASTEXITCODE)." }
    }

    Write-Section "4. telemetry"
    if ($telemetryJob) {
        Stop-Job $telemetryJob -ErrorAction SilentlyContinue
        Remove-Job $telemetryJob -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $telemetryPath) {
        $samples = (Get-Content $telemetryPath | Measure-Object -Line).Lines - 1
        Write-Host "telemetry samples: $samples -> $telemetryPath"
        if ($samples -le 0) { Write-Warning "No GPU samples captured; do not claim GPU telemetry." }
    } else {
        Write-Warning "Telemetry file missing: the GPU was not sampled during this run."
    }

    Write-Section "5. held-out specialist evaluation"
    $adapter = $AdapterPath
    if (-not $adapter) { $adapter = Join-Path $runRoot "stage_S" }
    if (-not (Test-Path $adapter)) {
        Write-Warning "No adapter at $adapter. Evaluation will report model_unavailable, which is the truth."
    }
    Invoke-Aurax -Arguments @(
        "aurax.cli", "specialists", "eval",
        "--dataset-version", $DatasetVersion,
        "--base-model-dir", $ModelDir,
        "--candidate-adapter", $adapter
    ) -AllowFailure | Out-Null

    Write-Section "6. promotion gate"
    Invoke-Aurax -Arguments @(
        "aurax.cli", "specialists", "decide",
        "--dataset-version", $DatasetVersion,
        "--candidate-adapter", $adapter
    ) -AllowFailure | Out-Null
    $decisionPath = Join-Path $Repo "artifacts\aurax\promotion-decision.json"
    if (Test-Path $decisionPath) {
        $decision = Get-Content $decisionPath -Raw | ConvertFrom-Json
        Write-Host ""
        Write-Host ("DECISION: {0}" -f $decision.decision) -ForegroundColor $(if ($decision.promote) { "Green" } else { "Yellow" })
        if (-not $decision.promote) {
            Write-Host "Failed gates:" -ForegroundColor Yellow
            foreach ($reason in $decision.reasons) { Write-Host "  - $reason" -ForegroundColor Yellow }
            Write-Host "The accepted model is preserved. Candidate rejected; see $decisionPath"
        } else {
            Write-Host "All mandatory gates passed. Promotion still requires a named human sign-off."
        }
    } else {
        Write-Warning "No promotion decision was written - treat the candidate as rejected."
    }

    Write-Section "done"
    Write-Host "run root : $runRoot"
    Write-Host "logs     : $logDir"
    Write-Host "Gates remain: production_qualified=false execution_authorized=false auto_promote=false"
}
catch {
    Write-Host "`nRUN STOPPED: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Previous checkpoints and the accepted model were left untouched." -ForegroundColor Yellow
    exit 1
}
finally {
    if ($telemetryJob) {
        Stop-Job $telemetryJob -ErrorAction SilentlyContinue
        Remove-Job $telemetryJob -Force -ErrorAction SilentlyContinue
    }
    Stop-Transcript | Out-Null
}
