@echo off
setlocal
cd /d "%~dp0"

where bun >nul 2>nul
if not errorlevel 1 goto usebun
where node >nul 2>nul
if not errorlevel 1 goto usenode

echo [Branchline] Bun or Node.js 18+ is required in PATH.
pause
exit /b 1

:usebun
bun branchline-server.mjs %*
exit /b %errorlevel%

:usenode
node branchline-server.mjs %*
exit /b %errorlevel%
