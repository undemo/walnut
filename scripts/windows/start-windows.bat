@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-windows.ps1" -Entry "%~dp0app\src\main.js"
set "rc=%errorlevel%"
if not "%rc%"=="0" pause
exit /b %rc%
