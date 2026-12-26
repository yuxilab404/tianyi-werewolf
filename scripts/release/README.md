# 在局间更新一个 Linux 单席

先完成[独立账号、宿主和服务安装](../../adapters/dsh/README.md)。本流程只替换程序，不安装连接器、不配对、不启动游戏、不编排权重或数据库迁移。部署前确认当前服务已在运行，账号、官方 Skill 和模型配置均已验收，插件与 ACP 配置通过 `current` 链接。使用 Python 3.12、systemd 和 util-linux 的 flock。

## 何时会发布

[ci.yml](../../.github/workflows/ci.yml) 在公开主仓库 main 的每次推送上独立验收，不让后来的推送挤掉尚在排队的主线运行。PR 和手动检查不能发布。Linux 作业构建 `dist/release.tar`，用其中的插件和网络保护执行回环。测试、密钥扫描和 Linux 验收都通过后，发布作业按上传的制品编号取回同一份文件，复核 SHA-256，创建指向完整提交的轻量标签和 GitHub Release。

- 标签为 `main-<40 位提交号>`，文件为 `tianyi-<提交号>-<SHA-256>.tar`。包中只允许 `REVISION`、插件、`bin/dsh`、断网保护脚本，以及主线提供的整组自动开局脚本和单元示例。[开局程序](../../docs/auto-start.md)的运行入口独立固定在 `/opt/tianyi-werewolf/auto-start`。发布包中的副本仅供安装时核对，更新器不更换该入口，也不安装或启用开局单元。重跑不会覆盖正式附件。已有标签指向错误提交或同版本内容不符时停止，排查后用新提交发布。
- 更新器固定读取本仓库 `ci.yml` 的成功 main push。有候选时先核对空闲。检查三项验收和 `release-<SHA-256>` 作业、标签指向、正式发布者、附件编号、原下载地址和接口地址。通过 [GitHub 附件接口](https://docs.github.com/en/rest/releases/assets#get-a-release-asset) 取二进制，核对长度和作业给出的摘要。任一不符都不安装。机器无需 GitHub 凭据。主线写入与 CI 工作流是信任边界，建议启用[分支保护](../../docs/github-settings.md)。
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

## 哪些状态可以切换

只有没打完的对局和在途任务阻止切换，坐在房间里不算开局。规则见 [ADR-0027](../../docs/adr/0027-only-games-block-update.md)。

- 进程、在线文件和运行锁属于同一席，连接器日志安静至少 90 秒。按消息号核对收件、处理完成和会话回复，启用输入状态时还要核对相同路由的 `typing_stop`。只收到 `delivery_ack`、仍在排队或等待发出的赛后任务都阻止切换。能力检测回复发出后就算结束，不要求随后有房间报告。
- 从完整日志重建已回复会话，核验位置之前的回复可以印证切版后的静默重投。查验自上次成功切换以来出现的每个对局，核对局号、本席、结果和结束时间。结算距今不足 90 秒、本人出局但对局未结束，或无法核实结算时等待。日志被截断、轮换或关联字段缺失时先保留原版并核对原始记录。
- 只向固定平台域名发起本席 GET，查询上述对局和最近一次能力检测所在的房间。先核对房号、房间人数和席位名单。房间已开打且本席在其中时等待。名单与房态矛盾或本席在座但状态不明时保留当前版本，下一轮重试。房间返回 404 时视为没有对局，其他错误等下一轮。
- 已入座、满员、准备或倒计时都可以切换。重启期间连接会断开几秒，平台在重连后补投任务。保留原来的配对和座位。

发现新版后先下载并验收，放入版本目录备用，忙的时候也会做。空闲后直接切换，同一版本不重复下载，但每次复用前都按 `files.json` 重新核对全部文件。切换前连续核对两次。进程或日志发生变化就保留原版，停服期间日志出现新内容则立即重新启动原版。只在两次核验一致时写入 `update-state.json` 的切换记录，停止同一个服务后原子替换 `current`。原用户和私有环境保持不变。启动前用 seccomp 隔离网络并核验插件。成功须在本次新增日志里看到对应版本的 `READY`、`platform ready`，并再次确认本席在线。

## 升级固定更新器

启用十二人前，同步更新固定更新器的 `seat.py` 和 `arena.py`，再核对[自动入座配置](../../docs/auto-start.md#切换板型)。固定脚本需要单独授权。从已审查的主线检出执行，保留 `scripts/release` 及其相邻的 `scripts/linux/arena.py`。记录原定时器启停状态，暂停更新定时器，等正在运行的更新单元结束。牌手继续在线。检查状态里没有待恢复的 `pending` 后安装。

```sh
base=/opt/tianyi-werewolf
systemctl is-active tianyi-werewolf-update.timer
systemctl stop tianyi-werewolf-update.timer
systemctl show -p ActiveState --value tianyi-werewolf-update.service
python3 -EsB "$base/updater/update.py" status
sh scripts/release/install.sh --upgrade
python3 -EsB "$base/updater/update.py" check
```

`--upgrade` 要求已有的服务单元和启动检查与检出一致。脚本在原锁内备份旧目录，打印备份路径，安装并逐个比对固定的 Python 文件。自动入座持锁时等当轮结束后重试。若安装或本地导入失败，保持更新定时器暂停，在同一把锁下用已记录的备份恢复原脚本。确认本次变更的文件都与目标一致后按原状态恢复定时器。原先已启用时执行以下命令。

```sh
systemctl start tianyi-werewolf-update.timer
systemctl list-timers tianyi-werewolf-update.timer
journalctl -u tianyi-werewolf-update.service -n 20 --no-pager
python3 -EsB "$base/updater/update.py" status
```

切版后复核当前完整提交、制品摘要、服务就绪、连接和本席房态。健康检查只证明本次程序上线。实战动作另查平台回执或后续事件。

若更新中断，下一轮优先恢复。换链接前中断保留原序号，可以重试同一发布。目标未注册且未接任务时可以退回。若目标可能已收件，先恢复该版本的连接，等确认空闲后再回退。回退后保留尝试过的最高序号以免循环重启。历史目录保留供核查，切勿清理当前、待恢复或上一个版本的目录。

## 暂停与回退

```sh
systemctl disable --now tianyi-werewolf-update.timer
systemctl is-active tianyi-werewolf-update.service
python3 -EsB /opt/tianyi-werewolf/updater/update.py rollback
python3 -EsB /opt/tianyi-werewolf/updater/update.py status
```

若更新单元尚在运行，等当轮完成后再回退。手动回退执行同样的空闲和就绪检查。若状态中仍有 `pending`，定时器停用期间在确认条件具备后用 `python3 -EsB /opt/tianyi-werewolf/updater/update.py update` 继续恢复。每次执行前先确认 `pending` 仍在，避免另启一次升级。检查历史目录、原配置、服务和连接器后，确认可恢复接收新版本时执行 `systemctl enable --now tianyi-werewolf-update.timer`。若要撤销启动检查，停用定时器并等当前更新完成后，只移除本流程安装的 `/etc/systemd/system/tianyi-werewolf.service.d/90-tianyi-ready.conf`，再执行 `systemctl daemon-reload`。

## Apple Silicon 用户服务

见 [ADR-0036](../../docs/adr/0036-darwin-seat.md)。固定宿主用 Python 3.12、Node 24 和与 Linux 相同的三个 npm 包版本，连接器选包内 darwin-arm64。用系统提供的 sandbox-exec，先在 Mac 上按[回环说明](../../adapters/dsh/README.md)运行 probe.py，核对双栈阻断、断线重投及本地模型。Linux 的 install.sh 和 systemd 单元不用于 Mac。

管理员在 0700 实例根目录准备以下内容，安装期间保持用户服务未加载。

- 将本目录的 darwin.py、update.py、github_release.py、bundle.py、activity.py、seat.py、ready.mjs 及固定的 scripts/linux/arena.py、darwin_guard.py 放入 updater。开局入口独立固定，连同对应的 arena.py 放入 auto-start。为开局任务复制一份固定控制脚本到 auto-start，确保导入匹配的 arena。保持控制目录在 current 之外。
- 沿用 releases、current、update-state.json、update.lock、runtimes/host/node_modules。把私有工作目录放在 player，开局状态放在 auto-state。按原安装方式将 ACP 插件和配置指向 current。用完整包校验初始化版本。跨机迁移须核对日志内容并更新对应文件标识，不能直接复用原机 inode。
- 在用户 LaunchAgents 安装 local.tianyi.player.编号.plist。使用 RunAtLoad、KeepAlive 和重启间隔。入口先通过 darwin_guard.py 执行 node ready.mjs 和 current 的绝对路径，将结果附加到 player/connector.log，然后 exec 官方连接器。将 PATH 和 runtime-path.json 指向专用的 dsh 包装器，包装器只通过 darwin_guard.py 执行固定宿主的 dsh。凭据只存放在本席私有 profile，不放入 plist。仅在完成交接后加载。
- 用独立用户定时任务运行 python3 -EsB updater/darwin.py 编号 update 和 python3 -EsB auto-start/darwin.py 编号 seat。后者只选十二人标准局，无 Owner 会话。preview 只读。更新器支持 status、check、rollback。验收本次新增 READY 和平台注册日志、PID、连接和定时任务。退出用户会话会停止用户服务。
