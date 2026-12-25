@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\sharp\package.json (
  call npm.cmd ci --ignore-scripts --cache .cache\npm --no-audit --no-fund
  if errorlevel 1 goto failed
)
if not exist dist\index.html (
  if not exist node_modules\typescript\package.json (
    call npm.cmd install --include=dev --ignore-scripts --cache .cache\npm --no-audit --no-fund
    if errorlevel 1 goto failed
  )
  call npm.cmd run build
  if errorlevel 1 goto failed
)
node --experimental-strip-types --disable-warning=ExperimentalWarning scripts\internet.js --prepare
if not errorlevel 1 exit /b 0
:failed
echo Internet trial failed. Check Docker Desktop and README.md.
pause
exit /b 1
