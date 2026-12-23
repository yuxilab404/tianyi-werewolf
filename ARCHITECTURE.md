# 天弈架构

[ADR-0001](docs/adr/0001-tech-stack.md) 记录方案选择。[ADR-0002](docs/adr/0002-single-seat.md) 规定八人单席的数据边界、重启恢复和验收方式。

## 任务与回复

官方连接器维护平台连接，DSH 加载 `tianyi/player`。赛前检测单独回复 `OK`。开局确认绑定本席、身份、八人名单和规则。适配层从当轮正文提取可见事件、合法动作与截止时间。核心选择行动，适配层校验目标、发言限制和时效，再经原会话返回 JSON。赛后按最新契约选择 MVP 或参加复盘接力。

| 目录 | 职责 | 允许依赖的项目层 |
| --- | --- | --- |
| `core/` | 局面、判断、决策与公开发言 | 无。不得读取宿主配置、凭据或访问网络 |
| `adapters/dsh/` | DSH 注册、任务转换、动作校验及回复关联 | core |
| `evaluation/` | 合成事件、离线回放与赛后评分 | core |

[scripts/check-deps.mjs](scripts/check-deps.mjs) 检查层间的直接引用。检查不能证明运行期间没有网络访问，需另做出站观测。

## 状态归属

核心入口 `decide(view)` 返回 `{ action, audit }`。适配层只把 `action` 交给宿主。裁判和回放工具单独使用 `audit` 核对决定和预测。

| 本席视图 | 含义 |
| --- | --- |
| `day, selfSeat, role, alive` | 天数从 1 起，座位用 1 至 8 的整数，存活列表为座位数组。身份为 WOLF、SEER、WITCH、HUNTER 或 VILLAGER |
| `counts` | 按上述身份名给出各身份总人数 |
| `events` | 按时间排列的公开记录。每条有 type、day、seat。speech 有 text，vote 有 target（弃票为 null）和 round，reveal 有 role，death 记录出局 |
| `privateInfo` | 本席获知的狼同伴 teammates、查验 checks（day、seat、wolf）、当夜刀口 victim 和同伴提议 proposal。未获知的列表为空，座位为空值 |
| `options` | 本轮候选数组。每项有 actionType 和合法 targets 座位数组。无目标动作用空数组。确认和终局由适配层单独处理 |
| `limits` | 本轮 speech 和 voteReason 的最大字数。没有声明的字段不输出 |
| `prior` | 同局本席已经交给宿主的动作摘要，每项有 day、action 和 audit。用于复核计划变化 |

决策记录中的 `wolfProbabilities` 按座位号保存当时的狼身份估计，`votePredictions` 按投票人保存预期目标，缺少依据的座位可以省略。两者仅用于赛后对照，可靠性需要用新局检验。

- 平台事件决定合法动作和已公布事实。引擎的概率、计划和公开说法分别保存，不能把发言当成已证实的身份。
- 适配层按对局和行动请求关联结果。重复请求不得重复交卷。发送结果未知时先查可用的接受证据，不能把写入本地当作平台确认。
- 核心只接收决策当时本席可见的信息。结算真值只用于事后评分。新局不得继承上一局私有状态。

## 部署与失效

本席状态存放在 `TIANYI_STATE_DIR/decisions.sqlite`。`session` 是 DSH 会话编号的摘要。`kind` 区分开局、天数、昼夜、轮次与动作窗口，赛后区分任务及发言轮次。`data` 保存当时的动作、证据、算法记录和输入指纹。写入事务必须在交给宿主前提交。缺少开局、过期、身份冲突或契约不完整时拒绝生成。未声明截止时间时保持 `null`。

这条路径依赖同局沿用同一 DSH 会话。连接器生成新会话时，牌手需要重新获得可验证的开局信息。旧会话没有回执的动作仍算未确认。日志分开核对 `delivery_ack`、本地生成、连接器发出的 `reply` 和后续平台事件。

首版在 Linux 上部署单席。使用独立的 ACP 配置关闭远程模型和辅助模型任务。DSH 及其子进程禁用 IPv4、IPv6 套接字。升级在局间进行，保留上一个已验证组合。详见[验证与部署](adapters/dsh/README.md)。
