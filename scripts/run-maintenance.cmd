@echo off
rem One maintenance run per day: publish reprocessed videos, then Shorts.
rem Launched hidden by run-maintenance-hidden.vbs from the "Naat Maintenance"
rem scheduled task; can also be run manually from a terminal.
setlocal
set "ROOT=%~dp0.."
cd /d "%ROOT%" || exit /b 1

set "LOGDIR=%ROOT%\queue\logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"

for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set "STAMP=%%i"
set "LOG=%LOGDIR%\maintenance-%STAMP%.log"

>>"%LOG%" echo [%DATE% %TIME%] starting daily maintenance
node scripts\daily-maintenance.cjs >>"%LOG%" 2>&1
set "CODE=%ERRORLEVEL%"
>>"%LOG%" echo [%DATE% %TIME%] daily maintenance exited with code %CODE%
exit /b %CODE%
