# 本席决策

[engine.mjs](engine.mjs) 的 `decide(view)` 返回 `action` 和 `audit`。输入字段见[架构](../ARCHITECTURE.md)。

1. [语言解析](language.mjs)提取本人主张、转述、条件、否定和撤回。[证据整理](evidence.mjs)记录事件下标，区分承诺、倾向和实投。只认平台票型为实投。
2. [身份枚举](worlds.mjs)按角色配额、翻牌、狼同伴、本席查验和死亡时间线排除冲突。每个合法组合保留正权重。即使估计接近 0 或 1，也要检查是否还有反例。
3. [票向预测](forecast.mjs)逐人给出依据，只在复投且没有新表态时参考当日首轮实际选择。未知、弃票、已经投过分别处理。
4. [候选评分](candidates.mjs)列出合法操作。[投票推演](consequences.mjs)按目标得票数分组枚举未定票，统计每种出局、平票和直接终局的分支。估值按局面分排序。
5. [发言规划](plans.mjs)先选听众和目的，按需查证、复核先前承诺。[披露选择](disclosure.mjs)按[身份和发言窗口](../docs/adr/0017-role-disclosure.md)选择身份、查验及用药。狼人只在公开记录容得下时[认民](../docs/adr/0026-wolf-villager-claim.md)。[改票说明](commitments.mjs)只对外引用已核实的本席票型。[表达函数](speech.mjs)只接收获准的栏目、必选项和当轮长度上限。

八人局的毒药候选在女巫确知刀口时按狼刀、毒药依次判胜，`goodFinish` 与 `wolfFinish` 只计该目标额外触发的终局。被刀者不因此锁定阵营。详见[技能事实与回合边界](../docs/adr/0018-confirmed-turn-facts.md)。

## 独立替换方法

用 `createDecider({ algorithmVersion, strategyVersion, predict, weigh, value, rank, plan })` 创建同一输入格式的决策函数。版本标识必填，其他方法可单独传入。接口按各模块导出的默认函数调用。新实现应为确定性的本地函数，测试用相同视图比对。

[整桌票向](table-model.mjs)用 `tableModel` 和 `tableVersion` 成对传入，沿用内置预测、身份权重、评分和排序。发言识狼用 `scoreSpeeches` 配 `evidenceVersion`，也要求内置身份权重。两者可同用。调用方按开局配额选择板型及相符的模型。

| 方法 | 服务的决定 | 输出限制 |
| --- | --- | --- |
| `predict` | 其他玩家接下来可能投谁 | 合法目标及证据。已经投票的席位不再预测 |
| `weigh` | 一组合法身份与可见证据是否相符 | 同一轮统一返回有限正数，或统一返回含有限对数权重的 `{ logWeight }`。不能增删组合 |
| `value` | 当前行动及其后果如何计分 | 有限局面分，可附估值依据 |
| `rank` | 在合法候选中选哪一个 | 原候选的排列，首项为最终选择 |
| `plan` | 本轮公开哪些主张 | 获准的完整栏目及必选项，内部依据留在审计中 |

在 [回放工具](../evaluation/README.md) 里传入新函数，确认下一道题仍沿用原局先前的决定。

## 发言理解和板型

`interpret(events, size)` 是规则基线。配置本地模型后，`readTable` 用 `interpretEstimates` 处理公开发言。分类器只接收 `seat`、`text` 和 `lastWord`。输出带目标席号、原文定位和未校准分数。`estimate.owners` 保留转述来源候选，`estimate.conflict` 标记互斥结果。模型输出不能生成承诺或实投。规则读出的身份声明、退水、弃票和撤票补入估计，这些条目没有 `estimate`。`readTable` 另附 `confirmed`，只含可供公开发言引用的说法，口径见 [ADR-0012](../docs/adr/0012-merge-evidence.md)。详见 [ADR-0005](../docs/adr/0005-local-understanding.md)。

`boardSize(counts)` 按开局身份数量计算总席数。规则和分类器支持完整十至十二号的定位。[十二人标准局](../docs/twelve-seat.md)单独核验白狼王、守卫和警选。身份估计按狼队与神职分解，当前仅接受内置估值。局中仍有技能和死因未知时，十二人的终局项按单独移除候选席位计算。推演不把未结算的刀口当成必死。

警上发言保留身份和查验。竞选退水只表示退出竞选。选警票与放逐票分别核对。放逐的普通票权为 1，持徽人有投票权时为 1.5，平票候选不参加放逐复投。每次模拟只对一个当前投票窗口有效。

