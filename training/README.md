# 离线训练与评测

`npm run ci` 只需要 Node。训练工具单独在本地 CPU 上运行，插件和复算命令都不加载 Python。先阅读 [ADR-0005](../docs/adr/0005-local-understanding.md)。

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
