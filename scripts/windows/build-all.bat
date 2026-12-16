@echo off
rem Build walnut Windows installer. Run this file, not build-all.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-all.ps1"
echo.
pause
