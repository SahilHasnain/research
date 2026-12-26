<#
.SYNOPSIS
  Registers "Naat Dev Servers" to start the local frontend + backend at logon.

.DESCRIPTION
  Runs scripts/start-dev-servers.ps1 hidden after logon. The launcher checks
  ports 8787 (API) and 5174 (Vite) before starting anything, so it is safe to
  run repeatedly. The task is registered but NOT started unless -StartNow is
  passed.

  Registering a Task Scheduler task requires an elevated shell. If registration
  fails with Access denied, use install-dev-server-startup.ps1 instead (no admin
  required; per-user Startup folder).
#>
[CmdletBinding()]
param(
  [string]$TaskName = "Naat Dev Servers",
  [switch]$StartNow
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root "scripts\start-dev-servers.ps1"
if (-not (Test-Path $launcher)) { throw "Missing launcher: $launcher" }

$user = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""

$trigger = New-ScheduledTaskTrigger -AtLogOn

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 5)

$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "Starts local Shorts API (:8787) and Vite dev server (:5174) at logon. Logs in queue\logs." `
  -Force | Out-Null

Write-Host "Registered task '$TaskName'"
Write-Host "  trigger:  at logon"
Write-Host "  launcher: $launcher"
Write-Host "  urls:     http://127.0.0.1:8787 and http://127.0.0.1:5174"
Write-Host "  logs:     $root\queue\logs\dev-*.log"

if ($StartNow) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "  task started now"
} else {
  Write-Host "  not started now - will run at next logon"
}
