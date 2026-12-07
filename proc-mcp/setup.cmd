@echo off
rem One-click setup: download proc-mcp and register it in opencode.
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Register %*
set "code=%ERRORLEVEL%"
echo.
if not "%code%"=="0" (
    echo [FAILED] exit code %code%
    echo If the target directory is busy, quit opencode completely and try again.
) else (
    echo [OK] Restart opencode, then ask: is 8080 in use?
)
echo.
pause
exit /b %code%
