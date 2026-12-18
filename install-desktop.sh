#!/bin/bash
# =====================================================
# 在树莓派桌面上放一个 "The Oracle" 图标 · put a "The Oracle" icon on the Pi desktop
# 只需运行一次 · run once:   ./install-desktop.sh
# =====================================================
cd "$(dirname "$0")"
chmod +x start-see.sh
mkdir -p ~/Desktop
cp the-oracle.desktop ~/Desktop/the-oracle.desktop
chmod +x ~/Desktop/the-oracle.desktop

# 双击图标时直接运行，不再询问 · run on double-tap instead of asking "Execute?"
conf=~/.config/libfm/libfm.conf
mkdir -p ~/.config/libfm
if [ -f "$conf" ] && grep -q "^quick_exec=" "$conf"; then
  sed -i "s/^quick_exec=.*/quick_exec=1/" "$conf"
elif [ -f "$conf" ] && grep -q "^\[config\]" "$conf"; then
  sed -i "s/^\[config\]/[config]\nquick_exec=1/" "$conf"
else
  printf "[config]\nquick_exec=1\n" >> "$conf"
fi
echo "好了 · Done. 桌面上有 The Oracle 图标了 · The Oracle icon is on the desktop."
