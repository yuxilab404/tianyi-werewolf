# 离线验证

用 `node evaluation/speech-planning-probe.mjs --examples --timing` 检查合成点名问题与短发言。分别报告问话对象和主题、同一计划下能否答到问题、排版耗时与丢失的信息。[题面、计分与对照结果](../docs/research/speech-planning.md)列出样本范围。

[referee.mjs](referee.mjs) 保管完整身份，每个虚构对手仅按本席视图行动。[table.mjs](table.mjs) 将其中一席的任务交给被测程序，检查开局确认、每次动作和两轮赛后发言，按实际动作推进。Linux [回环测试](../adapters/dsh/README.md)使用此入口。

在仓库根目录执行下列命令，可验证跨局隔离、重复投递和意外退出后的恢复。默认运行十秒。

```bash
node scripts/soak.mjs
node scripts/soak.mjs --seconds 86400 --interval-seconds 3 --progress-seconds 60
```

该工具每局在一次本地决定提交后结束子进程，再从同一数据库恢复并重投。完成一批后清理临时目录。结果包含时长、局数、重复次数、重启次数、错误数及进程峰值。它直接调用适配层，官方连接器和 DSH 另测。

[scoring.mjs](scoring.mjs) 的 `replayPoints(records, decideFn)` 按原先顺序重建单局各决策点，只给替换算法当时可见的信息和先前的原局决定。`scorePoints(points, { roles, votes })` 对照独立的揭晓身份与实际票型。票型用 `day、round、seat、target` 关联。主动弃票的目标填 `null`，超时与未揭晓的记录不补成弃票。按决策点和座位统计已核实数、预测覆盖率、命中率与身份估计的 Brier 分数。

## 从发言、投票到终局

从仓库根目录用 Node.js 24 运行。下列命令使用合成牌局和本地规则。见[整局对照](../docs/research/game-outcomes.md)。[首投回放](../docs/research/speech-evidence.md)固定他人实票，只评当轮。[单次干预](../docs/research/twelve-speech-probe.md)只换一个动作，此后全桌重做决策。从开局换策略时，首次投票前就可能看到不同证据。整局按发牌配对，估算区间时同牌的席位和桌型一起重抽。

```sh
node scripts/twelve-paired.mjs --start 1 --deals 2 --verify
node scripts/twelve-paired.mjs --start 1 --deals 2 --whole
node evaluation/twelve-arena-probe.mjs 2
node evaluation/twelve-guard-probe.mjs 2
node evaluation/twelve-king-probe.mjs 2 527201
node evaluation/twelve-vote-path-probe.mjs
node evaluation/late-vote-probe.mjs
node --test test/late-vote-value.test.mjs test/wolf-majority.test.mjs
```

- [单席对照](../docs/research/twelve-paired.md)默认撤掉票向预测。前两条各用两副牌，检查分叉位置、改票、放逐和终局。[裁判探针](twelve-arena-probe.mjs)另在可用的首日窗口切换投票与弃票。对手见[压力桌](twelve-council.mjs)和[近似与偏移桌](../docs/research/twelve-wild.md)。[守卫对照](../docs/research/twelve-guard.md)只换守卫一席的守护排序，完整合成留出批使用参数 `320`。
- [票簿分叉](twelve-vote-path-probe.mjs)检查当日放逐相同、后续发言和胜方不同的分支。[五席残局](late-vote-probe.mjs)在相同投前视图下交换两名好人的身份，按假设权重比较争平、当日出局和终局价值。[狼方票权](wolf-majority.mjs)只在队友使用相同约定且全部出票时检验协同。残局估值及整队约定分别见[估值测试](../test/late-vote-value.test.mjs)和[多数票测试](../test/wolf-majority.test.mjs)。
- 另测对手时，可用 `node evaluation/twelve-council-probe.mjs engine` 生成逐局 JSONL，保存后把文件名传给 `node evaluation/twelve-council-report.mjs --engine`。同一汇总器用 `--mechanisms` 读取[分项去除历史和公开信号](twelve-mechanisms-probe.mjs)的输出，用 `--stress` 读取[压力变化](twelve-pressure-probe.mjs)的输出。各批独立生成、单独汇总。

白狼王的[技能时点对照](../docs/research/king-outcomes.md)仅替换被测席。依次传入发牌数和起始种子。开启警选自爆窗口和警上首位抽签，分别统计提交、生效、吞徽、次夜用毒和终局。四种策略各自走完全局。

### 发言顺位和听众反应

```sh
node --test test/listener-prefix.test.mjs test/speech-action.test.mjs test/ballot-listener.test.mjs
node evaluation/twelve-speech-probe.mjs 1 47001
```

