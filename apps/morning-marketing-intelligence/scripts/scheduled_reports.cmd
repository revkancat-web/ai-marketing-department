@echo off
rem Usage: scheduled_reports.cmd weekly^|monthly   (read-only; saves files to reports\scheduled, sends nothing)
rem Run by the Windows tasks "Weekly client reports" and "Monthly client reports". Waits up to 5 min for the app.
setlocal
set /a n=0
:wait
curl -s -f -o nul -m 5 http://127.0.0.1:8000/health && goto ready
set /a n+=1
if %n% geq 30 (
  if not exist "%~dp0..\..\..\reports\scheduled" mkdir "%~dp0..\..\..\reports\scheduled"
  echo %DATE% %TIME% %1 reports not made: the app was not running>>"%~dp0..\..\..\reports\scheduled\_FAILED.txt"
  exit /b 1
)
timeout /t 10 /nobreak >nul
goto wait
:ready
node "%~dp0scheduled_reports.js" %1
set "result=%errorlevel%"
rem Show the folder so you know the reports are there.
explorer "%~dp0..\..\..\reports\scheduled"
exit /b %result%
