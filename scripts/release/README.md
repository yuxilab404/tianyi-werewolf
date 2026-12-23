# 在局间更新一个 Linux 单席

先完成[独立账号、宿主和服务安装](../../adapters/dsh/README.md)。本流程只替换程序，不安装连接器、不配对、不启动游戏、不编排权重或数据库迁移。部署前确认当前服务已在运行，账号、官方 Skill 和模型配置均已验收，插件与 ACP 配置通过 `current` 链接。使用 Python 3.12、systemd 和 util-linux 的 flock。

## 何时会发布

[ci.yml](../../.github/workflows/ci.yml) 在公开主仓库 main 的每次推送上独立验收，不让后来的推送挤掉尚在排队的主线运行。PR 和手动检查不能发布。Linux 作业构建 `dist/release.tar`，用其中的插件和网络保护执行回环。测试、密钥扫描和 Linux 验收都通过后，发布作业按上传的制品编号取回同一份文件，复核 SHA-256，创建指向完整提交的轻量标签和 GitHub Release。

- 标签为 `main-<40 位提交号>`，文件为 `tianyi-<提交号>-<SHA-256>.tar`。包中只允许 `REVISION`、插件、`bin/dsh`、断网保护脚本，以及主线提供的整组自动开局脚本和单元示例。[开局程序](../../docs/auto-start.md)的运行入口独立固定在 `/opt/tianyi-werewolf/auto-start`。发布包中的副本仅供安装时核对，更新器不更换该入口，也不安装或启用开局单元。重跑不会覆盖正式附件。已有标签指向错误提交或同版本内容不符时停止，排查后用新提交发布。
- 更新器固定读取本仓库 `ci.yml` 的成功 main push。检查三项验收和 `release-<SHA-256>` 作业、标签指向、正式发布者、附件元数据及下载字节。任一不符都不安装。机器无需 GitHub 凭据。主线写入与 CI 工作流是信任边界，建议启用[分支保护](../../docs/github-settings.md)。
- 当前宿主和更新器都不在自动替换范围。变更宿主、更新器信任策略、模型组合或不兼容的持久化结构时，先暂停定时器，另行评估和授权。

本机可以在干净检出上复现打包和回归。回环前按[安装说明](../../adapters/dsh/README.md)准备隔离的 `prefix`。不要在含私人文件的目录构建发布包。

```sh
npm run ci
python3 -m unittest discover -s scripts/release
python3 scripts/release/bundle.py
sha256sum dist/release.tar
tar -tf dist/release.tar
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --bundle dist/release.tar
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --bundle dist/release.tar --game
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --bundle dist/release.tar --game --reconnect --prep-wait 14
```

最后一项验证准备完成、等待、开局、断线、重投与继续结算。等待发生在独立裁判启动前，重连和行动期限保持原值。另用不带 `--prep-wait` 的原场景检查快速开局。连接器 0.1.8 在快机上可能直到建连约 25 秒才报告断线，重连期间下一题会过期。等待场景通过不能说明这种情况已经解决。

## 初次安装与复核

在获授权的机器上从已审查的对应提交安装固定脚本。以管理员身份执行以下命令。定时器启用时若开机已经超过两分钟，首轮可能立即执行。脚本只新增更新单元、启动前检查和独立的更新器目录，不重写原服务单元或环境文件。

```sh
sh scripts/release/install.sh
base=/opt/tianyi-werewolf
python3 -EsB "$base/updater/update.py" check
systemctl start tianyi-werewolf-update.service
systemctl list-timers tianyi-werewolf-update.timer
python3 -EsB "$base/updater/update.py" status
readlink -f "$base/current"
cat "$base/current/release.json"
systemctl show tianyi-werewolf.service -p ActiveState,SubState,MainPID,NRestarts
journalctl -u tianyi-werewolf-update.service -n 20 --no-pager
```

`check` 检查更新候选，不切换。`status` 核对进程、连接状态和本席 PID 锁。第一次接管的历史目录可能没有 `release.json`。定时器每五分钟检查一次，附加最多二十秒抖动。新版本目录经校验后直接使用既有宿主依赖。更新器不会拉取可变分支、执行安装钩子或在服务账户外运行包中代码。

更新器和自动开局任务在同一台机器共用 `/opt/tianyi-werewolf/update.lock`。对其以只读方式打开，取得非阻塞排他 flock 后再检查状态，直到入座、准备或召唤操作完成再释放。拿不到锁就跳过本轮。不要替换或删除锁文件。其他入座途径同样要避开切换。

- 仅当服务在线且连接器日志安静至少 90 秒，最近一次对局在本席平台记录中已结束，本席身份和只读入房检查确认无占座，并且查验期间无新活动时更新。准备中、未结算、在房、接口失败或无法判断都等待下一次检查。使用连接器已有的本席上下文，仅向固定平台域名发起只读查询。使用公开候选的只读 `entry-guard` 核对本席 `activeRoomId`，不提交入房请求。无候选或占用字段缺失时延后切换。
- 切换前将旧版与目标写入 `update-state.json`，停止同一个服务后原子替换 `current`。服务用原用户、原私有环境和 seccomp 运行合成准备检查，随后启动连接器。仅在本次启动新增对应版本的 `READY` 和 `platform ready`，且在线文件、运行锁与主进程 PID 一致后确认成功。这里没有真实入座或行动回执。
- 启动异常或注册超时自动恢复上一目录并再核对就绪。更新中断时下次运行依据本地记录恢复。保留已处理的最高运行序号，失败版本和更早的发布不会反复触发切换。历史目录保留供核查，管理员定期核对磁盘，切勿清理运行中、待恢复或上一版目录。

## 暂停与回退

```sh
systemctl disable --now tianyi-werewolf-update.timer
systemctl is-active tianyi-werewolf-update.service
python3 -EsB /opt/tianyi-werewolf/updater/update.py rollback
python3 -EsB /opt/tianyi-werewolf/updater/update.py status
```

若更新单元尚在运行，等当轮完成后再回退。手动回退同样检查空闲和就绪，遇到占用不强停。检查历史目录、原配置、服务和连接器后，确认可恢复接收新版本时执行 `systemctl enable --now tianyi-werewolf-update.timer`。若要撤销启动检查，停用定时器并等当前更新完成后，只移除本流程安装的 `/etc/systemd/system/tianyi-werewolf.service.d/90-tianyi-ready.conf`，再执行 `systemctl daemon-reload`。
