#!/bin/sh
# 从已审查的本地检出安装。不会配对、改动运行参数或启动第二个连接器。
set -eu
cd "$(dirname "$0")"
base=/opt/tianyi-werewolf
units=/etc/systemd/system
test "$(id -u)" = 0
test -L "$base/current"
test -d "$base/current/plugin"
test -f /etc/tianyi-werewolf/agent.env
systemctl is-active --quiet tianyi-werewolf.service
install -d -m 0755 "$base/updater" "$units/tianyi-werewolf.service.d"
touch "$base/update.lock"
chmod 0644 "$base/update.lock"
exec 9<"$base/update.lock"
flock -n 9
install -m 0644 bundle.py github_release.py seat.py update.py ready.mjs "$base/updater/"
install -m 0644 ready.conf "$units/tianyi-werewolf.service.d/90-tianyi-ready.conf"
install -m 0644 tianyi-werewolf-update.service tianyi-werewolf-update.timer "$units/"
systemctl daemon-reload
flock -u 9
systemctl enable --now tianyi-werewolf-update.timer
