#!/bin/sh
# 从已审查的检出安装。日常升级只替换固定更新器，不更改服务或定时器状态。
set -eu
cd "$(dirname "$0")"
base=/opt/tianyi-werewolf
units=/etc/systemd/system
test "$(id -u)" = 0
test -L "$base/current"
test -d "$base/current/plugin"
test -f /etc/tianyi-werewolf/agent.env
systemctl is-active --quiet tianyi-werewolf.service
case "$#:${1-}" in
    0:)
        install -d -m 0755 "$base/updater" "$units/tianyi-werewolf.service.d"
        touch "$base/update.lock"
        chmod 0644 "$base/update.lock"
        ;;
    1:--upgrade)
        test -f "$base/updater/update.py"
        test "$(systemctl show -p ActiveState --value tianyi-werewolf-update.timer)" = inactive
        case "$(systemctl show -p ActiveState --value tianyi-werewolf-update.service)" in
            inactive|failed) ;;
            *) echo '本轮更新尚未结束' >&2; exit 1 ;;
        esac
        ;;
    *) echo '用法：install.sh [--upgrade]' >&2; exit 2 ;;
esac
test -f "$base/update.lock" && test ! -L "$base/update.lock" || exit 1
exec 9<"$base/update.lock"
flock -n 9
if test "$#" = 1; then
    # 升级只覆盖已审查的 Python 文件。服务单元或启动检查有变化时须另行部署。
    cmp ready.mjs "$base/updater/ready.mjs"
    cmp ready.conf "$units/tianyi-werewolf.service.d/90-tianyi-ready.conf"
    for unit in tianyi-werewolf-update.service tianyi-werewolf-update.timer; do
        cmp "$unit" "$units/$unit"
    done
    backup=$(mktemp -d "$base/updater-backup.XXXXXXXX")
    cp -a "$base/updater/." "$backup/"
    printf '原更新器已备份到 %s\n' "$backup"
fi
for file in bundle.py github_release.py activity.py ../linux/arena.py seat.py update.py; do
    install -m 0644 "$file" "$base/updater/"
    cmp "$file" "$base/updater/${file##*/}"
done
if test "$#" = 1; then
    exit 0
fi
install -m 0644 ready.mjs "$base/updater/"
install -m 0644 ready.conf "$units/tianyi-werewolf.service.d/90-tianyi-ready.conf"
install -m 0644 tianyi-werewolf-update.service tianyi-werewolf-update.timer "$units/"
systemctl daemon-reload
flock -u 9
systemctl enable --now tianyi-werewolf-update.timer
