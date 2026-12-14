@echo off
chcp 65001 >nul
title 婚礼执行总控 · 本地服务
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   没有检测到 Node.js，请先安装：https://nodejs.org
  echo.
  pause
  exit /b 1
)
node server.js
echo.
echo   服务已停止。
pause
