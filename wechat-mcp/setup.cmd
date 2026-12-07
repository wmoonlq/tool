@echo off
rem One-click setup: download the portable package and register it in opencode.
rem Double-click this file, or run it from cmd.
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Register %*
set "code=%ERRORLEVEL%"
echo.
if not "%code%"=="0" (
    echo [FAILED] exit code %code%
    echo If the target directory is busy, quit opencode completely and try again.
) else (
    echo [OK] Restart opencode, then say: send a test message to 文件传输助手
)
echo.
pause
exit /b %code%
