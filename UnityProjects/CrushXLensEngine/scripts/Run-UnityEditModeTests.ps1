[CmdletBinding()]
param(
    [string]$UnityEditorPath,
    [string]$TestFilter
)

$ErrorActionPreference = 'Stop'
$ProjectPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ProjectVersionFile = Join-Path $ProjectPath 'ProjectSettings/ProjectVersion.txt'
$VersionLine = Select-String -Path $ProjectVersionFile -Pattern '^m_EditorVersion:\s*(.+)$' | Select-Object -First 1
if (-not $VersionLine) { throw "Could not read the project's Unity version from $ProjectVersionFile" }
$RequiredVersion = $VersionLine.Matches[0].Groups[1].Value.Trim()

if (-not $UnityEditorPath) { $UnityEditorPath = $env:UNITY_EDITOR }
$Candidates = @()
if ($UnityEditorPath) { $Candidates += $UnityEditorPath }
$EditorRoots = @(
    (Join-Path $env:ProgramFiles 'Unity/Hub/Editor'),
    (Join-Path ${env:ProgramFiles(x86)} 'Unity/Hub/Editor'),
    (Join-Path $env:ProgramFiles 'Unity'),
    (Join-Path $env:ProgramFiles 'Unity Hub/Editor')
) | Where-Object { $_ -and (Test-Path $_) }
foreach ($Root in $EditorRoots) {
    Get-ChildItem -Path $Root -Filter Unity.exe -File -Recurse -ErrorAction SilentlyContinue |
        ForEach-Object { $Candidates += $_.FullName }
}
$Candidates = $Candidates | Select-Object -Unique
$Unity = $null
foreach ($Candidate in $Candidates) {
    if (-not (Test-Path $Candidate)) { continue }
    $ParentVersion = Split-Path (Split-Path (Split-Path $Candidate -Parent) -Parent) -Leaf
    if ($ParentVersion -eq $RequiredVersion) { $Unity = $Candidate; break }
}
if (-not $Unity) {
    Write-Error "BLOCKED: Unity $RequiredVersion was not found. Install that project version in Unity Hub or pass -UnityEditorPath. No tests were run."
    exit 2
}

$ResultsDirectory = Join-Path $env:TEMP 'CrushX-Unity-EditMode'
New-Item -ItemType Directory -Force -Path $ResultsDirectory | Out-Null
$ResultsFile = Join-Path $ResultsDirectory 'editmode-results.xml'
$LogFile = Join-Path $ResultsDirectory 'unity-editor.log'
$Arguments = @('-batchmode', '-nographics', '-projectPath', $ProjectPath, '-runTests', '-testPlatform', 'EditMode', '-testResults', $ResultsFile, '-logFile', $LogFile, '-quit')
if ($TestFilter) { $Arguments += @('-testFilter', $TestFilter) }
Write-Host "Unity Editor: $Unity"
Write-Host "Project version: $RequiredVersion"
Write-Host "Test results: $ResultsFile"
& $Unity @Arguments
$UnityExitCode = $LASTEXITCODE
if (Test-Path $LogFile) { Get-Content $LogFile -Tail 80 }
if ($UnityExitCode -ne 0) {
    Write-Error "FAILED: Unity EditMode test run exited with code $UnityExitCode. See $LogFile and $ResultsFile."
    exit $UnityExitCode
}
if (-not (Test-Path $ResultsFile)) {
    Write-Error "FAILED: Unity returned success but did not produce test results at $ResultsFile."
    exit 3
}
Write-Host "Unity EditMode test results written to $ResultsFile"