[组合模型](ensemble.mjs)把[序列判断](sequence.mjs)和[来源关系](relations.mjs)合在同一个分类器中。`estimate.source` 指明主判断来自哪一路，`relationScore` 记录同目标、同类别的另一份分数。引文和关系模型识别的否认会留下 `estimate.withheld`。这些候选只用于审计，不与后续有效票意争占位置。支持不足的唯一定票降为倾向，标 `estimate.demoted`。附条件的票意只作倾向，标 `estimate.conditional`，不能用来公开举证，见 [ADR-0014](../docs/adr/0014-conditional-lean.md)。融合方式详见 [ADR-0006](../docs/adr/0006-ensemble.md)。

## 八人和十二人普通首投

[整桌票向](../docs/adr/0037-table-vote.md)用 `createTableModel(data, size)` 校验权重，八人显式传 `8`，省略人数时按十二人校验。八人限无警徽的好人席。十二人两阵营均可用，警长须明确为空或在场。出现阶段冲突时沿用原计票方法。

[输入](table-input.mjs)要求本席在场，至少三人在场，普通首投能投每个在场者，可另有弃票。当天普通发言每席恰有一条记录，至少有一条来自他席的发言。显式未发言可以占位，缺记录时跳过模型。特征使用相对席位、提及次数和定长上下文。模型看到当日整轮公开发言，包括本席。审计 `tableVote.conditional` 只保留其他在场者不弃票时的投向。

[投票推演](table-vote.mjs)把已知表态和条件分布等权混合，按允许的动作平滑。[计票](table-outcomes.mjs)按其他人相互独立的假设，合并得票相同的分支，分别计算本席各投法增加的直接出局概率。平票没有直接放逐。候选的 `exileChange` 用于评分和复核。复盘重算时复用原窗口的分布，不能把这些数当成公开承诺、已投票或确知身份。 允许弃票时假定弃票率为 1%，对投给某席的分布混入 1% 均匀分布。相关跟票和真实弃票率可能偏离这些假设。

## 好人席用发言估计狼队

[识狼输入](speech-evidence.mjs)同样要求普通首投和发言顺位完整。只给评分函数传入其他席的公开文本，可包含此前各日投前的首轮发言、竞选发言和晨间遗言。排除未发言占位、复投、放逐投票后的内容和本席原话。逐段返回校准后的对数似然比，要求数量匹配、有限且绝对值不超过 32。每席取均值，在合法狼队的对数权重上只加一次。审计 `speechEvidence` 保留原事件下标和各席 `logRatio`。本次用了发言分时，省略单条声明的 `claimImpact` 归因。

十二人可随评分器传入 `claimVersion: 'twelve-villager-v1'`。只在有发言分时对本席以外仍有效的自称平民者[校准](twelve-likelihood.mjs)。逐席在身份组合的对数权重上给普狼和白狼王加 2，给神职加 0.5。审计 `calibratedClaims` 为空数组表示本次没有适用席位，字段缺失表示未做校准。排除或确定身份仍凭硬约束。

## 十二人夜刀协调

可选的 `coordinationVersion: 'shared-v1'` 要求十二人标准评分和排序。[夜刀](twelve-actions.mjs)同分时按在场狼队的共同顺序轮换。第二轮有队友提案时，平台明列的本席 `privateInfo.selfProposal` 命中目标可加一次协调分，队友支持数 `support` 只计同伴。[提案来源](../docs/adr/0039-wolf-coordination.md)限本轮私有窗口。

## 八人普通首投

[公开日视图](public-ballot.mjs)按窗口分别提供 `vote` 和 `world`。前者保留当天发言，后者屏蔽本席发言和本人的历史选票，并核对各日的存活名单。未知记录用固定原因码表示。首投前的死亡和猎人行动按猎人自己的死因定位。当前首投、后续放逐和日间开枪不能进入当轮决定。

[双狼决策](pair-decision.mjs)只在身份、角色配置、投票契约和证据满足要求时替换 `weigh`。模型按 28 个狼对给出 `audit.pair.logits`，每组合法身份按所属狼对取一次分数。世界枚举器以合法组合的最高分为基准换算相对权重。`audit.pair.applied` 和 `reason` 分别记录是否使用和未使用的原因。

旧版 [CNN 票向](ballot-forecast.mjs)与[计票推演](ballot-distribution.mjs)供离线评测使用。`createVoteEstimator(model, encoderBytes)` 校验 CNN 文件后返回预测函数。每行对应一个存活席，含本席，分布以未弃票为条件。调用 `createBallotProjector()(view, forecast)` 时自动排除本席。只在条件推演中显式传入第三个参数 `{ assumed: { 2: 3 } }`，表示假设 2 号投 3 号。推演不从时间线提取当轮实投。若单独比较候选评分，先从支持票里移除本席和已指定投法的席位。

[设计说明](../docs/adr/0007-first-ballot.md)与[评测记录](../docs/research/first-ballot.md)给出适用范围、误差和复测条件。
