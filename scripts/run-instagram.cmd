@echo off
rem One capped Instagram post per scheduled run.
rem Launched hidden by run-instagram-hidden.vbs from the "Naat Instagram Upload"
rem scheduled task; can also be run manually from a terminal.
setlocal
set "ROOT=%~dp0.."
cd /d "%ROOT%" || exit /b 1

set "LOGDIR=%ROOT%\queue\logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"

for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set "STAMP=%%i"
set "LOG=%LOGDIR%\instagram-%STAMP%.log"

>>"%LOG%" echo [%DATE% %TIME%] starting scheduled Instagram upload
node scripts\instagram-daily.cjs >>"%LOG%" 2>&1
set "CODE=%ERRORLEVEL%"
>>"%LOG%" echo [%DATE% %TIME%] scheduled Instagram upload exited with code %CODE%
exit /b %CODE%
