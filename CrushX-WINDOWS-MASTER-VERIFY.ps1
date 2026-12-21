<#
.SYNOPSIS
  CrushX ALL-SYSTEMS final master verification runner (Windows workstation).

.DESCRIPTION
  Reproducible, sequential, checkpoint-resumable verification of the combined
  CrushX production master. Detects and validates the real toolchain, verifies
  the actual build architecture before any Unity/Gradle invocation, stops safely
  on the first failed mandatory gate, and exports machine-readable evidence.

  Gates (sequential):
    1  Source integrity            (git HEAD + SHA256SUMS.txt verification)
    2  Dependency preflight        (Node, Python, ffmpeg/ffprobe, Playwright,
                                    Python requirements incl. GPU training stack)
    3  Full Node regression        (all node --test suites + flow scripts)
    4  Full Python regression      (unittest discover + pytest)
    5  Real-browser regression     (tools/run-browser-suites.cjs, incl. highlights)
    6  Media encode/decode         (real H.264/AAC MP4 + ffprobe evidence +
                                    captured-media ffmpeg tests)
    7  Unity compilation           (tools/run_unity_checks.ps1: import-compile,
                                    EditMode tests, PlayMode tests — pinned
                                    6000.0.30f1 only, never migrated)
    8  Unity test results          (parses gate 7 test-summary.json)
    9  GPU + shader verification   (nvidia-smi RTX 4090, CUDA, torch CUDA,
                                    aurax gpu preflight, Unity shader scan)
    10 Android build               (architecture check first: no Gradle project
                                    exists in this tree, so the Unity Android
                                    path is used; APK path is discovered, never
                                    assumed; isolated test package only)
    11 APK integrity               (zip structure, sidecars, SHA-256)
    12 ADB install                 (ONLY with -AllowDeviceInstall; otherwise
                                    authorization-blocked skip)
    13 Physical-device QA          (device identification LE2121 + automated
                                    launch smoke; full 25-step QA stays manual
                                    per docs/EDITOR-DEVICE-QA-REPORT.md)
    14 Final evidence export       (report.json + SHA256SUMS-WINDOWS.txt)

  Nothing here deploys, signs for release, publishes, or promotes models.
  AURA-X GPU training runs separately via CrushX-AURA-R169-WINDOWS-GPU.zip.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\CrushX-WINDOWS-MASTER-VERIFY.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\CrushX-WINDOWS-MASTER-VERIFY.ps1 -Resume
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\CrushX-WINDOWS-MASTER-VERIFY.ps1 -AllowDeviceInstall
#>
[CmdletBinding()]
param(
    [string]$SourceRoot = $PSScriptRoot,
    [switch]$Resume,
    [switch]$AllowDeviceInstall,
    [int[]]$OnlyGate = @(),
    [string]$UnityExe = '',
    [int]$SuiteTimeoutMinutes = 90
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$SourceRoot = (Resolve-Path -LiteralPath $SourceRoot).Path
$EvidenceRoot = Join-Path $SourceRoot 'evidence\final-master\windows-master'
$CheckpointPath = Join-Path $EvidenceRoot 'checkpoint.json'
$ReportPath = Join-Path $EvidenceRoot 'report.json'
$UnityProject = Join-Path $SourceRoot 'UnityProjects\CrushXLensEngine'
$UnityPinned = '6000.0.30f1'

New-Item -ItemType Directory -Force -Path $EvidenceRoot | Out-Null

# ----------------------------------------------------------------- utilities
$script:GateResults = [ordered]@{}
$script:Blockers = @()
$script:StartedAt = (Get-Date).ToUniversalTime().ToString('o')

function Write-Step([string]$Message) {
    Write-Host ("[{0}] {1}" -f (Get-Date).ToString('HH:mm:ss'), $Message)
}

function Add-Blocker([string]$Gate, [string]$Reason) {
    $script:Blockers += [pscustomobject]@{ gate = $Gate; reason = $Reason }
    Write-Step "BLOCKED ($Gate): $Reason"
}

function Save-Checkpoint {
    $payload = [pscustomobject]@{
        sourceRoot  = $SourceRoot
        startedAt   = $script:StartedAt
        updatedAt   = (Get-Date).ToUniversalTime().ToString('o')
        gates       = $script:GateResults
        blockers    = $script:Blockers
    }
    $payload | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $CheckpointPath -Encoding utf8
}

function Invoke-Tool {
    param([string]$FilePath, [string[]]$Arguments, [int]$TimeoutMin = 30, [string]$LogName = '')
    $stdout = Join-Path $EvidenceRoot ("tool-{0}.out.log" -f ([guid]::NewGuid().ToString('N').Substring(0, 8)))
    if ($LogName) { $stdout = Join-Path $EvidenceRoot $LogName }
    $p = Start-Process -FilePath $FilePath -ArgumentList $Arguments -NoNewWindow -PassThru `
        -RedirectStandardOutput $stdout -RedirectStandardError "$stdout.err"
    if (-not $p.WaitForExit($TimeoutMin * 60000)) {
        try { $p.Kill() } catch { }
        throw "$FilePath exceeded $TimeoutMin minutes."
    }
    $out = ''
    if (Test-Path -LiteralPath $stdout) { $out = Get-Content -LiteralPath $stdout -Raw -ErrorAction SilentlyContinue }
    $err = ''
    if (Test-Path -LiteralPath "$stdout.err") { $err = Get-Content -LiteralPath "$stdout.err" -Raw -ErrorAction SilentlyContinue }
    return [pscustomobject]@{ exitCode = $p.ExitCode; stdout = $out; stderr = $err; log = $stdout }
}

function Test-PortListening([int]$Port) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $client.Connect('127.0.0.1', $Port)
        $client.Close()
        return $true
    } catch { return $false }
}

# ------------------------------------------------------------- tool detection
function Detect-Tools {
    $tools = [ordered]@{}

    $tools.node = $null
    $n = Get-Command node -ErrorAction SilentlyContinue
    if ($n) {
        $v = (& node --version 2>$null) -replace '^v', ''
        $tools.node = [pscustomobject]@{ path = $n.Source; version = $v; ok = ([version]$v -ge [version]'18.0.0') }
    } else { $tools.node = [pscustomobject]@{ path = $null; version = $null; ok = $false } }

    $tools.python = $null
    $pyCmd = $null
    foreach ($candidate in @('py', 'python')) {
        $c = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($c) { $pyCmd = $c; break }
    }
    if ($pyCmd) {
        $args = if ($pyCmd.Name -eq 'py') { @('-3', '--version') } else { @('--version') }
        $vline = (& $pyCmd.Source @args 2>&1 | Out-String).Trim()
        $ver = if ($vline -match '(\d+\.\d+(\.\d+)?)') { $Matches[1] } else { '0.0' }
        $tools.python = [pscustomobject]@{
            path = $pyCmd.Source; launcher = $pyCmd.Name; version = $ver
            ok = ([version]$ver -ge [version]'3.10.0')
        }
    } else { $tools.python = [pscustomobject]@{ path = $null; launcher = $null; version = $null; ok = $false } }

    $ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
    $fp = Get-Command ffprobe -ErrorAction SilentlyContinue
    $tools.ffmpeg = [pscustomobject]@{ path = if ($ff) { $ff.Source } else { $null }; ok = [bool]($ff -and $fp) }

    $tools.playwrightModule = $null
    $prefix = Join-Path $SourceRoot '.tools-node'
    $pw = Join-Path $prefix 'node_modules\playwright'
    if (Test-Path -LiteralPath $pw) { $tools.playwrightModule = $pw }

    # Unity: explicit param > environment > pinned Hub locations (version-checked later)
    $unityCandidates = @()
    if ($UnityExe) { $unityCandidates += $UnityExe }
    if ($env:UNITY_EDITOR) { $unityCandidates += $env:UNITY_EDITOR }
    foreach ($root in @(
        (Join-Path $env:ProgramFiles 'Unity\Hub\Editor'),
        (Join-Path ${env:ProgramFiles(x86)} 'Unity\Hub\Editor'),
        (Join-Path $env:ProgramFiles 'Unity'),
        'F:\6000.0.30f1\Editor'
    )) {
        if ($root -and (Test-Path -LiteralPath $root)) {
            $unityCandidates += (Get-ChildItem -Path $root -Filter Unity.exe -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object FullName)
        }
    }
    $unityFound = $null
    foreach ($candidate in ($unityCandidates | Select-Object -Unique)) {
        if (Test-Path -LiteralPath $candidate) {
            $product = (Get-Item -LiteralPath $candidate).VersionInfo.ProductVersion
            if ($product -match '(?<![0-9])6000\.0\.30f1(?![a-zA-Z0-9])') { $unityFound = $candidate; break }
            Write-Step "Unity candidate '$candidate' reports '$product' — expected $UnityPinned (not using it)."
        }
    }
    $tools.unity = [pscustomobject]@{ path = $unityFound; ok = [bool]$unityFound; requiredVersion = $UnityPinned }

    $sdkRoot = $env:ANDROID_HOME; if (-not $sdkRoot) { $sdkRoot = $env:ANDROID_SDK_ROOT }
    $adb = Get-Command adb -ErrorAction SilentlyContinue
    if (-not $adb -and $sdkRoot) {
        $adbPath = Join-Path $sdkRoot 'platform-tools\adb.exe'
        if (Test-Path -LiteralPath $adbPath) { $adb = Get-Item -LiteralPath $adbPath }
    }
    $tools.androidSdk = [pscustomobject]@{ root = $sdkRoot; ok = [bool]$sdkRoot }
    $tools.adb = [pscustomobject]@{ path = if ($adb) { $adb.Source } else { $null }; ok = [bool]$adb }

    $java = Get-Command java -ErrorAction SilentlyContinue
    $javaVersion = $null
    if ($java) { $javaVersion = ((& java -version 2>&1 | Out-String) -split "`n")[0] }
    $tools.jdk = [pscustomobject]@{
        path = if ($java) { $java.Source } else { $null }
        home = $env:JAVA_HOME; version = $javaVersion; ok = [bool]$java
    }

    $gradle = Get-Command gradle -ErrorAction SilentlyContinue
    $tools.gradle = [pscustomobject]@{ path = if ($gradle) { $gradle.Source } else { $null }; ok = [bool]$gradle }

    $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
    $gpuName = $null; $cudaVersion = $null; $gpuOk = $false
    if ($smi) {
        $gpuName = (& nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1)
        $cudaVersion = (& nvidia-smi 2>$null | Select-String 'CUDA Version:\s*([0-9.]+)' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -First 1)
        $gpuOk = [bool]($gpuName -match '4090')
    }
    $tools.gpu = [pscustomobject]@{ name = $gpuName; cuda = $cudaVersion; isRtx4090 = $gpuOk; ok = $gpuOk }

    $device = $null
    if ($tools.adb.ok) {
        $lines = & $tools.adb.path devices 2>$null
        foreach ($line in $lines) {
            if ($line -match '^(\S+)\s+device\s*$') { $device = $Matches[1]; break }
        }
    }
    $deviceModel = $null
    if ($device) {
        $deviceModel = (& $tools.adb.path -s $device shell getprop ro.product.model 2>$null | Out-String).Trim()
    }
    $tools.adbDevice = [pscustomobject]@{
        serial = $device; model = $deviceModel
        isOnePlus9Pro = [bool]($deviceModel -match 'LE2121'); ok = [bool]$device
    }

    return $tools
}

function Get-PythonExe {
    if ($script:Tools.python.launcher -eq 'py') { return @($script:Tools.python.path, '-3') }
    return @($script:Tools.python.path)
}

function Invoke-Python {
    param([string[]]$Arguments, [int]$TimeoutMin = 40, [string]$LogName = '')
    $cmd = Get-PythonExe
    return Invoke-Tool -FilePath $cmd[0] -Arguments ($cmd[1..($cmd.Count - 1)] + $Arguments) -TimeoutMin $TimeoutMin -LogName $LogName
}

# ------------------------------------------------------------------- gates
function Test-Gate1SourceIntegrity {
    $head = (& git -C $SourceRoot rev-parse HEAD 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $head -notmatch '^[0-9a-f]{40}$') { return Fail 'not a git checkout or HEAD unreadable' }
    $status = (& git -C $SourceRoot status --porcelain 2>&1 | Out-String)
    $manifest = Join-Path $SourceRoot 'SHA256SUMS.txt'
    if (!(Test-Path -LiteralPath $manifest)) { return Fail 'SHA256SUMS.txt missing' }
    $checked = 0; $mismatched = @()
    foreach ($line in (Get-Content -LiteralPath $manifest)) {
        if ($line -notmatch '^([0-9a-f]{64})\s+\*(.+)$') { continue }
        $expected = $Matches[1]
        $rel = $Matches[2].TrimStart('.', '/', '\')
        $file = Join-Path $SourceRoot ($rel -replace '/', '\')
        if (!(Test-Path -LiteralPath $file)) { $mismatched += "missing: $rel"; continue }
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
        if ($actual -ne $expected) { $mismatched += "changed: $rel" }
        $checked++
    }
    if ($mismatched.Count -gt 0) {
        $sample = ($mismatched | Select-Object -First 10) -join '; '
        return Fail "SHA256SUMS.txt verification failed ($($mismatched.Count) of $checked): $sample"
    }
    $dirty = @($status -split "`n" | Where-Object { $_.Trim() }).Count
    $detail = "HEAD=$head; manifest verified $checked files; working tree entries=$dirty"
    if ($dirty -gt 0) { $detail += ' (dirty tree recorded, not failed — verify before release tagging)' }
    return Pass $detail
}

function Test-Gate2DependencyPreflight {
    $problems = @()
    if (-not $script:Tools.node.ok) { $problems += 'Node >= 18 required (node --version)' }
    if (-not $script:Tools.python.ok) { $problems += 'Python >= 3.10 required (py -3 --version)' }
    if (-not $script:Tools.ffmpeg.ok) { $problems += 'ffmpeg AND ffprobe required on PATH (winget install Gyan.FFmpeg / choco install ffmpeg)' }
    if ($problems.Count -gt 0) { return Fail ($problems -join '; ') }

    $req = Join-Path $SourceRoot 'requirements.txt'
    $check = Invoke-Python -Arguments @('-c', 'import pytest, numpy, sklearn, joblib; print("deps-ok")') -LogName 'gate2-python-imports.log'
    if ($check.exitCode -ne 0) {
        $install = Invoke-Python -Arguments @('-m', 'pip', 'install', '-r', $req) -TimeoutMin 30 -LogName 'gate2-pip-requirements.log'
        if ($install.exitCode -ne 0) { return Fail "pip install -r requirements.txt failed; see gate2-pip-requirements.log" }
    }
    # GPU training stack (also required by the python regression: training tests
    # execute a real CPU/`tiny` control run; the workstation has CUDA torch).
    $gpuCheck = Invoke-Python -Arguments @('-c', 'import torch, peft, transformers, accelerate; print(torch.__version__)') -LogName 'gate2-gpu-imports.log'
    if ($gpuCheck.exitCode -ne 0) {
        $install = Invoke-Python -Arguments @('-m', 'pip', 'install', 'torch', 'peft', 'transformers', 'accelerate') -TimeoutMin 60 -LogName 'gate2-pip-gpu.log'
        if ($install.exitCode -ne 0) { return Fail 'GPU python stack install failed (torch/peft/transformers/accelerate); see gate2-pip-gpu.log' }
    }

    $prefix = Join-Path $SourceRoot '.tools-node'
    if (-not $script:Tools.playwrightModule) {
        New-Item -ItemType Directory -Force -Path $prefix | Out-Null
        $install = Invoke-Tool -FilePath (Get-Command npm).Source -Arguments @('install', '--prefix', $prefix, '--no-save', '--package-lock=false', 'playwright@1.66.1') -TimeoutMin 20 -LogName 'gate2-npm-playwright.log'
        if ($install.exitCode -ne 0) { return Fail 'npm install playwright failed; see gate2-npm-playwright.log' }
        $script:Tools.playwrightModule = Join-Path $prefix 'node_modules\playwright'
    }
    $browserDir = Join-Path $env:LOCALAPPDATA 'ms-playwright'
    $haveBrowser = (Test-Path -LiteralPath $browserDir) -and (Get-ChildItem -LiteralPath $browserDir -Directory -ErrorAction SilentlyContinue | Where-Object Name -like 'chromium*' | Select-Object -First 1)
    if (-not $haveBrowser) {
        $pwBin = Join-Path $prefix 'node_modules\.bin\playwright.cmd'
        if (!(Test-Path -LiteralPath $pwBin)) { $pwBin = 'npx' }
        $install = Invoke-Tool -FilePath $pwBin -Arguments @('install', 'chromium') -TimeoutMin 30 -LogName 'gate2-playwright-browser.log'
        if ($install.exitCode -ne 0) { return Fail 'playwright install chromium failed; see gate2-playwright-browser.log' }
    }

    $toolsSummary = "node=$($script:Tools.node.version); python=$($script:Tools.python.version); ffmpeg=ok; playwright=$($script:Tools.playwrightModule)"
    return Pass $toolsSummary
}

function Get-NodeTestTargets {
    $targets = @()
    $targets += (Get-ChildItem -Path (Join-Path $SourceRoot 'tests') -File -Filter '*.test.cjs' | Where-Object Name -notlike '*browser*' | ForEach-Object FullName)
    $targets += (Get-ChildItem -Path (Join-Path $SourceRoot 'tests') -File -Filter '*.test.js' | ForEach-Object FullName)
    foreach ($extra in @('coins-ledger.cjs', 'music-library.cjs')) {
        $p = Join-Path (Join-Path $SourceRoot 'tests') $extra
        if (Test-Path -LiteralPath $p) { $targets += $p }
    }
    $osTests = Join-Path $SourceRoot 'operating-system\tests'
    if (Test-Path -LiteralPath $osTests) {
        $targets += (Get-ChildItem -Path $osTests -File -Filter '*.test.cjs' | ForEach-Object FullName)
    }
    $hlTests = Join-Path $SourceRoot 'highlights-r2\tests'
    if (Test-Path -LiteralPath $hlTests) {
        $targets += (Get-ChildItem -Path $hlTests -File -Filter '*.test.mjs' | Where-Object Name -ne 'browser.test.mjs' | ForEach-Object FullName)
    }
    return ($targets | Select-Object -Unique)
}

function Test-Gate3NodeRegression {
    $failures = @(); $ran = 0
    $flows = @('home-ui.cjs', 'experience-flows.cjs', 'social-interactions.cjs', 'social-advanced.cjs')
    foreach ($flow in $flows) {
        $path = Join-Path (Join-Path $SourceRoot 'tests') $flow
        if (!(Test-Path -LiteralPath $path)) { continue }
        $ran++
        $r = Invoke-Tool -FilePath (Get-Command node).Source -Arguments @($path) -TimeoutMin 10 -LogName ("gate3-flow-{0}.log" -f $flow)
        if ($r.exitCode -ne 0) { $failures += "flow $flow (exit $($r.exitCode))" }
    }
    foreach ($target in Get-NodeTestTargets) {
        $ran++
        $r = Invoke-Tool -FilePath (Get-Command node).Source -Arguments @('--test', $target) -TimeoutMin 10 -LogName ("gate3-{0}.log" -f (Split-Path $target -Leaf))
        if ($r.exitCode -ne 0) { $failures += ("{0} (exit {1})" -f (Split-Path $target -Leaf), $r.exitCode) }
    }
    if ($ran -lt 40) { return Fail "only $ran node targets discovered — suite discovery broken" }
    if ($failures.Count -gt 0) { return Fail ("{0} failures: {1}" -f $failures.Count, (($failures | Select-Object -First 8) -join '; ')) }
    return Pass "$ran node suites/flows passed"
}

function Test-Gate4PythonRegression {
    $ut = Invoke-Python -Arguments @('-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py') -TimeoutMin 40 -LogName 'gate4-unittest.log'
    if ($ut.exitCode -ne 0) { return Fail "unittest discover failed (exit $($ut.exitCode)); see gate4-unittest.log" }
    $pt = Invoke-Python -Arguments @('-m', 'pytest', 'tests/', '-q') -TimeoutMin 40 -LogName 'gate4-pytest.log'
    if ($pt.exitCode -ne 0) { return Fail "pytest failed (exit $($pt.exitCode)); see gate4-pytest.log" }
    $summary = (($pt.stdout -split "`n" | Where-Object { $_ -match 'passed|failed' } | Select-Object -Last 1))
    return Pass "unittest OK; pytest $summary"
}

function Test-Gate5BrowserRegression {
    $env:PLAYWRIGHT_MODULE = $script:Tools.playwrightModule
    Remove-Item Env:CHROMIUM_EXECUTABLE -ErrorAction SilentlyContinue
    $r = Invoke-Tool -FilePath (Get-Command node).Source -Arguments @('tools\run-browser-suites.cjs', '--with-highlights') -TimeoutMin $SuiteTimeoutMinutes -LogName 'gate5-browser.log'
    if ($r.exitCode -ne 0) { return Fail "browser suites failed (exit $($r.exitCode)); see gate5-browser.log and evidence/final-master/browser-regression.json" }
    $passedLine = ($r.stdout -split "`n" | Where-Object { $_ -match 'suites passed' } | Select-Object -Last 1)
    return Pass $passedLine.Trim()
}

function Test-Gate6MediaEncodeDecode {
    $ff = Invoke-Tool -FilePath (Get-Command node).Source -Arguments @('--test', 'tests\editor-export-ffmpeg.test.cjs') -TimeoutMin 20 -LogName 'gate6-ffmpeg-tests.log'
    if ($ff.exitCode -ne 0) { return Fail "ffmpeg export tests failed (exit $($ff.exitCode)); see gate6-ffmpeg-tests.log" }
    $ev = Invoke-Tool -FilePath (Get-Command node).Source -Arguments @('tools\final-export-evidence.cjs') -TimeoutMin 20 -LogName 'gate6-evidence.log'
    if ($ev.exitCode -ne 0) { return Fail "export evidence generation failed (exit $($ev.exitCode)); see gate6-evidence.log" }
    $cm = Invoke-Python -Arguments @('-m', 'unittest', 'tests.test_captured_media', '-v') -TimeoutMin 20 -LogName 'gate6-captured-media.log'
    if ($cm.exitCode -ne 0) { return Fail "captured-media ffmpeg tests failed (exit $($cm.exitCode)); see gate6-captured-media.log" }
    $summaryPath = Join-Path $SourceRoot 'evidence\final-master\export\export-summary.json'
    $facts = 'real MP4 verified (see evidence/final-master/export/)'
    if (Test-Path -LiteralPath $summaryPath) {
        $s = Get-Content -LiteralPath $summaryPath -Raw | ConvertFrom-Json
        $facts = "mp4 $($s.bytes)B sha256=$($s.sha256.Substring(0,12))…; $($s.verification.width)x$($s.verification.height)@$($s.verification.fps) $($s.verification.codec)+$($s.verification.audioCodec) $($s.verification.pixFmt) A/V-delta=$($s.verification.avSyncDeltaMs)ms"
    }
    return Pass $facts
}

function Invoke-UnityChecks {
    param([string[]]$Extra)
    $script = Join-Path $SourceRoot 'tools\run_unity_checks.ps1'
    $artifacts = Join-Path $EvidenceRoot 'unity-runs'
    New-Item -ItemType Directory -Force -Path $artifacts | Out-Null
    $args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script,
        '-Repository', $SourceRoot, '-Unity', $script:Tools.unity.path, '-Artifacts', $artifacts) + $Extra
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $args -NoNewWindow -PassThru -Wait `
        -RedirectStandardOutput (Join-Path $EvidenceRoot 'unity-checks.out.log') `
        -RedirectStandardError (Join-Path $EvidenceRoot 'unity-checks.err.log')
    return $p.ExitCode
}

function Get-LatestUnityRun {
    $artifacts = Join-Path $EvidenceRoot 'unity-runs'
    if (!(Test-Path -LiteralPath $artifacts)) { return $null }
    return Get-ChildItem -LiteralPath $artifacts -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
}

function Test-Gate7UnityCompilation {
    if (-not $script:Tools.unity.ok) {
        Add-Blocker '7' "Unity $UnityPinned not found (Unity Hub install required; never silently migrate versions)"
        return Skip "Unity $UnityPinned not installed"
    }
    # run_unity_checks.ps1: validates pinned version + project version, then
    # import-compile -> EditMode tests -> PlayMode tests (-RunPlayMode).
    $exit = Invoke-UnityChecks -Extra @('-RunPlayMode', '-TimeoutMinutes', [string]$SuiteTimeoutMinutes)
    if ($exit -ne 0) { return Fail "Unity import/compile/EditMode/PlayMode failed (exit $exit); see evidence/final-master/windows-master/unity-runs and unity-checks.out.log" }
    $run = Get-LatestUnityRun
    if (-not $run) { return Fail 'Unity run produced no artifact directory' }
    return Pass "Unity $UnityPinned import-compile + EditMode + PlayMode completed; run=$($run.Name)"
}

function Test-Gate8UnityTestResults {
    $run = Get-LatestUnityRun
    if (-not $run) { return Fail 'no Unity run directory to parse (gate 7 must run first)' }
    $summaryPath = Join-Path $run.FullName 'test-summary.json'
    if (!(Test-Path -LiteralPath $summaryPath)) { return Fail "test-summary.json missing in $($run.FullName)" }
    $summary = Get-Content -LiteralPath $summaryPath -Raw | ConvertFrom-Json
    $stages = @($summary.PSObject.Properties.Name)
    foreach ($stage in $stages) {
        $s = $summary.$stage
        if (-not $s.accepted) { return Fail "$stage not accepted: result=$($s.result) passed=$($s.passed) failed=$($s.failed) skipped=$($s.skipped)" }
    }
    $detail = ($stages | ForEach-Object { "$_=$(($summary.$_).passed)/$(($summary.$_).cases)" }) -join '; '
    return Pass $detail
}

function Test-Gate9GpuShader {
    if (-not $script:Tools.gpu.ok) {
        Add-Blocker '9' "RTX 4090 not detected (nvidia-smi: $($script:Tools.gpu.name)); GPU verification requires the workstation GPU"
        return Skip 'RTX 4090 / CUDA unavailable on this host'
    }
    $torch = Invoke-Python -Arguments @('-c', 'import torch; assert torch.cuda.is_available(), "cuda not available"; import json; print(json.dumps({"device": torch.cuda.get_device_name(0), "cuda": torch.version.cuda}))') -TimeoutMin 10 -LogName 'gate9-torch-cuda.log'
    if ($torch.exitCode -ne 0) { return Fail "torch CUDA validation failed (exit $($torch.exitCode)); see gate9-torch-cuda.log" }
    $preflight = Invoke-Python -Arguments @('-m', 'aurax.cli', 'gpu', 'preflight') -TimeoutMin 15 -LogName 'gate9-aurax-preflight.log'
    if ($preflight.exitCode -ne 0) { return Fail "aurax gpu preflight failed (exit $($preflight.exitCode)); see gate9-aurax-preflight.log" }
    # Shader/source compile errors must not have appeared during Unity import.
    $shaderErrors = @()
    $run = Get-LatestUnityRun
    if ($run) {
        foreach ($log in (Get-ChildItem -LiteralPath $run.FullName -Filter '*.log' -File -ErrorAction SilentlyContinue)) {
            $hits = Select-String -LiteralPath $log.FullName -Pattern 'Shader error|error CS\d+' -ErrorAction SilentlyContinue
            if ($hits) { $shaderErrors += "$($log.Name): $(($hits | Select-Object -First 2).Line.Trim())" }
        }
    }
    if ($shaderErrors.Count -gt 0) { return Fail ("shader/C# compile errors in Unity logs: " + (($shaderErrors | Select-Object -First 3) -join ' | ')) }
    $bench = Invoke-Python -Arguments @('-c', 'import torch,time; a=torch.randn(2048,2048,device="cuda"); torch.cuda.synchronize(); t=time.perf_counter(); [a@a for _ in range(3)]; torch.cuda.synchronize(); print(f"matmul2048x3={time.perf_counter()-t:.3f}s")') -TimeoutMin 10 -LogName 'gate9-gpu-bench.log'
    $perf = if ($bench.exitCode -eq 0) { $bench.stdout.Trim() } else { 'benchmark failed (recorded)' }
    return Pass "GPU=$($script:Tools.gpu.name); CUDA=$($script:Tools.gpu.cuda); $($torch.stdout.Trim()); aurax preflight ok; no shader/CS errors; $perf"
}

function Test-Gate10AndroidBuild {
    # ARCHITECTURE FIRST: this tree ships no Gradle project (no build.gradle /
    # gradlew anywhere). The only supported Android build path is Unity's
    # CrushXAndroidBuild.DevelopmentApk (isolated test package, commit-pinned).
    $gradleFiles = @(Get-ChildItem -Path $SourceRoot -Filter 'build.gradle' -File -Recurse -ErrorAction SilentlyContinue |
        Where-Object FullName -notmatch '\\node_modules\\|\\\.tools-node\\')
    $architecture = if ($gradleFiles.Count -gt 0) {
        "gradle project discovered: $($gradleFiles[0].FullName)"
    } else {
        'no Gradle project in source tree -> Unity Android build path (CrushXAndroidBuild.DevelopmentApk)'
    }
    Write-Step "Android architecture: $architecture"
    if (-not $script:Tools.unity.ok) {
        Add-Blocker '10' "Unity $UnityPinned unavailable — Android build cannot run"
        return Skip "Unity $UnityPinned not installed"
    }
    $exit = Invoke-UnityChecks -Extra @('-BuildAndroid', '-TimeoutMinutes', [string]$SuiteTimeoutMinutes)
    if ($exit -ne 0) { return Fail "Unity Android build failed (exit $exit); see unity-runs logs" }
    $apk = Get-ChildItem -Path (Join-Path $EvidenceRoot 'unity-runs') -Filter '*.apk' -File -Recurse -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $apk) { return Fail 'Unity reported success but no APK was discovered (path never assumed)' }
    $script:ApkPath = $apk.FullName
    return Pass "$architecture; APK discovered at $($apk.FullName) ($([math]::Round($apk.Length/1MB,1)) MB)"
}

function Test-Gate11ApkIntegrity {
    $apk = $null
    if ($script:ApkPath -and (Test-Path -LiteralPath $script:ApkPath)) { $apk = Get-Item -LiteralPath $script:ApkPath }
    if (-not $apk) {
        $apk = Get-ChildItem -Path (Join-Path $EvidenceRoot 'unity-runs') -Filter '*.apk' -File -Recurse -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
    }
    if (-not $apk) {
        Add-Blocker '11' 'no APK exists (gate 10 skipped or failed)'
        return Skip 'APK not available'
    }
    if ($apk.Length -le 0) { return Fail 'APK is empty' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    try {
        $zip = [System.IO.Compression.ZipFile]::OpenRead($apk.FullName)
        $names = @($zip.Entries | ForEach-Object FullName)
        $zip.Dispose()
    } catch { return Fail "APK is not a readable zip: $($_.Exception.Message)" }
    if ($names -notcontains 'AndroidManifest.xml') { return Fail 'AndroidManifest.xml missing from APK' }
    if ($names -notcontains 'classes.dex' -and -not ($names | Where-Object { $_ -like 'classes*.dex' })) { return Fail 'classes*.dex missing from APK' }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $apk.FullName).Hash.ToLowerInvariant()
    $sidecar = [pscustomobject]@{
        apk = $apk.FullName; bytes = $apk.Length; sha256 = $hash
        entries = $names.Count; verifiedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    $sidecar | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $EvidenceRoot 'apk-integrity.json') -Encoding utf8
    return Pass "$($apk.Name); $($apk.Length) bytes; sha256=$($hash.Substring(0,16))…; $($names.Count) zip entries incl. AndroidManifest.xml"
}

function Test-Gate12AdbInstall {
    if (-not $script:Tools.adb.ok) { Add-Blocker '12' 'adb not found (Android SDK platform-tools required)'; return Skip 'adb unavailable' }
    if (-not $script:Tools.adbDevice.ok) { Add-Blocker '12' 'no authorized ADB device connected'; return Skip 'no ADB device' }
    if (-not $AllowDeviceInstall) {
        Add-Blocker '12' 'device install requires explicit human authorization: re-run with -AllowDeviceInstall'
        return Skip 'authorization required (-AllowDeviceInstall)'
    }
    $apk = Get-ChildItem -Path (Join-Path $EvidenceRoot 'unity-runs') -Filter '*.apk' -File -Recurse -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $apk) { Add-Blocker '12' 'no APK to install'; return Skip 'APK unavailable' }
    $install = & $script:Tools.adb.path -s $script:Tools.adbDevice.serial install -r $apk.FullName 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -or $install -notmatch 'Success') { return Fail "adb install failed: $($install.Trim())" }
    $pkg = 'in.crushx.lens.pr3test'
    $summarySidecar = Get-ChildItem -Path (Join-Path $EvidenceRoot 'unity-runs') -Filter '*build-info.json' -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($summarySidecar) {
        try { $info = Get-Content -LiteralPath $summarySidecar.FullName -Raw | ConvertFrom-Json; if ($info.packageId) { $pkg = $info.packageId } } catch { }
    }
    $path = (& $script:Tools.adb.path -s $script:Tools.adbDevice.serial shell pm path $pkg 2>&1 | Out-String).Trim()
    if ($path -notmatch [regex]::Escape($pkg)) { return Fail "package $pkg not installed after adb install" }
    return Pass "installed $pkg on $($script:Tools.adbDevice.model) ($($script:Tools.adbDevice.serial)); pm path ok"
}

