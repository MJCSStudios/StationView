@echo off
setlocal
cd /d "%~dp0"
where pwsh.exe >nul 2>nul
if errorlevel 1 (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\Deploy-StationView.ps1" %*
) else (
  pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\Deploy-StationView.ps1" %*
)
set "deploy_result=%errorlevel%"
echo.
pause
exit /b %deploy_result%