<#
    AURA-X overnight GPU training launcher (Windows 11, RTX 4090 Laptop 16 GB)

    This script does not invent work. It runs, in order:

      1. environment preflight  (CUDA, driver, packages, dataset approval, disk)
      2. base-model verification (folders + safetensors index hashes)
      3. sequential QLoRA stage training, one stage at a time, resume-capable
      4. post-run checkpoint integrity inspection
      5. auto-evaluation of whatever was actually produced

    If preflight fails it stops and prints the exact remedy. It never claims a
    stage trained when the stage did not run.

    Also NOT done here: no model is promoted. Gates stay false.
#>
[CmdletBinding()]
param(
    [string]$Repo   = "C:\Crush.X",
    [string]$ModelDir = "C:\models\Qwen2.5-1.5B-Instruct",
    [string]$DatasetVersion = "v2",
    [string[]]$Stages = @("B","E","G","K"),
    [int]$MaxSteps = 600,
    [switch]$Provisional,
    [switch]$AllowUnapprovedData,
    [switch]$SkipPreflight,
    [switch]$HaltOnFailure,
    [double]$MinFreeDiskGb = 8.0,
    [int]$ThermalLimitC = 87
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

$runRoot = Join-Path $Repo "artifacts\gpu\runs\R166-overnight"
$logDir  = Join-Path $Repo "artifacts\gpu\logs"
New-Item -ItemType Directory -Force -Path $runRoot, $logDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
Start-Transcript -Path (Join-Path $logDir "overnight-$stamp.log") -Force | Out-Null

try {
    Write-Section "AURA-X overnight training  (repo: $Repo)"
    Write-Host "started      : $(Get-Date -Format s)"
    Write-Host "model dir    : $ModelDir"
    Write-Host "dataset      : $DatasetVersion"
    Write-Host "stages       : $($Stages -join ', ')"
    Write-Host "max steps    : $MaxSteps"

    # ---------- 0. hardware snapshot -------------------------------------
    Write-Section "0. hardware snapshot"
    try {
        nvidia-smi --query-gpu=name,driver_version,memory.total,temperature.gpu `
                   --format=csv | Write-Host
    } catch { Write-Warning "nvidia-smi unavailable: $_" }
    $os = Get-CimInstance Win32_OperatingSystem
    Write-Host ("RAM free    : {0:N1} GB / {1:N1} GB" -f ($os.FreePhysicalMemory/1MB), ($os.TotalVisibleMemorySize/1MB))
    $disk = Get-PSDrive -Name ((Get-Item $Repo).PSDrive.Name)
    Write-Host ("Disk free   : {0:N1} GB" -f ($disk.Free/1GB))
    if (($disk.Free/1GB) -lt $MinFreeDiskGb) {
        throw "Only $([math]::Round($disk.Free/1GB,1)) GB free; need $MinFreeDiskGb GB. Free space first."
    }

    # ---------- 1. preflight ---------------------------------------------
    if (-not $SkipPreflight) {
        Write-Section "1. preflight gate (CUDA + packages + data approval + disk)"
        $pfArgs = @("aurax.gpu.preflight", "--model-dir", $ModelDir, "--dataset-version", $DatasetVersion)
        if ($Provisional -or $AllowUnapprovedData) { $pfArgs += "--allow-unapproved" }
        $code = Invoke-Aurax -Arguments $pfArgs -AllowFailure
        if ($code -ne 0) {
            Write-Host "`nPREFLIGHT FAILED - nothing will be trained." -ForegroundColor Red
            Write-Host "See artifacts\gpu\preflight.json for each failed check and its remedy." -ForegroundColor Yellow
            throw "preflight gate refused the run (exit $code)"
        }
        Write-Host "preflight passed" -ForegroundColor Green
    }

    # ---------- 2. dataset derivation ------------------------------------
    Write-Section "2. derive per-stage SFT files (approved rows only)"
    $dsArgs = @("aurax.gpu.dataset", "--version", $DatasetVersion)
    if ($Provisional -or $AllowUnapprovedData) { $dsArgs += "--provisional" }
    Invoke-Aurax -Arguments $dsArgs | Out-Null
    # Read this dataset version's own manifest: the top-level file is only a
    # pointer to the most recent build of either version.
    $manifestPath = Join-Path $Repo ("artifacts\gpu\sft_manifest_{0}_{1}.json" -f $DatasetVersion, $(if ($Provisional -or $AllowUnapprovedData) { "provisional" } else { "approved" }))
    if (-not (Test-Path $manifestPath)) { throw "SFT manifest missing: $manifestPath" }
    $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
    Write-Host ("trainable stages: {0}" -f ($manifest.trainable_stages -join ", "))
    Write-Host ("skipped stages  : {0}" -f ($manifest.skipped_stages -join ", "))
    Write-Host ("total examples  : {0}" -f $manifest.total_examples)

    # ---------- 3. sequential training -----------------------------------
    Write-Section "3. sequential QLoRA training (one GPU job at a time)"
    $runnerArgs = @(
        "aurax.gpu.runner",
        "--model-dir", $ModelDir,
        "--out", $runRoot,
        "--dataset-version", $DatasetVersion,
        "--stages", ($Stages -join ","),
        "--max-steps", $MaxSteps
    )
    if ($Provisional -or $AllowUnapprovedData) { $runnerArgs += "--provisional" }
    if ($HaltOnFailure) { $runnerArgs += "--halt-on-failure" }
    Invoke-Aurax -Arguments $runnerArgs -AllowFailure | Out-Null

    # ---------- 4. integrity ---------------------------------------------
    Write-Section "4. checkpoint integrity"
    Invoke-Aurax -Arguments @("aurax.gpu.inspect", "--out", $runRoot) -AllowFailure | Out-Null

    # ---------- 5. auto-evaluation ---------------------------------------
    Write-Section "5. matched base-vs-adapter evaluation"
    $summaryPath = Join-Path $runRoot "runner_summary.json"
    if (Test-Path $summaryPath) {
        $summary = Get-Content $summaryPath -Raw | ConvertFrom-Json
        Write-Host ("verdict        : {0}" -f $summary.verdict)
        Write-Host ("trained stages : {0}" -f ($summary.trained_stages -join ", "))
        if (-not $summary.trained_stages -or $summary.trained_stages.Count -eq 0) {
            Write-Warning "No stage trained. Evaluation skipped - nothing to compare."
        } else {
            foreach ($stage in $summary.trained_stages) {
                Write-Host "`n-- evaluating stage $stage --" -ForegroundColor Cyan
                Invoke-Aurax -Arguments @(
                    "aurax.gpu.evaluate_adapter",
                    "--base", $ModelDir,
                    "--adapter", (Join-Path $runRoot "stage_$stage"),
                    "--stage", $stage,
                    "--out", (Join-Path $runRoot "eval\stage_$stage.json")
                ) -AllowFailure | Out-Null
            }
        }
        Write-Host "`nGates: production_qualified=false execution_authorized=false auto_promote=false" -ForegroundColor Yellow
        Write-Host "Promotion requires a named human reviewer (see reports\FINAL_QUALIFICATION.md)."
    } else {
        Write-Warning "runner_summary.json missing - training never started."
    }

    Write-Section "done"
    Write-Host ("finished: {0}" -f (Get-Date -Format s))
    Write-Host "logs    : $logDir"
    Write-Host "artifacts: $runRoot"
}
catch {
    Write-Host "`nRUN STOPPED: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Previous checkpoints were left untouched." -ForegroundColor Yellow
    exit 1
}
finally {
    Stop-Transcript | Out-Null
}
