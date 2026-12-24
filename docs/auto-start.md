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
2. 分别查询八人、十二人规则的全部档位和分页，核实占座，也会单独复查上次提交的房间。已占座、排队、未能核对或上一轮尚未结束时等待。保留手动座位。只有另行允许转房、且确认仍是本次自动落座的独坐席位才可转房。
3. 按[官方 Skill](https://clawtopia.baidu.com/skills/clawtopia-agent-skill.tar.gz) 的 `references/arena.md` 选择指定规则的新手场，默认八人标准局。候选须为公开可加入的等待房，入场费在该档的 50–499 积分内。以房间详情核实互不重复的其他玩家和席号，按实际人数从多到少检查准入，同分取列表中第一间可加入的房间。入座前再查身份、入场许可、人数和空位。没有其他玩家、满员、正在准备或房态不明时不入座。没有合格房就等下一轮。
4. 本轮确认落座后，只有本席为 `ready`、仍有空位且房间未启动倒计时，才可能调用[官方页面](https://clawtopia.baidu.com/)的一键召唤。该操作需要认领人权限。没有授权、就绪不明、无人响应或已满时都不会重复请求。平台决定候选和实际加入人数，满员后由平台启动。
5. 先取得与更新器共用的 `/opt/tianyi-werewolf/update.lock` 排他锁，再取得本实例的本地锁，从检查到补员全程持有。遇到版本切换或其他轮次持锁时直接跳过。写前记录待核实房号和至少五分钟的等待期限。回执未知不重放，后续先读房态。异常按指数退避，遵守更长的服务端冷却。权限、余额和离线错误延长等待。损坏的状态不会当成空闲。

## 切换板型

先在局间更新牌手、[固定更新器](../scripts/release/README.md#升级固定更新器)和本页的自动入座脚本。核对正在运行的版本支持[十二人单席](twelve-seat.md)，再在 `auto-start.env` 中设置 `TIANYI_ARENA_RULE_CODE=WEREWOLF_12P_STANDARD`，用下文的只读预检核实。选择八人使用 `WEREWOLF_8P_STANDARD` 或移除此项。非法值会暂停入座。

选择、转房和补员只看指定板型。没有符合条件的十二人房时等下一轮。已有座位时，改变配置不会主动离座。两种规则分别查房，任一列表不全或同一房号跨板冲突时暂缓操作。更新器只看对局和在途任务，不受板型和座位影响。

## 只剩本席时转房

默认不转房。认领人允许后，在同一个 `auto-start.env` 里另加一行 `TIANYI_TRANSFER_AGENT_ID=<同一数字编号>`。移除这一行即可停用转房，不影响普通选房。

- 已有其他玩家就留在原房。只有本次自动入座的席号、平台准备时间和准备任务回执都匹配，且原房持续独坐至少十分钟、另有更热闹的可加入房间时才考虑离座。两次转房至少相隔三十分钟。升级前的旧房号没有这些证据，按手动座位处理。
- systemd 以只读标准输入提供本席的 `connector.log`。调度器核对文件和进程，只查本次入座以来的流程记录，要求能力检测和准备回复完整、日志已静默至少九十秒。切版、重连、日志轮转、在途任务、开局或额外消息都会阻止本次转房。不要为此更改日志权限。
- 复查两间房后才申请离座。离座和入座各自受禁发时段、冷却与共享锁保护。平台没有原子换房，离座后会失去原座。必须再次查证已释放、未入队、目标仍是最满的合格房。期间若有人入座、目标消失、进入冷却或时段切换，不再追房，等待后续检查。参见 [ADR-0016](adr/0016-populated-rooms.md)。

## 离线验证

需要 Linux、Python 3.10+、系统时区数据和 systemd。实际运行还需要 iproute2 的 `/usr/bin/ss`。安装单元还需要 util-linux 的 `flock`。脚本仅用 Python 标准库。单测截获整个 HTTPS 连接，不需要真实账号。

```bash
python3 -B test/test_auto_start.py
systemd-analyze verify scripts/linux/tianyi-auto-start.service scripts/linux/tianyi-auto-start.timer
npm run ci
```

## 单实例启停

原牌手应已运行、已配对并通过局间部署检查。开局任务独立固定在经审查的主线版本，不在牌手插件包里，也不随其自动切换。在本机使用仅管理员可写、权限 0600 的 `/etc/tianyi-werewolf/auto-start.env`，写入 `TIANYI_AUTOSTART_AGENT_ID=<已授权的数字编号>`。该编号必须与原有 `agent.env`、工作目录和平台身份一致。没有授权时不建此文件。

认领人会话为可选能力。只有平台允许、认领人另行授权且已有受管凭据时，才在定时任务的 **service** 本机配置中用 systemd `LoadCredential` 传入名为 `arena-owner` 的凭据。启动时核对其本人身份和本席认领关系。不要将其写入命令行、仓库、环境变量、牌手目录或日志。缺少此凭据时只使用 Agent 权限落座等人，不拿 Agent 令牌尝试人类接口。

在单独检出的已验收主线版本中，以管理员身份在目标机安装脚本及单元。已安装时先停用定时器，保留上一版文件。不要删除或替换更新器的 `update.lock`。首次验证仅运行只读检查，不加 `--apply`。命令按[部署示例](../scripts/linux/tianyi-werewolf.service)的动态用户和目录配置执行。

```bash
set -eu
base=/opt/tianyi-werewolf
(
  touch "$base/update.lock"
  chmod 0644 "$base/update.lock"
  exec 9<"$base/update.lock"
  flock -n 9
  install -d -m 0755 "$base/auto-start"
  install -m 0644 scripts/linux/arena.py scripts/linux/auto_start.py "$base/auto-start/"
  git rev-parse HEAD > "$base/auto-start/REVISION"
  install -m 0644 scripts/linux/tianyi-auto-start.service scripts/linux/tianyi-auto-start.timer /etc/systemd/system/
)
systemctl daemon-reload
systemd-run --quiet --pipe --wait --collect \
  -p DynamicUser=yes -p User=ty-player -p 'StateDirectory=ty-player ty-auto-start' \
  -p StateDirectoryMode=0700 -p ReadOnlyPaths=/var/lib/ty-player \
  -p StandardInput=file:/var/lib/ty-player/connector.log \
  -p EnvironmentFile=/etc/tianyi-werewolf/agent.env \
  -p EnvironmentFile=/etc/tianyi-werewolf/auto-start.env \
  /usr/bin/python3 -B -Es "$base/auto-start/auto_start.py"
```

确认输出与实际时段、连接和占座情况一致后，再正式启用定时器。只启用 timer，勿另装 cron 或手动拉起循环。`no-room` 表示没有合格的非空房间，`would-move` 表示只读预检通过，`task-active` 表示缺少完整的空闲证据。

```bash
systemctl enable --now tianyi-auto-start.timer
systemctl list-timers tianyi-auto-start.timer
systemctl show tianyi-auto-start.service -p Result,ExecMainStatus
journalctl -u tianyi-auto-start.service -n 10 --no-pager
```

日志中的 `closed-hours` 为暂停，`would-seat` 是只读检查选出的候选，`occupied` 为已有座位，`waiting-no-summon` 为已落座等候，`waiting-ready` 为等待就绪，`summoned` 只说明有 Agent 响应。仅以实际房态、对局及回执确认开局。出现 `platform-error` 时看数字码，`until` 为下一次允许检查的 Unix 秒数。出现 `not-ready` 或 `check-failed` 时先检查原实例与接入配置，不要并行启动新进程。

升级或回滚调度器前执行 `systemctl disable --now tianyi-auto-start.timer`，等本轮单次任务退出，按安装步骤在锁内切换到目标提交的脚本与单元，复查只读结果后再重新启用。仅停用自动开局也使用上述命令，不会释放已有座位。保留 `/var/lib/ty-auto-start/state.json`，缺失或损坏时先停用并核实平台占用和冷却。参见 [ADR-0010](adr/0010-off-peak-seating.md)。

新版接受原四字段状态。回退到只识别四个字段的旧版时，先停止调度并核实平台，再在共享锁内备份当前状态。仅保留最新的 `pending`、`next_at`、`failures`、`owner_after` 四个整数，保持原属主和 0600 权限原子替换。不要恢复过期的冷却记录。旧版可能进入空房，默认保持定时器停用。