- [听众票向](listener-prefix.mjs)要求调用者提供本席开口前可信的当日普通首轮前缀。只对已发言且有正文的在场者，估计投给各席的条件概率。未发言者用空占位，按剩余席号正反序试算并报告最大差距。已经说过话的席位仍可投票，能否再答话取决于后续发言顺位。这项压力测试未校准个人改票概率。
- [发言行动原型](speech-action.md)按已审定内容试算平票、复投和反向改票，新增争票请求另作离线核对。将发牌数增至 24 复核[预设发言窗口](../docs/research/twelve-speech-probe.md)，比较加请求前后的文字、听众实投和终局。首测只检验脚本内置候选话术，原型试算的接受率属于假设。
- [逐票答复](../docs/research/ballot-listener.md)沿用[预登记](../docs/research/ballot-listener-plan.md)的训练和留出种子。追加压力桌时，先将 `node evaluation/ballot-listener-score.mjs --details` 的标准输出保存为一份 JSON，再用 `node evaluation/ballot-listener-pressure.mjs 文件路径` 读取。追加桌复用混合池的发牌，先核对两桌是否有相同提问机会。配对分支的选票不同才能记为改票，用同一听众策略的泛答组作基线。

### 发言归属与跨日证据

[合成主张](act-language/README.md)按语境族拆分，验证本轮本人自称守卫和查杀两种说法。按目录说明先生成再核对，冻结摘要仅验证语料。另在仓库根目录执行下列命令核查[跨夜报验](../docs/adr/0042-report-night.md)、[十二人神职名额](../docs/adr/0043-occupied-claims.md)和实投引用。合成回归只核对当时可见证据的使用范围。

```sh
node --test test/cross-night-reports.test.mjs test/night-claims.test.mjs test/occupied-claims.test.mjs
node --test test/claim-time.test.mjs test/claim-withdrawal.test.mjs test/ballot-shift.test.mjs test/vote-causality.test.mjs
```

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

## 十二人单席和分组计算

```bash
node --test test/twelve-*.test.mjs
node evaluation/twelve-worlds-probe.mjs
node evaluation/twelve-ballot-probe.mjs
```

[合成裁判](twelve-table.mjs)核验一席守卫从开局到两轮赛后。身份探针用小局直接枚举核对各席边际，计票测试逐票核对放逐、复投和警长票，再分别测满场耗时与进程内存。命令行裁判 `node scripts/table.mjs --twelve` 每次输出一个任务，读取一行本席回复。官方连接器回环见[接入说明](../adapters/dsh/README.md)。

## 跨轮报验和定票

在仓库根目录用 Node 24 执行 `node evaluation/public-evidence-probe.mjs`，加 `--errors` 逐题看预期和实际输出。使用[手写合成题](public-evidence-cases.mjs)和默认本地规则，无需模型或外部数据。重复输入会报错。该命令用于诊断，退出状态只检查脚本和数据完整性。

24 对 48 题共用部分前缀，是公开开发样例。每题只传 1 号当时可见的公共事件节选，未列出的发言和选票不补齐。

- 十二人报验核对 6 号仍有效的结果和可公开引用的结果。夜次、目标、方向、原始事件下标须全部相符。
- 八人补跳核对 3 号声明预言家前是否已被 6 号公开查杀。重述同一结果保留首次公开时点，撤回后重报从新发言起算。
- 十二人定票核对 6 号本轮放逐的明确目标。警选、附条件、已投和其他轮次不算当前承诺。含放逐实投的题另核首轮承诺和实投。

`exact` 按整题全对计，`both` 要求同对两题都对。`falseTriggers` 是阴性题误触发数，`misses` 是阳性题缺少至少一条答案的次数。`tp/fp/fn` 按条目计，方向或出处错误会同时多报一条、漏掉一条。首轮票线仅核有实投记录的子集。各项可能复用同一道题，不能累加为独立对局。

## 合成检查

