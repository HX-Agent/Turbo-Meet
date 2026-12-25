@echo off
setlocal
cd /d "%~dp0"
node scripts\stop.js
if errorlevel 1 pause
