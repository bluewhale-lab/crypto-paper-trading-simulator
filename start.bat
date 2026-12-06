@echo off
chcp 65001 >nul
setlocal
cd /d %~dp0
title Crypto Paper Trading Simulator

where bun >nul 2>nul
if %errorlevel% neq 0 (
    echo.
    echo [提示] 未检测到 Bun 运行时，暂时无法启动。
    echo.
    echo 请先安装 Bun，任选一种方式：
    echo   1. 打开 PowerShell，运行这一行：
    echo        powershell -c "irm bun.sh/install.ps1 | iex"
    echo   2. 或访问 https://bun.sh 下载安装。
    echo.
    echo 安装完成后，重新双击本文件即可。
    echo.
    pause
    exit /b 1
)

echo [1/2] 正在安装依赖（首次较慢，请稍候）...
call bun install
if %errorlevel% neq 0 (
    echo.
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
)

echo [2/2] 正在构建并启动服务...
echo 启动完成后会自动打开浏览器；也可手动访问 http://localhost:3000
start "" /min cmd /c "ping -n 10 127.0.0.1 >nul & start http://localhost:3000"
call bun start

echo.
echo 服务已停止。
pause
