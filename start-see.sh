#!/bin/bash
# =====================================================
# 启动"手和脸"测试页 · Start the hand-and-face page on the Raspberry Pi
#   ./start-see.sh         服务器 + 在树莓派屏幕上全屏打开
#   ./start-see.sh --web   只开服务器
# 退出 · quit:  pkill chromium
# =====================================================
cd "$(dirname "$0")"
pkill -f "oracle-see/serve.py" 2>/dev/null
pkill -f "python3 serve.py" 2>/dev/null
sleep 0.5
nohup python3 serve.py >/tmp/oracle-see.log 2>&1 &
sleep 1
echo "服务器已启动 · server at http://localhost:8010"
[ "$1" = "--web" ] && exit 0

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
export DISPLAY="${DISPLAY:-:0}"
pkill -f chromium 2>/dev/null
sleep 1
# --use-fake-ui-for-media-stream: 自动允许摄像头，不弹窗 · allow the camera without asking
nohup chromium --kiosk --noerrdialogs --disable-infobars --no-first-run --password-store=basic \
  --use-fake-ui-for-media-stream "http://localhost:8010/" >/tmp/chromium.log 2>&1 &
echo "浏览器已打开 · Chromium opened on the Pi's screen"