function Test-Gate13PhysicalDeviceQa {
    if (-not $script:Tools.adbDevice.ok) { Add-Blocker '13' 'no ADB device — physical QA cannot start'; return Skip 'no device' }
    $dev = $script:Tools.adbDevice
    $facts = [pscustomobject]@{
        serial = $dev.serial; model = $dev.model; isOnePlus9ProLE2121 = $dev.isOnePlus9Pro
        android = (& $script:Tools.adb.path -s $dev.serial shell getprop ro.build.version.release 2>$null | Out-String).Trim()
        sdk = (& $script:Tools.adb.path -s $dev.serial shell getprop ro.build.version.sdk 2>$null | Out-String).Trim()
        abi = (& $script:Tools.adb.path -s $dev.serial shell getprop ro.product.cpu.abi 2>$null | Out-String).Trim()
        capturedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    $facts | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $EvidenceRoot 'device-facts.json') -Encoding utf8
    if (-not $dev.isOnePlus9Pro) {
        Add-Blocker '13' "connected device is '$($dev.model)', expected OnePlus 9 Pro LE2121 — results recorded, not accepted as the target device"
        return Skip 'unexpected device model'
    }
    # Automated launch smoke only. The full 25-step physical QA plan stays a
    # human-executed gate: docs/EDITOR-DEVICE-QA-REPORT.md (record results there).
    $pkg = 'in.crushx.lens.pr3test'
    & $script:Tools.adb.path -s $dev.serial shell monkey -p $pkg -c android.intent.category.LAUNCHER 1 2>&1 | Out-Null
    Start-Sleep -Seconds 6
    $fatal = (& $script:Tools.adb.path -s $dev.serial logcat -d -t 400 2>$null | Select-String -Pattern 'FATAL EXCEPTION' | Select-Object -First 3)
    if ($fatal) { return Fail "launch smoke hit FATAL EXCEPTION: $($fatal.Line.Trim())" }
    Add-Blocker '13' 'full 25-step physical QA remains HUMAN-required: run docs/EDITOR-DEVICE-QA-REPORT.md and record real results'
    return Pass "LE2121 identified ($($dev.serial)); launch smoke clean (no FATAL EXCEPTION); full 25-step QA pending human execution"
}

