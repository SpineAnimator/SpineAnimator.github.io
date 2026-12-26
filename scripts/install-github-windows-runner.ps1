[CmdletBinding()]
param(
  [string]$RunnerVersion = "2.332.0",
  [string]$RunnerName = $env:COMPUTERNAME,
  [string]$RunnerLabels = "self-hosted,Windows,X64,psd-converter",
  [string]$RunnerRoot = "C:\actions-runner"
)

$ErrorActionPreference = "Stop"
if (-not $IsWindows -and $env:OS -ne "Windows_NT") {
  throw "This installer must run in Windows PowerShell on a Windows host."
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Warning "Git is not installed. Install Git for Windows before running PSD workflows."
}
if (-not (Test-Path $RunnerRoot)) {
  New-Item -ItemType Directory -Path $RunnerRoot | Out-Null
}
if (Get-Service -Name "actions.runner*" -ErrorAction SilentlyContinue) {
  throw "A GitHub Actions runner service already exists. Remove or reuse it instead of installing a duplicate."
}

$repo = "https://github.com/SpineAnimator/SpineAnimator.github.io"
$archive = Join-Path $env:TEMP "actions-runner-win-x64.zip"
$url = "https://github.com/actions/runner/releases/download/v$RunnerVersion/actions-runner-win-x64-$RunnerVersion.zip"

Write-Host "Downloading GitHub Actions runner $RunnerVersion..."
Invoke-WebRequest -Uri $url -OutFile $archive
Expand-Archive -Path $archive -DestinationPath $RunnerRoot -Force
Remove-Item $archive -Force

Write-Host ""
Write-Host "Create a short-lived runner registration token in:"
Write-Host "$repo/settings/actions/runners/new"
Write-Host "Paste it below. It is passed only to config.cmd and is not written to this script."
$secureToken = Read-Host "One-time GitHub runner registration token" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
  Push-Location $RunnerRoot
  try {
    & .\config.cmd --url $repo --token $token --name $RunnerName --labels $RunnerLabels --work _work --unattended --replace
    if ($LASTEXITCODE -ne 0) { throw "Runner configuration failed with exit code $LASTEXITCODE" }
    & .\svc.cmd install
    if ($LASTEXITCODE -ne 0) { throw "Runner service installation failed with exit code $LASTEXITCODE" }
    & .\svc.cmd start
    if ($LASTEXITCODE -ne 0) { throw "Runner service start failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
    $token = $null
  }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  $secureToken.Dispose()
}
Write-Host "Runner installed as a Windows service. Confirm it is Online in GitHub Settings > Actions > Runners."
