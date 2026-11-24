<#
.SYNOPSIS
  Start Debug-Lite server with a unified log directory (<dataDir>/logs).

.DESCRIPTION
  B2 (2026-11-24): all log writers point at <dataDir>/logs:
    - server process (server/logging.js sink) -> <dataDir>/logs/server.log
      (size based rotation + retention days, built in)
    - stdout / stderr (redirected by this script) -> <dataDir>/logs/srv-out.log / srv-err.log
  A best-effort tools/log-rotate.cjs pass runs before start (failure does not block start).

  prod mode: only warn/error are written, and per-request access log (api.req/api.res) is disabled.
             This is the mode for the 2C2G deployment.
  dev  mode: keep legacy behaviour (debug level + access log).

  NOTE: this file is intentionally ASCII-only so Windows PowerShell 5.1
  (which reads BOM-less scripts as ANSI) can parse it.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-server.ps1 -Mode prod
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-server.ps1 -Mode dev -Port 3001 -Foreground
#>
param(
  [ValidateSet('dev', 'prod')][string]$Mode = 'prod',
  [int]$Port = 3000,
  [string]$DataDir = '',
  [int]$MaxOldSpaceMB = 1024,
  [switch]$Foreground
)

$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($DataDir -eq '') { $DataDir = Join-Path $root 'runtime' }
$DataDir = [System.IO.Path]::GetFullPath($DataDir)
$logDir = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$env:DL_DATA_DIR = $DataDir
$env:DL_PORT = "$Port"
$env:DL_LOG_MODE = $Mode
if (-not $env:DL_LOG_DIR) { $env:DL_LOG_DIR = $logDir }

# Best-effort cleanup before start: oversized rotation / expired purge.
try {
  & node (Join-Path $root 'tools\log-rotate.cjs') --data-dir $DataDir --dir $logDir | Out-Host
} catch {
  Write-Warning "log-rotate failed (ignored): $($_.Exception.Message)"
}

$serverEntry = Join-Path $root 'server\index.js'
$nodeArgs = @("--max-old-space-size=$MaxOldSpaceMB", $serverEntry)

if ($Foreground) {
  Write-Host "[start] mode=$Mode port=$Port dataDir=$DataDir logs=$logDir (foreground)"
  & node @nodeArgs
  exit $LASTEXITCODE
}

$outLog = Join-Path $logDir 'srv-out.log'
$errLog = Join-Path $logDir 'srv-err.log'
$proc = Start-Process -FilePath 'node' -ArgumentList $nodeArgs -WorkingDirectory $root `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -WindowStyle Hidden
Write-Host "[start] pid=$($proc.Id) mode=$Mode port=$Port dataDir=$DataDir logs=$logDir"
Write-Host "[start] stdout=$outLog stderr=$errLog"