function Test-Gate14EvidenceExport {
    $report = [pscustomobject]@{
        runner = 'CrushX-WINDOWS-MASTER-VERIFY.ps1'
        generatedAt = (Get-Date).ToUniversalTime().ToString('o')
        sourceRoot = $SourceRoot
        commit = (& git -C $SourceRoot rev-parse HEAD 2>&1 | Out-String).Trim()
        tools = $script:Tools
        gates = $script:GateResults
        blockers = $script:Blockers
        claims = @(
            'No deploy, no release signing, no publishing, no model promotion happens in this runner.',
            'Physical-device QA beyond the launch smoke requires human execution of docs/EDITOR-DEVICE-QA-REPORT.md.',
            'AURA-X GPU training is separate: CrushX-AURA-R169-WINDOWS-GPU.zip.'
        )
    }
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding utf8
    $manifestPath = Join-Path $EvidenceRoot 'SHA256SUMS-WINDOWS.txt'
    $lines = @()
    Get-ChildItem -LiteralPath $EvidenceRoot -File -Recurse | Where-Object Name -ne 'SHA256SUMS-WINDOWS.txt' | Sort-Object FullName | ForEach-Object {
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
        $rel = $_.FullName.Substring($EvidenceRoot.Length + 1) -replace '\\', '/'
        $lines += "$hash  ./$rel"
    }
    $lines | Set-Content -LiteralPath $manifestPath -Encoding ascii
    $passed = @($script:GateResults.Values | Where-Object status -eq 'passed').Count
    $failed = @($script:GateResults.Values | Where-Object status -eq 'failed').Count
    $skipped = @($script:GateResults.Values | Where-Object status -eq 'skipped').Count
    Write-Step "EVIDENCE: $passed passed, $failed failed, $skipped skipped/blocked"
    Write-Step "report: $ReportPath"
    Write-Step "manifest: $manifestPath"
    return Pass "report + $($lines.Count)-file evidence manifest written"
}

