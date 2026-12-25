@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1 || goto nonode
if not exist node_modules\express\package.json (
  call npm.cmd ci --cache .cache\npm --no-audit --no-fund --ignore-scripts
  if errorlevel 1 goto failed
)
node scripts\setup.js
if errorlevel 1 goto failed
node scripts\running.js
if not errorlevel 1 (
  node scripts\desktop.js
  exit /b 0
)
if not exist dist\index.html (
  if not exist node_modules\typescript\package.json (
    call npm.cmd install --include=dev --ignore-scripts --cache .cache\npm --no-audit --no-fund
    if errorlevel 1 goto failed
  )
  call npm.cmd run build
  if errorlevel 1 goto failed
)
start "" /b node scripts\desktop.js
node --experimental-strip-types scripts\start.js
if errorlevel 1 goto failed
exit /b 0
:nonode
echo Please install Node.js 22.16 or later.
:failed
echo Startup failed. Read README.md for troubleshooting.
pause
exit /b 1