在仓库根目录用 Node 24 运行。以下用例自带合成样例，评分进程测试使用临时替身。另可在 Linux 上做[原生推理回环](../adapters/dsh/README.md#先用合成模型回环)。

```bash
node --test test/table-model.test.mjs test/table-vote.test.mjs
node --test test/speech-evidence.test.mjs test/evidence-worker.test.mjs test/team-rows.test.mjs
node --test test/twelve-actions.test.mjs test/twelve-wolf-quotes.test.mjs
```

- 整桌票向检查两板权重隔离、未来实投不可见、票数和缺标签处理。
- 识狼检查本席发言隔离、原文下标、身份硬约束和报民校准。子进程测试覆盖超时、取消、并发去重和纠错中断。用[离线狼队样例](../training/team_rows.mjs)检查身份揭晓只改变标签，逐席边际与运行端一致。候选队伍只在离线显式设置 `collectTeams: true` 时汇总。
- 夜刀用狼席合成任务检查同分轮换、缺失本人提案和引文伪造。固定其他席的回应只能检验当轮配合，不能由此换算对局胜率。

## 八人和十二人整桌票向

[训练与评测命令](../training/README.md)用正式 Node 预测器。[`evaluateTableVotes`](table-vote.mjs)按日逐席计数，投给某席时才计算条件对数损失和多类别 Brier。报出单一首选的规则、高把握预测和补齐结果另列，禁止把缺标签算作弃票。用 `createTableModel(data, 8)` 或 `createTableModel(data, 12)` 加载同板权重，`games[].boardSize` 须一致。八人好人席限制适用于决策窗口，整桌预测评分仍覆盖两种阵营的选票。

`scoreTableAction(view, audit, { roles, actual, missed })` 在决策完成后使用赛后标签。核实本席实投和当轮全部在场者的身份。其他席的投票记录不全时，只返回 `wolf`、`target` 和 `hit`。明确系统未投的席位传入 `missed`，主动弃票在 `actual` 中记为 `null`。标签齐全时固定其他人的票，枚举本席合法投法，十二人按警长票权重算。比较所选目标阵营、直接出局阵营、是否能改变直接出局者，以及所有合法选项的平均出局分布 Brier。按整局配对计算区间，复投和改票后的胜负未知。见[十二人对照结果](../docs/research/table-vote.md)。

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

## 核验长测

把一次运行的标准输出单独保存为 UTF-8 JSONL，保留开头、所有进度和结束记录。下面示范十秒双板型短测。验收一天时将两行中的 `10` 都换成 `86400`。

```bash
mkdir -p .local
node scripts/soak.mjs --mixed --seconds 10 --interval-seconds 1 --progress-seconds 5 > .local/soak.jsonl
node scripts/verify-soak.mjs .local/soak.jsonl 10
```

默认只跑八人。`--mixed` 交替使用八人裁判和[十二人守卫裁判](twelve-table.mjs)，至少完成各一局。八人独立轮换角色、席位和种子。十二人固定 12 号守卫，核对四夜守护、警长竞选、四轮白天发言与放逐、两轮赛后。开局确认后的第一条回复生成后，重建子进程并重投这条任务。同批换板时先用新会话重投上一局任务，核对拒绝原因，清理前再核对每个会话的 SQLite 行数。要验证同库隔离，`--batch-games` 至少设为 2。

八人有可能首夜直接结算，本席只收到开局确认和两次赛后发言。此时第一次赛后发言承担重启、重投和下一局的隔离检查。日志中的 `endedBeforeTurn` 记录这些局的序号，从 1 开始，混合回放按两种板型的总局序计。核验器用同一座位、身份和种子重新运行裁判，确认本席没有局内行动窗口。

[核验器](verify-soak.mjs)检查计划与实际时长、分项计数、轮换、恢复、去重、跨局隔离、分批清理和最终状态。第二个参数为最少秒数，省略时只按日志里的计划时长检查。`longestGapSeconds` 是相邻记录的最大时间差。结束记录缺失、异常中断或拼接两段运行时，命令以非零状态退出。分段补跑另行统计重复种子，不能充作连续运行。

## 八人跟票与夜间结算对照

```bash
node --test test/night-outcomes.test.mjs test/soak.test.mjs
.venv/bin/python -B training/check_follow_votes.py -v
```

第二条使用[训练环境](../training/README.md)里的 NumPy 和本地 Node。两条命令都用合成输入。对照数据和适用范围见[八人首投与夜间技能复测](../docs/research/eight-seat-replay.md)。

- [首投模型](../training/follow_votes.py)的 `predict(alive, self_seat, probabilities, strength)` 只用于标准八人普通首投，存活席等权、全员可投且允许弃票。座位是整数，`probabilities` 的投票人和目标键用十进制字符串。每行给出投向某席时的条件分布，缺行均匀处理，本席的预测不参与推演。强度为零时对照核心独立计票器。
- `outcomes` 的行依次代表投给 `alive` 中的各席和弃票。列号是最高票名单的位掩码，按 `alive` 顺序从最低位开始，零表示无人得票。`critical` 是更换本席投法能改变名单的概率。`mode` 按投法分别取最可能名单，`joint_mode` 取同一票面下最可能的一整组名单。多项并列时返回 −1。
- [夜间枚举](night-outcomes.mjs)的 `nightOutcomes(world, alive, day, target, { antidote, poison })` 使用身份枚举器的单个八人组合，座位从 1 开始。两个布尔值分别表示解药和毒药是否可用，缺失时保留可能使用的分支。`direct` 表示刀口未救时的直接结果，`mask` 是可达结果 `WOLF`、`GOOD`、`ONGOING` 的按位并集。`canSave` 和 `canShoot` 表示至少一条分支可救或可开枪。
