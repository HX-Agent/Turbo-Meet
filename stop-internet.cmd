@echo off
setlocal
cd /d "%~dp0"
node scripts\internet.js --stop
if errorlevel 1 pause
