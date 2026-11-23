<#
.SYNOPSIS
  Registers the daily "Naat Maintenance" Windows scheduled task.

.DESCRIPTION
  Runs once a day at 00:01 (just after the daily upload budgets reset, and
  just before the main queue task's :05 run):

    * replacement phase: publish reprocessed videos and retire the old ones
    * afterwards: upload the two daily Shorts with full-upload caps reduced
      to 1/channel so the YouTube quota is not exceeded

  Output is appended to queue\logs\maintenance-<date>.log. The task starts
  hidden and only runs while the user is logged on (no stored password).
#>
[CmdletBinding()]
param(
  [string]$TaskName = "Naat Maintenance",
  [string]$At = "00:01",
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root "scripts\run-maintenance-hidden.vbs"
if (-not (Test-Path $launcher)) { throw "Missing launcher: $launcher" }

$user = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute "wscript.exe" `
  -Argument "//B //Nologo `"$launcher`"" `
  -WorkingDirectory $root

# Repeat every 2 hours so a failed early-morning run (e.g. network not up yet)
# is retried later the same day. daily-maintenance.cjs allows only one
# SUCCESSFUL run per date, so the extra triggers are harmless no-ops.
$start = (Get-Date).Date.AddDays(1).AddMinutes([int]($At.Split(':')[0]) * 60 + [int]($At.Split(':')[1]))
$trigger = New-ScheduledTaskTrigger -Once -At $start `
  -RepetitionInterval (New-TimeSpan -Hours 2) `
  -RepetitionDuration (New-TimeSpan -Days 3650)

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 12) `
  -RestartCount 2 `
  -RestartInterval (New-TimeSpan -Minutes 10)

$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "Publishes reprocessed videos first, then uploads the two daily Shorts within quota. Logs in queue\logs." `
  -Force | Out-Null

Write-Host "Registered task '$TaskName' (daily at $At)"
Write-Host "  launcher: $launcher"
Write-Host "  logs:     $root\queue\logs\maintenance-<date>.log"

if (-not $NoStart) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "  task started now (check queue\logs for progress)"
}
