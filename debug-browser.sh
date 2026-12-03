#!/usr/bin/env bash
# ============================================================
#  debug-browser.sh —— macOS / Linux 下用调试端口启动 Chrome
#
#  与 Windows 版的差异：
#    - Edge 在 Linux 上二进制名可能是 microsoft-edge / microsoft-edge-stable
#    - macOS 的路径在 /Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge
#    - macOS/Linux 没有 App-Bound Encryption 问题，
#      但同样必须用原始 user-data-dir 才能保住登录态
#
#  ⚠ 会关闭当前所有浏览器窗口。
# ============================================================
set -euo pipefail

PORT="${1:-9222}"
START_URL="${2:-https://studio.tripo3d.com/workspace/generate}"

echo
echo "[1/3] 关闭现有浏览器 ..."
case "$(uname -s)" in
  Darwin)
    osascript -e 'quit app "Microsoft Edge"' 2>/dev/null || true
    sleep 3
    pkill -f "Microsoft Edge" 2>/dev/null || true
    PROFILE="$HOME/Library/Application Support/Microsoft Edge"
    BROWSER="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    if [ ! -x "$BROWSER" ]; then
      PROFILE="$HOME/Library/Application Support/Google/Chrome"
      BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    fi
    ;;
  Linux)
    pkill -f microsoft-edge 2>/dev/null || true
    pkill -f chrome 2>/dev/null || true
    sleep 3
    PROFILE="$HOME/.config/microsoft-edge"
    BROWSER="$(command -v microsoft-edge || command -v microsoft-edge-stable || command -v google-chrome || true)"
    if [ -z "$BROWSER" ]; then
      PROFILE="$HOME/.config/google-chrome"
      BROWSER="$(command -v google-chrome || true)"
    fi
    ;;
esac

if [ ! -x "$BROWSER" ]; then
  echo "[ERROR] 找不到浏览器可执行文件"
  exit 1
fi

echo "[2/3] 启动带调试端口的浏览器 (port=$PORT) ..."
"$BROWSER" \
  --remote-debugging-port="$PORT" \
  --user-data-dir="$PROFILE" \
  --profile-directory=Default \
  --no-first-run \
  --no-default-browser-check \
  --restore-last-session \
  "$START_URL" >/dev/null 2>&1 &

echo "[3/3] 等待调试端口就绪 ..."
for i in $(seq 1 15); do
  sleep 2
  if curl -s --max-time 2 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    echo
    echo "[OK] 调试端口已就绪: http://127.0.0.1:$PORT"
    echo
    echo "接下来："
    echo "  node grab.js list"
    echo "  node grab.js get <uuid>"
    exit 0
  fi
done

echo
echo "[FAIL] 调试端口没起来。检查端口占用：lsof -i :$PORT"
exit 1
