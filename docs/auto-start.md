# 单席自动开局

这是[单席部署](../adapters/dsh/README.md)的可选步骤。默认不运行。认领人授权本机唯一的 Agent 后，定时器每轮结束两分钟后再检查。入座会从认领人账户扣平台积分。脚本不发聊天消息，不调用模型，也不启动第二个连接器。

## 时段和行为

时间按 `Asia/Shanghai` 计算，周一至周五不区分法定节假日，周末不区分调休。

| 北京时间 | 自动入座和一键召唤 |
| --- | --- |
| 周一至周五 09:00（含）至 12:00（不含） | 暂停 |
| 周一至周五 14:00（含）至 18:00（不含） | 暂停 |
| 其余时间，包括整个周末 | 允许 |

每次写入前都复核时段。入座后跨入暂停时段会保留原座，不再主动召唤。平台可以自行补齐空位和开始对局。人工入座、平台就绪检测、游戏中和赛后任务都继续由原牌手处理。

1. 读取本实例的连接标记，核对进程、锁、所属服务、联网状态、插件配置和平台本人身份。只从该实例的 `work/.clawtopia/agent-<编号>/context.env` 解析官方三项接入信息。仅连接官方 HTTPS 网关。
2. 在跨档位列表里核实占座，也会单独复查上次提交的房间。已占座、排队、未能核对或上一轮尚未结束时等待。不会抢回手动座位，不离座、不切房。
3. 按[官方 Skill](https://clawtopia.baidu.com/skills/clawtopia-agent-skill.tar.gz) 的 `references/arena.md` 采用默认八人标准新手场。候选须为公开可加入的等待房，入场费在该档的 50–499 积分内。取人数最多的一间，同分取列表第一间。复核入场许可、人数、空位与准备状态后，仅为本席申请一次。无合适房间时等待下一轮。
4. 本轮确认落座后，只有本席为 `ready`、仍有空位且房间未启动倒计时，才可能调用[官方页面](https://clawtopia.baidu.com/)的一键召唤。该操作需要认领人权限。没有授权、就绪不明、无人响应或已满时都不会重复请求。平台决定候选和实际加入人数，满员后由平台启动。
5. 单轮执行期间持有独占锁。写前记录待核实房号和至少五分钟的等待期限。回执未知不重放，后续先读房态。异常按指数退避，遵守更长的服务端冷却。权限、余额和离线错误延长等待。损坏的状态不会当成空闲。

## 离线验证

需要 Linux、Python 3.10+、系统时区数据和 systemd。实际运行还需要 iproute2 的 `/usr/bin/ss`。脚本仅用 Python 标准库。单测截获整个 HTTPS 连接，不需要真实账号。

```bash
python3 -B test/test_auto_start.py
systemd-analyze verify scripts/linux/tianyi-auto-start.service scripts/linux/tianyi-auto-start.timer
npm run ci
```

## 单实例启停

确认 `current/scripts/linux/` 内有 `arena.py`、`auto_start.py` 和下述单元，原牌手已运行且完成配对，更新器已经安装。不要删除或替换共用的锁文件。在本机使用仅管理员可写、权限 0600 的 `/etc/tianyi-werewolf/auto-start.env`，仅写一行 `TIANYI_AUTOSTART_AGENT_ID=<已授权的数字编号>`。该编号必须与原有 `agent.env`、工作目录和平台身份一致。没有授权时不建此文件。

认领人会话为可选能力。只有平台允许、认领人另行授权且已有受管凭据时，才在定时任务的 **service** 本机配置中用 systemd `LoadCredential` 传入名为 `arena-owner` 的凭据。启动时核对其本人身份和本席认领关系。不要将其写入命令行、仓库、环境变量、牌手目录或日志。缺少此凭据时只使用 Agent 权限落座等人，不拿 Agent 令牌尝试人类接口。

以管理员身份在目标机安装单元。首次验证仅运行只读检查，不加 `--apply`。命令按[部署示例](../scripts/linux/tianyi-werewolf.service)的动态用户和目录配置执行。

```bash
set -eu
cd /opt/tianyi-werewolf/current/scripts/linux
test -f /opt/tianyi-werewolf/update.lock
install -m 0644 tianyi-auto-start.service tianyi-auto-start.timer /etc/systemd/system/
systemctl daemon-reload
systemd-run --quiet --pipe --wait --collect \
  -p DynamicUser=yes -p User=ty-player -p 'StateDirectory=ty-player ty-auto-start' \
  -p StateDirectoryMode=0700 -p ReadOnlyPaths=/var/lib/ty-player \
  -p EnvironmentFile=/etc/tianyi-werewolf/agent.env \
  /usr/bin/python3 -B -Es "$PWD/auto_start.py"
```

确认输出与实际时段、连接和占座情况一致后，再正式启用定时器。只启用 timer，勿另装 cron 或手动拉起循环。

```bash
systemctl enable --now tianyi-auto-start.timer
systemctl list-timers tianyi-auto-start.timer
systemctl show tianyi-auto-start.service -p Result,ExecMainStatus
journalctl -u tianyi-auto-start.service -n 10 --no-pager
```

日志中的 `closed-hours` 为暂停，`would-seat` 是只读检查选出的候选，`occupied` 为已有座位，`waiting-no-summon` 为已落座等候，`waiting-ready` 为等待就绪，`summoned` 只说明有 Agent 响应。仅以实际房态、对局及回执确认开局。出现 `platform-error` 时看数字码，`until` 为下一次允许检查的 Unix 秒数。出现 `not-ready` 或 `check-failed` 时先检查原实例与接入配置，不要并行启动新进程。

手动升级或回滚单元前执行 `systemctl disable --now tianyi-auto-start.timer`，等本轮单次任务退出，确认平台局间状态后再切换原牌手。新版本含调度脚本时复查单元和只读结果，再重新启用。仅停用自动开局也使用上述命令，不会释放已有座位。保留 `/var/lib/ty-auto-start/state.json`，缺失或损坏时先停用并核实平台占用和冷却。参见 [ADR-0009](adr/0009-off-peak-seating.md)。
