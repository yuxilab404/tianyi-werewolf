# 离线训练和核对发言分类器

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

- `annotated` 指本段核对过的字段。在此范围内，`labels` 没有对应项表示确认缺失。未核对的字段不参与损失。`claim` 只标发言人当前自称的角色。`includesWolf` 表示标注也核对了自称狼人。
- `good`、`wolf`、`save`、`poison` 是本人声称的查验和用药目标。`suspect` 和 `trust` 是本人的立场。`vote` 是明确的当前定票，`lean` 是倾向，两者至多一个当前目标。`conditional`、`reported`、`denied`、`withdraw` 分开表示条件、转述、否认和撤回。目标用席号数组。`owners` 可记录转述的来源和目标，字符卷积模型只训练转述目标。
- 旧材料没有 `annotated` 时按身份、技能和立场标注处理，默认屏蔽混合票意。含有 `annotated` 且 `vote` 仍混合倾向与承诺的材料须标 `"voteScope":"mixed"`。遗言的票意、缺少原文定位的目标与对本人立场不参与训练。同一发言中对同一目标同时标为怀疑与信任，或同时报验好人与狼人时，训练和评测都屏蔽这两个冲突项，其他目标照常保留。
- 同局跨组、时间重叠或声明人数不符会终止训练。按时间保留归一化后最早出现的文本。独立测试集在训练外保管，按相同口径排除重复。合成反例和真实对局分开计分。

## 训练和检查权重

把文件和输出放在仓库外的私有目录。用本次训练的一种人数，分板型训练和评测。文件名由操作者指定，已有文件不会被覆盖。

```bash
.venv/bin/python -B training/train_semantic.py --board-size 8 \
  --train "$PRIVATE/train.json" --validation "$PRIVATE/validation.json" \
  --dim 48 --epochs 24 --min-positives 5 --output "$PRIVATE/weights.json"
```

脚本报告数据量、重复数、逐类正例数、停用项、选中的轮次、阈值指标和文件 SHA-256。验证集按类别用 F0.7 选阈值，偏重精确率。`--min-positives` 控制每类在两个集合中各自需要的正例段数。无有效命中的类别也保持关闭。

用更晚的留出局检验每类误读、漏读和原文归属。再按同一决策点比较选票、技能与对外说法。按[回环说明](../adapters/dsh/README.md)验证本地权重和模型版本。确认切换前保留上一组配置、代码和权重。
