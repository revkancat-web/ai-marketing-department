@echo off
rem Starts the app in a minimised window and opens it in your browser.
cd /d "%~dp0"
start "Morning Marketing Intelligence" /min ".venv\Scripts\python.exe" scripts\serve.py
timeout /t 3 >nul
start "" "http://127.0.0.1:8000/"
