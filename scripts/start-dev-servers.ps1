<#
.SYNOPSIS
  Starts the local web dev servers if they are not already listening.

.DESCRIPTION
  Backend:  scripts/shorts-server.cjs on 127.0.0.1:8787
  Frontend: web/node_modules/vite/bin/vite.js on 127.0.0.1:5174 (proxies /api and /media to 8787)

  Port checks make this safe to run repeatedly. Output from each server is
  appended to queue\logs\dev-api.out.log / dev-api.err.log and
  queue\logs\dev-web.out.log / dev-web.err.log.
#>
[CmdletBinding()]
param(
  [int]$ApiPort = 8787,
  [int]$WebPort = 5174
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$web = Join-Path $root "web"
$logDir = Join-Path $root "queue\logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$taskLog = Join-Path $logDir "dev-servers-task.log"

function Write-Log {
  param([string]$Message)
  $line = "[{0}] {1}" -f (Get-Date).ToString("s"), $Message
  Add-Content -Path $taskLog -Value $line
  Write-Host $line
}

function Test-Port {
  param([int]$Port)
  try {
    return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  } catch {
    return $false
  }
}

$node = (Get-Command node -ErrorAction Stop).Source

if (Test-Port $ApiPort) {
  Write-Log "backend already listening on $ApiPort"
} else {
  $apiScript = Join-Path $root "scripts\shorts-server.cjs"
  $out = Join-Path $logDir "dev-api.out.log"
  $err = Join-Path $logDir "dev-api.err.log"
  Start-Process -FilePath $node -ArgumentList @("`"$apiScript`"") `
    -WorkingDirectory $root -RedirectStandardOutput $out -RedirectStandardError $err `
    -WindowStyle Hidden | Out-Null
  Write-Log "started backend on $ApiPort"
}

if (Test-Port $WebPort) {
  Write-Log "frontend already listening on $WebPort"
} else {
  $viteCli = Join-Path $web "node_modules\vite\bin\vite.js"
  if (-not (Test-Path $viteCli)) {
    throw "Vite is not installed at $viteCli (run npm --prefix web install first)"
  }
  $out = Join-Path $logDir "dev-web.out.log"
  $err = Join-Path $logDir "dev-web.err.log"
  Start-Process -FilePath $node -ArgumentList @("`"$viteCli`"") `
    -WorkingDirectory $web -RedirectStandardOutput $out -RedirectStandardError $err `
    -WindowStyle Hidden | Out-Null
  Write-Log "started frontend on $WebPort"
}

Write-Log "backend http://127.0.0.1:$ApiPort  frontend http://127.0.0.1:$WebPort"