# ----------------------------------------------------------- gate framework
function Pass([string]$Detail) { return [pscustomobject]@{ status = 'passed'; detail = $Detail } }
function Fail([string]$Detail) { return [pscustomobject]@{ status = 'failed'; detail = $Detail } }
function Skip([string]$Detail) { return [pscustomobject]@{ status = 'skipped'; detail = $Detail } }

$Gates = [ordered]@{
    1  = @{ name = 'Source integrity';            mandatory = $true;  fn = ${function:Test-Gate1SourceIntegrity} }
    2  = @{ name = 'Dependency preflight';        mandatory = $true;  fn = ${function:Test-Gate2DependencyPreflight} }
    3  = @{ name = 'Full Node regression';        mandatory = $true;  fn = ${function:Test-Gate3NodeRegression} }
    4  = @{ name = 'Full Python regression';      mandatory = $true;  fn = ${function:Test-Gate4PythonRegression} }
    5  = @{ name = 'Real-browser regression';     mandatory = $true;  fn = ${function:Test-Gate5BrowserRegression} }
    6  = @{ name = 'Media encode/decode';         mandatory = $true;  fn = ${function:Test-Gate6MediaEncodeDecode} }
    7  = @{ name = 'Unity compilation + tests';   mandatory = $false; fn = ${function:Test-Gate7UnityCompilation} }
    8  = @{ name = 'Unity test results';          mandatory = $false; fn = ${function:Test-Gate8UnityTestResults} }
    9  = @{ name = 'GPU + shader verification';   mandatory = $false; fn = ${function:Test-Gate9GpuShader} }
    10 = @{ name = 'Android build';               mandatory = $false; fn = ${function:Test-Gate10AndroidBuild} }
    11 = @{ name = 'APK integrity';               mandatory = $false; fn = ${function:Test-Gate11ApkIntegrity} }
    12 = @{ name = 'ADB install (authorized)';    mandatory = $false; fn = ${function:Test-Gate12AdbInstall} }
    13 = @{ name = 'Physical-device QA';          mandatory = $false; fn = ${function:Test-Gate13PhysicalDeviceQa} }
    14 = @{ name = 'Final evidence export';       mandatory = $true;  fn = ${function:Test-Gate14EvidenceExport} }
}

