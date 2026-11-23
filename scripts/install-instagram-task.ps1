<#
.SYNOPSIS
  Registers the capped "Naat Instagram Upload" Windows scheduled task.

.DESCRIPTION
  Runs four times a day (10:00, 13:00, 16:00, 19:00 by default) while the user
  is logged on. Each run posts at most ONE existing YouTube Short to the single
  Instagram account: custom Shorts first, auto Shorts only as fallback.

  instagram-daily.cjs and instagram-reel-bot.cjs enforce a shared 4/day cap, so
  extra triggers become successful no-ops instead of duplicate posts.

  Output is appended to queue\logs\instagram-<date>.log. Playwright runs in the
  interactive user session so security challenges can be solved if needed.

  NOTE: the task is registered but NOT started. Use -StartNow only if you really
  want an immediate post.
#>
[CmdletBinding()]
param(
  [string]$TaskName = "Naat Instagram Upload",
  [string[]]$Times = @("10:00", "13:00", "16:00", "19:00"),
  [switch]$StartNow
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root "scripts\run-instagram-hidden.vbs"
if (-not (Test-Path $launcher)) { throw "Missing launcher: $launcher" }

$user = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute "wscript.exe" `
  -Argument "//B //Nologo `"$launcher`"" `
  -WorkingDirectory $root

$triggers = foreach ($time in $Times) {
  New-ScheduledTaskTrigger -Daily -At $time
}

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 45) `
  -RestartCount 1 `
  -RestartInterval (New-TimeSpan -Minutes 10)

$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName `
  -Action $action `
  -Trigger $triggers `
  -Settings $settings `
  -Principal $principal `
  -Description "Posts one existing Short to the single Instagram account per run (custom first, 4/day cap). Logs in queue\logs." `
  -Force | Out-Null

Write-Host "Registered task '$TaskName'"
Write-Host "  times:    $($Times -join ', ')"
Write-Host "  launcher: $launcher"
Write-Host "  logs:     $root\queue\logs\instagram-<date>.log"
Write-Host "  cap:      4 posts/day (NAAT_REELS_PER_DAY overrides)"

if ($StartNow) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "  task started now"
} else {
  Write-Host "  not started now - first run will be at the next scheduled time"
}
