@echo off
cd /d "%~dp0"
if not exist "dist-electron\main.mjs" (
  call npm.cmd run build
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