# ------------------------------------------------------------------- main
Write-Step "CrushX ALL-SYSTEMS master verification — root: $SourceRoot"
$script:Tools = Detect-Tools
Write-Step ("Toolchain: node={0} python={1} ffmpeg={2} unity={3} sdk={4} jdk={5} gradle={6} gpu={7} adb={8} device={9}" -f `
    $script:Tools.node.version, $script:Tools.python.version, $script:Tools.ffmpeg.ok, `
    $script:Tools.unity.ok, $script:Tools.androidSdk.ok, $script:Tools.jdk.ok, `
    $script:Tools.gradle.ok, $script:Tools.gpu.name, $script:Tools.adb.ok, $script:Tools.adbDevice.model)

if ($Resume -and (Test-Path -LiteralPath $CheckpointPath)) {
    $saved = Get-Content -LiteralPath $CheckpointPath -Raw | ConvertFrom-Json
    foreach ($property in $saved.gates.PSObject.Properties) {
        if ($property.Value.status -eq 'passed') { $script:GateResults[[int]$property.Name] = $property.Value }
    }
    Write-Step "Resume: $(@($script:GateResults.Count)) gate(s) already passed will be skipped."
}

$stopReason = $null
foreach ($key in $Gates.Keys) {
    if ($OnlyGate.Count -gt 0 -and $OnlyGate -notcontains [int]$key) { continue }
    $gate = $Gates[$key]
    if ($script:GateResults.Contains($key) -and $script:GateResults[$key].status -eq 'passed') {
        Write-Step "Gate $key $($gate.name): already passed (resume)"
        continue
    }
    Write-Step "Gate $key/$($Gates.Count) — $($gate.name) …"
    $started = Get-Date
    try {
        $result = & $gate.fn
    } catch {
        $result = Fail "unhandled error: $($_.Exception.Message)"
    }
    $result | Add-Member -NotePropertyName durationMs -NotePropertyValue ([int]((Get-Date) - $started).TotalMilliseconds) -Force
    $script:GateResults[$key] = $result
    Save-Checkpoint
    $icon = switch ($result.status) { 'passed' { 'OK' } 'failed' { 'FAIL' } 'skipped' { 'SKIP' } default { '?' } }
    Write-Step "Gate $key → $($result.status.ToUpper()): $($result.detail)"
    if ($result.status -eq 'failed' -and $gate.mandatory) {
        $stopReason = "mandatory gate $key ($($gate.name)) failed: $($result.detail)"
        break
    }
}

if ($stopReason) {
    Write-Host "`nSAFE STOP — $stopReason" -ForegroundColor Red
    Write-Host 'No later gates were attempted. Fix the failure or re-run with -Resume after a fix.'
    # Still export partial evidence so the failure itself is auditable.
    try { & $Gates[14].fn | Out-Null } catch { Write-Warning "evidence export failed: $($_.Exception.Message)" }
    Save-Checkpoint
    exit 1
}

$failedCount = @($script:GateResults.Values | Where-Object status -eq 'failed').Count
$blockedCount = $script:Blockers.Count
if ($failedCount -gt 0) {
    Write-Host "`nCompleted with $failedCount non-mandatory failure(s) and $blockedCount blocker(s). See report.json." -ForegroundColor Yellow
    exit 1
}
Write-Host "`nAll attempted gates passed. $blockedCount blocker(s) recorded (toolchain/device/manual) — see report.json." -ForegroundColor Green
if ($blockedCount -gt 0) { exit 0 } else { exit 0 }
