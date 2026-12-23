# 本席决策

[engine.mjs](engine.mjs) 的 `decide(view)` 返回 `action` 和 `audit`。输入字段见[架构](../ARCHITECTURE.md)。

1. [语言解析](language.mjs)提取本人主张、转述、条件、否定和撤回。[证据整理](evidence.mjs)记录事件下标，区分承诺、倾向和实投。只认平台票型为实投。
2. [身份枚举](worlds.mjs)按角色配额、翻牌、狼同伴、本席查验和死亡时间线排除冲突。每个合法组合保留正权重。即使估计接近 0 或 1，也要检查是否还有反例。
3. [票向预测](forecast.mjs)逐人给出依据，只在复投且没有新表态时参考当日首轮实际选择。未知、弃票、已经投过分别处理。
4. [候选评分](candidates.mjs)列出合法操作。[投票推演](consequences.mjs)按目标得票数分组枚举未定票，统计每种出局、平票和直接终局的分支。估值按局面分排序。
5. [发言规划](plans.mjs)先选听众和目的，按需查证、复核先前承诺。[披露选择](disclosure.mjs)决定公开哪些查验。[表达函数](speech.mjs)只接收获准的栏目、必选项和当轮长度上限。

## 独立替换方法

用 `createDecider({ algorithmVersion, strategyVersion, predict, weigh, value, rank, plan })` 创建同一输入格式的决策函数。版本标识必填，其他方法可单独传入。接口按各模块导出的默认函数调用。新实现应为确定性的本地函数，测试用相同视图比对。

| 方法 | 服务的决定 | 输出限制 |
| --- | --- | --- |
| `predict` | 其他玩家接下来可能投谁 | 合法目标及证据。已经投票的席位不再预测 |
| `weigh` | 一组合法身份与可见证据是否相符 | 正的有限数，不能增删组合 |
| `value` | 当前行动及其后果如何计分 | 有限局面分，可附估值依据 |
| `rank` | 在合法候选中选哪一个 | 原候选的排列，首项为最终选择 |
| `plan` | 本轮公开哪些主张 | 获准的完整栏目及必选项，内部依据留在审计中 |

在 [回放工具](../evaluation/README.md) 里传入新函数，确认下一道题仍沿用原局先前的决定。

## 发言理解和板型

`interpret(events, size)` 是规则基线。配置本地模型后，`readTable` 用 `interpretEstimates` 处理公开发言。分类器只接收 `seat`、`text` 和 `lastWord`。输出带目标席号、原文定位和未校准分数。`estimate.owners` 保留转述来源候选，`estimate.conflict` 标记互斥结果。模型输出不能生成承诺或实投。规则读出的身份声明、退水、弃票和撤票补入估计，这些条目没有 `estimate`。`readTable` 另附 `confirmed`，只含可供公开发言引用的说法，口径见 [ADR-0008](../docs/adr/0008-merge-evidence.md)。详见 [ADR-0005](../docs/adr/0005-local-understanding.md)。

`boardSize(counts)` 按开局身份数量计算总席数。规则和分类器支持完整十至十二号的定位。当前行动策略、残局和等权投票结算只用于八人标准局。换板型前分别确认角色构成、技能时序、平票规则、投票权、发言和赛后动作契约。

[组合模型](ensemble.mjs)把[序列判断](sequence.mjs)和[来源关系](relations.mjs)合在同一个分类器中。`estimate.source` 指明主判断来自哪一路，`relationScore` 记录同目标、同类别的另一份分数。引文、关系模型识别的条件或否认会留下 `estimate.withheld`。这些候选只用于审计，不与后续有效票意争占位置。支持不足的唯一定票降为倾向，标 `estimate.demoted`。详见 [ADR-0006](../docs/adr/0006-ensemble.md)。
