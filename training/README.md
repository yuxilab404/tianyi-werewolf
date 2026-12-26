# 离线训练与评测

`npm run ci` 使用 Node 和 Python 3 标准库。训练工具与插件分离。按各自脚本支持的设备选择 CPU、CUDA 或 Apple Silicon 的 MPS。插件的决策过程不加载 Python。先阅读 [ADR-0005](../docs/adr/0005-local-understanding.md)。

## 用合成样例复现

准备 Node 24、Python 3.11 和独立虚拟环境。首次安装从 [PyTorch CPU 仓库](https://download.pytorch.org/whl/cpu) 和 [PyPI](https://pypi.org/project/numpy/) 获取二进制包。以下命令在仓库根目录运行。Windows 可将解释器换为 `.venv/Scripts/python.exe`。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install --index-url https://download.pytorch.org/whl/cpu 'torch==2.16.0+cpu'
.venv/bin/python -m pip install 'numpy==2.4.6'
.venv/bin/python -B training/check_semantic.py
```

训练用 PyTorch 计算梯度，用 NumPy 导出小端浮点权重。CPU 包只在准备环境时下载，训练和验证本身离线运行。实测包元数据列出 PyTorch 及所含组件的 Apache-2.0、LLVM 例外、BSD、BSL-1.0、ISC、MIT、Zlib，以及 NumPy 及所含组件的 BSD、0BSD、MIT、Zlib、CC0-1.0。发行时按对应包中的许可文件处理。

合成检查按八人和十二人各训练一次，核对组间时间、重复文本、缺少标注、最低正例数和各席分数。训练和运行共用 [席号分词](../core/seat-text.mjs)。测试权重保存在临时目录，退出时清理。

[本人主张语料](../evaluation/act-language/README.md)另用 Python 标准库生成守卫自称和查杀两类正反样例。按语境族分组，审阅样例来自训练和验证集。若要用于逐段发言标注，须另核实席号、声明覆盖和各目标标注，再用未见整局验收。

## 准备训练和验证输入

每个 UTF-8 JSON 文件是一个整局数组。同一局所有视角先合并。`group` 是本地匿名键。`at` 是带时区的开局时间。下面是一个虚构的八人样本。

```json
[
  {
    "group": "example-a",
    "at": "2025-05-01T12:00:00Z",
    "boardSize": 8,
    "items": [
      {
        "seat": 2,
        "text": "六号说要投四号。如果三号还不解释，我才考虑投三号。",
        "lastWord": false,
        "annotated": ["claim", "vote", "lean", "reported", "conditional"],
        "labels": {"reported": [4], "conditional": [3]},
        "owners": [[6, 4]]
      }
    ]
  }
]
```

- `annotated` 指本段核对过的字段。在此范围内，`labels` 没有对应项表示确认缺失。未核对的字段不参与损失。`claim` 只标发言人当前自称的角色。`includesWolf` 表示标注也核对了自称狼人。十二席的 `includesGuard` 表示核对了守卫自称。两项独立标记，缺标的身份不参与损失和评分。
- `good`、`wolf`、`save`、`poison` 是本人声称的查验和用药目标。`suspect` 和 `trust` 是本人的立场。`vote` 是明确的当前定票，`lean` 是倾向，两者至多一个当前目标。`conditional`、`reported`、`denied`、`withdraw` 分开表示条件、转述、否认和撤回。目标用席号数组。`owners` 可记录转述的来源和目标，字符卷积模型只训练转述目标。
- 旧材料没有 `annotated` 时按身份、技能和立场标注处理，混合票意不更新定票和倾向，只供序列模型的辅助任务学习“本人想投谁”。含有 `annotated` 且 `vote` 仍混合倾向与承诺的材料须标 `"voteScope":"mixed"`，处理方式相同。遗言的票意、缺少原文定位的目标与对本人立场不参与训练。同一发言中对同一目标同时标为怀疑与信任，或同时报验好人与狼人时，训练和评测都屏蔽这两个冲突项，其他目标照常保留。
- 同局跨组、时间重叠或声明人数不符会终止训练。按时间保留归一化后最早出现的文本。训练和评分共用 `speechKey`，多位席号可以跨同一行的空格，换行时分别识别。独立测试集在训练外保管，按相同口径排除重复。合成反例和真实对局分开计分。

## 训练和检查权重

把文件和输出放在仓库外的私有目录。用本次训练的一种人数，分板型训练和评测。文件名由操作者指定，已有文件不会被覆盖。

```bash
.venv/bin/python -B training/train_semantic.py --board-size 8 \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" \
  --dim 48 --epochs 24 --min-positives 5 --output "$PRIVATE/weights.json"
```

脚本报告数据量、重复数、逐类正例数、停用项、选中的轮次、阈值指标和文件 SHA-256。验证集按类别用 F0.7 选阈值，偏重精确率。`--min-positives` 控制每类在两个集合中各自需要的正例段数。无有效命中的类别也保持关闭。

用更晚的留出局检验每类误读、漏读和原文归属。再按同一决策点比较选票、技能与对外说法。按[回环说明](../adapters/dsh/README.md)验证本地权重和模型版本。确认切换前保留上一组配置、代码和权重。

## 组合模型

[ADR-0006](../docs/adr/0006-ensemble.md) 将序列分类和转述关系分开训练。两者沿用上面的输入格式、整局划分和发言去重。先在本地用合成样例核对八人、十二人，再用同一板型的私有数据训练。

```bash
.venv/bin/python -m pip install 'lightgbm==4.7.0' 'scikit-learn==1.9.1' \
  'scipy==1.17.1' 'threadpoolctl==3.8.0' 'joblib==1.6.0'
.venv/bin/python -B training/check_sequence.py
.venv/bin/python -B training/check_relations.py
.venv/bin/python -B training/train_sequence.py --board-size 8 \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" \
  --epochs 12 --seed 426 --min-positives 5 --output "$PRIVATE/sequence.json"
.venv/bin/python -B training/train_relations.py --board-size 8 \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" \
  --rounds 125 --min-count 16 --min-positives 10 --output "$PRIVATE/relations.json"
node training/pack-ensemble.mjs "$PRIVATE/sequence.json" "$PRIVATE/relations.json" \
  "$PRIVATE/weights.json" .95 .8 .6
```

序列训练默认用 CPU，相同种子可逐位复现。装有 CUDA 版 PyTorch 时可加 `--device cuda` 加速，结果不保证逐位相同，导出格式不变。`--hidden`、`--project`、`--layers` 可改变网络尺寸，非默认尺寸导出 [v3 格式](../docs/adr/0013-sequence-sizes.md)。`mixedVotePositives` 报告训练和验证集中有混合票意的段数。辅助任务不输出候选。

新增包来自 PyPI。关系模型用 [LightGBM](https://pypi.org/project/lightgbm/)（MIT）拟合树，用 [scikit-learn](https://pypi.org/project/scikit-learn/)（BSD-3-Clause）训练逻辑回归。[SciPy](https://pypi.org/project/scipy/)（BSD-3-Clause 及随包组件的许可）存放稀疏矩阵。[threadpoolctl](https://pypi.org/project/threadpoolctl/) 和 [joblib](https://pypi.org/project/joblib/)（均为 BSD-3-Clause）用于限制并发和支持训练环境。额外的安装、特征提取和训练仅在离线环境进行。运行端使用 Node 读取数值文件。

`owners` 中的每一对都要求原发言者与本段说话人不同，目标已列在 `labels.reported` 中。缺少 `owners` 表示整个来源字段未标。标注了转述目标但该目标没有来源时，跳过该目标的来源监督。训练脚本用 Node 导出运行端的特征，在验证集上分别选择各类的阈值。单项阈值成绩和融合后表现分别核对。

打包命令中的三个分数分别控制直接采纳序列定票的最低分、较低定票需要的关系模型支持分（不足时降为倾向）、单独补充转述所需的关系分。示例值来自八人验证局。引文、条件、否认和冲突仍受[证据检查](../core/understanding.mjs)约束。打包会同时检查两份权重和训练人数，拒绝覆盖已有文件。固定整份文件摘要，再对独立测试局跑[发言评测](../evaluation/README.md)。

默认导出 `seat-ensemble-v1`。要按[票向归属](../docs/adr/0011-vote-attribution.md)核对同一目标的本人表态和转述，在三个分数后加 `--separate-reports`，另存为 `seat-ensemble-v2`。

```bash
node training/pack-ensemble.mjs "$PRIVATE/sequence.json" "$PRIVATE/relations.json" \
  "$PRIVATE/separate.json" .95 .8 .6 --separate-reports
```

改用 `--separate-mentions` 时导出 `seat-ensemble-v3`，按两次提及的位置区分转述和本人票意，取舍见 [ADR-0012](../docs/adr/0012-merge-evidence.md)。

各版文件可共用序列和关系权重。比较时使用相同的发言、阈值和标注。若同时评测双狼权重，把下文 `--semantic` 指向所选的语义文件，分别训练并保存各自的输出。切换版本后重新生成对应的发言特征。

## 用大模型教小模型

[蒸馏对照](../docs/research/speech-distillation.md)中，成绩最好的序列权重由 12 层中文编码器教出。编码器只在离线训练时使用，运行端仍加载 Node 可读的数值文件。先用随机初始化的小编码器跑通流程，这一步不下载模型：

```bash
.venv/bin/python -m pip install 'transformers==5.26.0'
.venv/bin/python -B training/check_distill.py
```

真实训练需要一张空闲显存约 9 GB 的 NVIDIA 显卡、CUDA 版 PyTorch 和已下载到本地的编码器目录。研究使用 [chinese-roberta-wwm-ext](https://huggingface.co/hfl/chinese-roberta-wwm-ext)（Apache-2.0），权重约 400 MB。[Transformers](https://pypi.org/project/transformers/)（Apache-2.0）来自 PyPI。

```bash
.venv/bin/python -B training/distill_sequence.py teach --board-size 8 --encoder "$ENCODER" \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" --output "$PRIVATE/soft.pt"
.venv/bin/python -B training/distill_sequence.py learn --board-size 8 --teacher "$PRIVATE/soft.pt" \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" \
  --hidden 128 --project 128 --layers 2 --seed 426 --output "$PRIVATE/sequence.json"
```

- `teach` 按整局分五折，每段训练发言由没见过该局的老师打分。再用训练局的句子重组新文本，由两个全量老师打分。验证局不参与重组。正例不足的类别记入 `notLearned`，不传给学生。
- `learn` 同时学习人工标注和软标签，在验证集上选轮次与阈值。每个种子单独运行，先比较配方均值，再选种子。显卡训练不保证逐位复现，加 `--device cpu` 可复现但很慢。
- `soft.pt` 含重组后的发言原文，与语料一样只能留在私有目录。它记录训练和验证文件的摘要，换数据后须重新生成。
- 输出的 `sequence.json` 与上一节的关系权重一起打包。

## 八人普通首投

[首投训练](../docs/adr/0007-first-ballot.md)复用以上环境中的 NumPy、SciPy、LightGBM、threadpoolctl 和 Node。运行以下检查只需这四个 Python 包及其依赖，不用真实牌局。

```bash
.venv/bin/python -B -m unittest discover -s training -p 'test_*.py'
.venv/bin/python -B training/check_forecast.py
```

每份输入是整局数组。用同一匿名键合并同局多席的记录。先按时间划分，保留当时已知的顺序和存活名单。下面只展示一天。

```json
[{
  "group": "demo",
  "at": "2025-03-01T11:00:00Z",
  "boardSize": 8,
  "days": [{
    "day": 1,
    "alive": [1, 2, 3, 4, 5, 6, 7, 8],
    "speeches": [{"seat": 3, "text": "我投4号。"}, {"seat": 7, "text": "先听5号。"}],
    "actual": {"3": 4, "7": null}
  }],
  "truth": {"wolves": [2, 4], "villagers": [1, 3, 7]}
}]
```

- `days` 从第一天起连续记录。只保留普通首投，`speeches` 每席每天一段，按当时发言顺序排列。没有发言的席位省略。输入不能包含私聊、遗言或复投发言。
- `actual` 只填已核实的首投。明确弃票写 `null`，未知票省略。当前投票只用于事后评分和票向训练。它到下一天才可用作身份推断的历史证据。
- `truth` 只用来选取当时存活的平民视角和监督双狼组合。仅训练或评测整桌票向可以省略整项，评分时相应对局不统计本席推演。身份不明时不要补猜测标签。
- 同一批训练数据先生成一份整局文件，再按时间切分为票向拟合和校准两段。下例 `fit.json` 是 `first.json` 和 `calibration.json` 的并集。两个命令用到的语义模型仅可见各自训练范围内的数据，校准、验证和测试按整局分开。

```bash
.venv/bin/python -B training/train_pairs.py --train "$PRIVATE/fit.json" \
  --semantic "$PRIVATE/weights.json" --ridge 2 --output "$PRIVATE/pairs.json"
.venv/bin/python -B training/train_forecast.py --train "$PRIVATE/first.json" \
  --calibration "$PRIVATE/calibration.json" --encoder "$PRIVATE/early-cnn.json" \
  --output "$PRIVATE/forecast.json"
sha256sum "$PRIVATE/pairs.json" "$PRIVATE/weights.json" "$PRIVATE/forecast.json" "$PRIVATE/early-cnn.json"
```

`train_pairs.py` 按狼对拟合带二次正则项的对数权重，训练先验计入本人为存活平民和双方仍能继续游戏的条件。`train_forecast.py` 按每名投票人的合法候选训练树模型，在校准集选树数、温度和明确首选的阈值。缺少发言、最高分并列或分数不足时只保留条件分布。模型文件留在仓库外的私有目录。按[评测说明](../evaluation/README.md)核对留出局，再跑[双狼权重回环](../adapters/dsh/README.md)。

## 十二人整桌票向

使用本页的 Node、NumPy 和 PyTorch 环境。仅离线训练需要 Python。脚本支持 CPU、MPS 与 CUDA，设备通过 `--device` 显式指定。以下示例用不同种子和时间段造三份数据，检查训练、导出、Node 预测和计票。

```bash
work=$(mktemp -d)
py=.venv/bin/python
"$py" -B training/synthetic_table.py --count 64 --seed 5292 --offset 500 --output "$work/validation.json"
"$py" -B training/synthetic_table.py --count 64 --seed 5293 --offset 600 --output "$work/test.json"
"$py" -B training/train_table_vote.py --synthetic 256 --synthetic-seed 5291 \
  --validation "$work/validation.json" --epochs 3 --seeds 641 642 --output "$work/model.json"
"$py" -B training/score_table_vote.py --earlier "$work/validation.json" \
  --games "$work/test.json" --model "$work/model.json"
"$py" -B training/check_table_vote.py --device cpu
"$py" -B training/check_table_outcomes.py --device cpu
```

私有整局使用 JSON 数组。每局只含跨文件稳定的匿名整局键 `group`、含时区的开始时间 `at`、整数 `boardSize` 和按日递增的 `days`。可跳过没有普通首投的日子。每个投前窗口只含以下字段。

- `day` 和 `alive` 记录当日和首投时仍在场的席号。
- `speeches` 按普通发言顺序每人恰好一次，元素只含 `seat` 和 `text`。确认未发言用 `null`。不明顺位、警选、复投、遗言与私聊不能混入。
- `actual` 按投票人席号给出实投目标，确认主动弃票用 `null`。`missed` 列出系统确认的未投席，与 `actual` 互斥。两边都缺的票视为未知。三种情况均不监督条件分布。

按开始时间分割整局。将示例的合成参数换为 `--pretrain "$PRIVATE/eight.json" --train "$PRIVATE/twelve.json"`，用更晚的十二人局验证。每轮依次学习八人和十二人发言。有同批历史输入时，复核[票向实验](../docs/research/table-vote.md)用 14 轮和 `--seeds 641 642 643 644 645`，另保存训练输出摘要。评分时用同一 `--pretrain`，按顺序在 `--earlier` 列出十二人训练、验证文件。训练内部生成的合成数据要用独立种子，评分器只核验显式传入的文件。完整计票核对可在 CUDA 设备运行 `training/check_table_outcomes.py --device cuda --full`。

## 八人最高票名单与数字消歧

沿用上节的整桌输入。八人合成和训练命令均传 `--board-size 8`。用[最高票名单对照](../docs/research/leader-sets.md#离线复现)生成三份虚构整局和一份配套票向权重，分别比较逐席计票、共同目标与直接预测。每个窗口按完整名单评分，含平票和全体弃票。未知票使整窗退出名单评分。特征只读投前公开信息，跨日关系中的历史实票限于此前已公开的普通首投。

```sh
node --test training/test_numeral_shadow.mjs
.venv/bin/python -B training/test_leader_sets.py
.venv/bin/python -B training/check_ballot_availability.py
.venv/bin/python -B training/test_pairwise_leaders.py
.venv/bin/python -B training/test_compare_numerals.py
```

依次核对重编号、名单与标签隔离、未投与弃票、两席联动和[数字消歧](../docs/research/numeral-shadow.md)同窗重训。消歧只改离线发言副本。历史名单报告另用了私有样本、校正器与改投重加权，本节命令仅核对合成输入和评分部件。保留未见整局评估关键投法。

## 发言识狼的合成训练和导出

[合法狼队上的训练](../docs/adr/0040-team-training.md)只在离线阶段收集本席可行组合。[报民校准](../docs/adr/0041-villager-calibration.md)另随十二人清单配置。

在上面的 Python 3.11 环境中使用 NumPy、PyTorch 和 Transformers。运行 [ONNX 导出检查](check_speech_export.py)还需从 PyPI 准备 [ONNX](https://pypi.org/project/onnx/)（Apache-2.0）和 [ONNX Runtime](https://pypi.org/project/onnxruntime/)（MIT）。前者检查图，后者量化权重并在 CPU 上复算。两者只用于离线转换和验证。导出阶段需为原图和量化图同时预留空间，大模型应指定私有的临时目录。

在仓库根目录运行。以下用例只用合成数据和临时随机初始化的小模型。

```bash
.venv/bin/python -B -m unittest discover -s training -p 'test_team_data.py'
.venv/bin/python -B training/check_team_loss.py --device cpu
.venv/bin/python -B training/check_speech_export.py
```

第一项核对整局去重、时间隔离、本席视角和狼队候选。第二项核对梯度和三种训练目标。第三项训练随机初始化的编码器，核对导出、量化和验证集一致性。按[本机发言识狼](../adapters/dsh/README.md#本机发言识狼)配置独立的 Node 运行库并导出 `TIANYI_ONNX_ROOT` 后，再运行第三项。此时输出中的 Node 合成清单对照应有 3 次，未配置时为 0 次。整局标签、词元、权重和导出清单仅保存在私有目录。

### 整局训练与本地清单

[整局转换器](team_rows.mjs)的 `teamGame({ group, startedAt, views, roles }, tokenize, classify)` 接收跨文件稳定的匿名整局键、开局毫秒时间、各本席投前视图和按席号索引的结算角色。只把行动当时可见的前缀交给引擎，未知的查验留空。转换器先计算各视角的可行狼队与公开发言，再用结算表附加监督标签。用本地词表的 [wordPiece](../adapters/dsh/wordpiece.mjs) 分词，长度上限 256。传入的发言理解器与拟复测的版本一致。

每份输入为非空 JSON 数组，可以用 gzip 压缩并以 `.gz` 结尾。跳过没有可评窗口的整局。按局去重，训练局全都早于验证局，另留更晚的对局作复测。先准备本地 BERT 编码器、配置和词表。以下例子假设已设置 `PRIVATE`、`ENCODER` 和 `DEVICE`，且输出位置尚不存在。

```bash
py=.venv/bin/python
"$py" -B training/train_speech_evidence.py \
  --train "$PRIVATE/train8.json.gz" "$PRIVATE/train12.json.gz" \
  --validation "$PRIVATE/valid8.json.gz" "$PRIVATE/valid12.json.gz" \
  --encoder "$ENCODER" --device "$DEVICE" --seed 4711 --epochs 3 \
  --repeat-twelve 3 --select 12 --method bce --output "$PRIVATE/speech.pt"
"$py" -B training/export_speech_evidence.py \
  --encoder "$ENCODER" --checkpoint "$PRIVATE/speech.pt" \
  --validation "$PRIVATE/valid8.json.gz" "$PRIVATE/valid12.json.gz" \
  --output "$PRIVATE/portable" --version speech-v1
```

训练目标有逐段分类 `bce`、狼队后验 `team` 和同局排序 `pair`。每更换目标或种子都单独保存检查点。按板分批验证，在每个板型内汇总在场他席的 Brier 分数。训练时以单精度相除并保留七位小数，平局保留较早的尺度和轮次。这里按十二人验证选择轮次。先线性预热总步数的十分之一，向上取整，再线性衰减。只有一步时用完整学习率。

导出时按原顺序传回验证样本。程序核对样本摘要、编码器配置和词表。量化后逐段重新打分，按板校准。查看 `validation.json` 和版本子目录。若增益未超过单精度舍入范围，保留零权重，不为该板写出 `evidence-8.json` 或 `evidence-12.json`。只使用本次实际写出、经独立样本检查的清单。实测时另记推理库、平台、分词一致性、耗时与资源峰值。详见[实验与回退](../docs/research/speech-evidence.md)。

## 整段发言与多席报验

[多席合成自检](../docs/research/statement-pooling.md)同时核对报守卫、报民与亲报验狼名单。限单席标注只对已知项计损失，未定位的阳性仍计漏判。脚本可选用已有本地编码器，默认仅用小型模型做等步数对照。该试验不导出插件权重。

## 十二人身份声明对照

输入按整局分为 `train.json`、`validation.json` 和 `test.json`，统一标明 `boardSize: 12`。检查标注任务是否核对了守卫自称，再按每段覆盖情况填写 `includesGuard`。训练器只读取前两个集合。输出字段顺序见[角色覆盖约定](../docs/adr/0008-claim-coverage.md)。

```bash
.venv/bin/python -B training/train_semantic.py --board-size 12 --dim 48 --seed 181 \
  --epochs 24 --min-positives 5 --train "$PRIVATE/train.json" \
  --validation "$PRIVATE/validation.json" --output "$PRIVATE/cnn12.json"
.venv/bin/python -B training/train_sequence.py --board-size 12 --seed 426 \
  --epochs 12 --min-positives 5 --claim-loss binary --train "$PRIVATE/train.json" \
  --validation "$PRIVATE/validation.json" --output "$PRIVATE/sequence12.json"
```

`binary` 是默认方式，各标签独立计算损失。`exclusive` 将本段核对过的身份与“未声明”放在同一组，后者的 logit 固定为零。未标角色不参与归一化。两种方式都保留逐席多标签损失、逐类阈值和冲突检查。选择种子或训练目标时，为各次导出指定不同的文件。参见[十二人对照](../docs/research/twelve-speech.md)与[评分命令](../evaluation/README.md)。
