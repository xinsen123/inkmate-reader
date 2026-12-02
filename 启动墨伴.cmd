@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 墨伴 AI 深度陪读 (http://127.0.0.1:3847) ...
start "" http://127.0.0.1:3847
npx.cmd tsx server/index.ts
pause
