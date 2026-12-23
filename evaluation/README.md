# 离线验证

[referee.mjs](referee.mjs) 保管完整身份，每个虚构对手仅按本席视图行动。[table.mjs](table.mjs) 将其中一席的任务交给被测程序，检查开局确认、每次动作和两轮赛后发言，按实际动作推进。Linux [回环测试](../adapters/dsh/README.md)使用此入口。

在仓库根目录执行下列命令，可验证跨局隔离、重复投递和意外退出后的恢复。默认运行十秒。

```bash
node scripts/soak.mjs
node scripts/soak.mjs --seconds 86400 --interval-seconds 3 --progress-seconds 60
```

该工具每局在一次本地决定提交后结束子进程，再从同一数据库恢复并重投。完成一批后清理临时目录。结果包含时长、局数、重复次数、重启次数、错误数及进程峰值。它直接调用适配层，官方连接器和 DSH 另测。

[scoring.mjs](scoring.mjs) 的 `replayPoints(records, decideFn)` 按原先顺序重建单局各决策点，只给替换算法当时可见的信息和先前的原局决定。`scorePoints(points, { roles, votes })` 对照独立的揭晓身份与实际票型。票型用 `day、round、seat、target` 关联。主动弃票的目标填 `null`，超时与未揭晓的记录不补成弃票。按决策点和座位统计已核实数、预测覆盖率、命中率与身份估计的 Brier 分数。

## 核对发言理解

使用[训练输入格式](../training/README.md)，每次评测一种板型。用 `8` 或 `12` 指明开局人数。默认只评规则，按[模型配置](../adapters/dsh/README.md)设置模型文件与摘要后，另报同一批样例的模型结果。

```bash
node scripts/score-speech.mjs 8 "$PRIVATE/validation.json" --exclude "$PRIVATE/train.json"
```

用 `--exclude` 排除训练集中的原文。评测最终留出局时，可再传一次排除验证集。较早集合必须早于本次评测，局号不能重复。按开局时间保留首次出现的文字，统一 NFKC 和排版空白，席号分界不同的文字分别保留。例如上一行以 1 结束、下一行以 2 开头时，不能与 12 号去重。同一目标兼有两种相反的立场或查验标签时，仅排除这对标签。转述归属可单独复核，缺少来源标注的发言不计入 `owner`。

分类器只接收发言席号、正文和遗言标记。输出只含汇总。按每条发言的目标席或声明身份去重。`micro` 合并各类命中、误报和漏报。`either` 另算混合票意，`owner` 另算转述来源和目标的有序对。分母为零时相应指标为 `null`。`falseFirm.combined` 统计将转述或条件误判为本人定票的目标数，同段同一目标只算一次。模型分数不直接解释成置信概率。

## 对照两个版本

在私有环境中使用一份或多份本席数据库，文件以只读模式打开。不同角色配置分开运行，混合输入会返回 `MIXED_BOARDS`。先留存有明确时间和结算编号的完整牌局。例如将最后两成留作时间对照。

```bash
node scripts/compare.mjs --holdout 0.2 /path/to/decisions.sqlite
```

命令输出汇总数据。按同一局最早的已知决策时间分组，同局不同席位和分界时刻相同的各局一起划分。没有可靠编号或时间的记录在 `unassigned` 单列，不进入时间对照。`all` 包含所有组。

- `original` 是当时保存的判断，`current` 是新算法在同一输入上的结果。使用 [compareRecords](compare.mjs) 传入 `decideFn` 可只换一种方法。
- `changedActions` 计入文字变化，`changedSelections` 只比较动作类型和参数。更正前的被拒尝试不参与计分。
- `eligible`、`verified`、`scored` 分别统计可预测的座位、有真值的座位和实际给出有效预测的座位。命中率的分母是最后一项。没有样本时相应比例为 `null`。
- 同一局多个回执的相同标签只计一次。互斥的标签计入 `conflicts`，对应座位或票型不计分。原始材料与单局结果只在私有环境保存。

转述来源按目标核对。已标转述却缺来源的目标保持未知。来源与已标转述目标不一致时拒绝评分。仅独立核对来源的样本可省略 `annotated` 中的 `reported`，独立来源结果不参与其他标签的统计。遗言不评分票意或转述来源。引文和互斥候选的排除、低分定票的降级以及规则补充均沿用运行端逻辑，模型一栏反映合并后的结果。

## 八人普通首投

按[首投训练说明](../training/README.md)准备整局 JSON，核实投票契约后传入 `--abstain allow` 或 `--abstain forbid`。一个批次只用一种契约。

```bash
.venv/bin/python -B training/score_ballots.py \
  --earlier "$PRIVATE/first.json" "$PRIVATE/calibration.json" "$PRIVATE/validation.json" \
  --games "$PRIVATE/test.json" --encoder "$PRIVATE/early-cnn.json" \
  --forecast "$PRIVATE/forecast.json" --abstain allow
```

`--earlier` 按时间先后列出此前用于拟合和选型的整局文件。命令在加载模型前拒绝重复局和时间交叉，绑定编码器的文件摘要，只输出汇总。评测验证集时从此前的文件列表移除验证集。

- `votes` 每次普通首投每席只计一次。`known` 包含明确弃票，`selected` 是有实投真值且报出首选的次数，`hits` 为其中命中次数。条件分布的 Brier 分数只覆盖确定投给某席的票。
- `outcomes` 为每个存活平民分别替换本席投法。在其他选票都已知的 `complete` 个视角中，逐个比较全部 `options` 种投法的最高票名单，包含无人得票。比较时固定其他人的历史选票，预测时看不到这些选票。多项最高概率并列时不选名单。
- `tiesCorrect` 要求平票席位完全一致。若本席不同投法可能改变最高票名单，记为一个 `pivotal` 视角，全部合法选项都命中才算 `pivotalCorrect`。多分类 Brier 分数为各类概率与实际结果指示值之差的平方和取样本均值，越低越好。

双狼模型另用 `node scripts/compare.mjs` 比较原始决策点，配置见[回环说明](../adapters/dsh/README.md)。不要用本席之后的结果补齐当时没有证据的历史存活名单。

## 单独评测序列模型与十二人分项组合

`--sequence` 后跟本地文件和预先记录的 SHA-256。评分前核对人数、摘要和布局。单独传入时，`sequence` 与 `rules` 分别记录序列模型和规则。再指定十二人 v2 卷积权重，与 v2 序列权重配对时，`model` 记录卷积结果，`splitClaims` 只从卷积取平民自称，其余候选只从序列模型取。四路都按原发言和同一标注范围评分。

```bash
TIANYI_SEMANTIC_FILE="$PRIVATE/cnn12.json" TIANYI_SEMANTIC_SHA256="$CNN_SHA" \
  node scripts/score-speech.mjs 12 "$PRIVATE/test.json" \
  --exclude "$PRIVATE/train.json" --exclude "$PRIVATE/validation.json" \
  --sequence "$PRIVATE/sequence12.json" "$SEQUENCE_SHA"
```

先用验证集选型，只排除训练集。锁定两份导出、分工和评分版本后，再运行上面的留出评测。`--sequence` 只作用于离线评分，线上接入按[适配器配置](../adapters/dsh/README.md)加载。
