#!/usr/bin/env bash
# Crypto Paper Trading Simulator - one-click start (Mac / Linux)
set -e
cd "$(dirname "$0")"

if ! command -v bun >/dev/null 2>&1; then
    echo ""
    echo "[提示] 未检测到 Bun 运行时，暂时无法启动。"
    echo ""
    echo "请先安装 Bun，任选一种方式："
    echo "  1. 在终端运行官网提供的一行安装命令（见 Bun 官网首页）"
    echo "  2. 或访问 Bun 官网下载安装包。"
    echo ""
    echo "安装完成后，重新运行本脚本即可。"
    exit 1
fi

echo "[1/2] 正在安装依赖（首次较慢，请稍候）..."
bun install

echo "[2/2] 正在构建并启动服务..."
echo "启动完成后请在浏览器打开 http://localhost:3000"

# Try to open the browser automatically once the server is warming up.
(
    sleep 8
    (xdg-open http://localhost:3000 >/dev/null 2>&1 || open http://localhost:3000 >/dev/null 2>&1) || true
) &

bun start
