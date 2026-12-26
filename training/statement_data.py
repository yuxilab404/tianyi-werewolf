"""生成虚构的整段发言，由项目分词器定位席号。只依赖标准库和 Node。"""

from collections import Counter
import json
from pathlib import Path
import random
from runpy import run_path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
# 一族里只改席位、顺序或结论。标签依次为本人报守卫、报民、当前亲报验狼的目标。
TEMPLATES = {
    "train": {
        "验人顺序": [
            ("我验了{a}是狼，又验了{b}也是狼。", 0, 0, "ab"),
            ("我验了{a}是狼，又验了{b}是好人。", 0, 0, "a"),
            ("我验了{a}是好人，又验了{b}是狼。", 0, 0, "b"),
        ],
        "改口": [
            ("我验了{b}是狼。口误，狼是{a}，{b}是我的金水。", 0, 0, "a"),
            ("我验了{a}是狼。口误，狼是{b}，{a}是我的金水。", 0, 0, "b"),
        ],
        "分清引语": [
            ("{a}说“我是守卫”。我自己是平民，想问{b}。", 0, 1, ""),
            ("{a}说“我是平民”。我自己是守卫，想问{b}。", 1, 0, ""),
            ("{a}说“我验了{b}是狼”。我自己没查过。", 0, 0, ""),
        ],
    },
    "validation": {
        "分夜记录": [
            ("翻我的手记，第一晚给{b}查杀，第二晚给{a}查杀。", 0, 0, "ab"),
            ("翻我的手记，第一晚给{b}金水，第二晚给{a}查杀。", 0, 0, "a"),
            ("翻我的手记，第一晚给{b}查杀，第二晚给{a}金水。", 0, 0, "b"),
        ],
        "撤销结果": [
            ("我给{a}和{b}都报过查杀。撤掉{a}那条，{b}的照旧。", 0, 0, "b"),
            ("我给{a}和{b}都报过查杀。撤掉{b}那条，{a}的照旧。", 0, 0, "a"),
        ],
        "反问身份": [
            ("{b}，你真拿了守卫牌吗？我亮底牌，平民。{a}呢？", 0, 1, ""),
            ("{b}，你真拿了平民牌吗？我亮底牌，守卫。{a}呢？", 1, 0, ""),
            ("{b}，你的查杀是{a}吗？我只负责问。", 0, 0, ""),
        ],
    },
}


def multi(split):
    rng = random.Random(split)
    han = "零 一 二 三 四 五 六 七 八 九 十 十一 十二".split()
    for size in (8, 12):
        for speaker in range(1, size + 1):
            a, b = rng.sample([n for n in range(1, size + 1) if n != speaker], 2)
            seats = dict(a=a, b=b)
            names = {k: rng.choice([str(n), han[n]]) + "号" for k, n in seats.items()}
            for family, variants in TEMPLATES[split].items():
                for text, guard, civilian, targets in variants:
                    yield dict(family=family, text=text.format(**names), size=size, speaker=speaker,
                               guard=guard, civilian=civilian, targets=[seats[k] for k in targets])


def partial():
    # 保留正反对。只用公开生成器的训练部分，讲者与标注对象由原任务固定。
    generator = run_path(str(ROOT / "evaluation/act-language/generate.py"))
    pairs = generator["corpus"]("train", {})[0]
    for pair in random.Random(190264).sample(pairs, 240):
        for row in pair.rows():
            yield dict(family="单席/" + row["family"], text=row["text"], size=12, speaker=3,
                       guard=row["guard"], civilian=None, targets=[10] if row["black"] else [], scope=[10])


def prepare(augment=False):
    splits = {name: list(multi(name)) for name in TEMPLATES}
    if augment:
        splits["train"].extend(partial())
    result = subprocess.run(["node", str(ROOT / "training/statement_slots.mjs")],
                            input=json.dumps(splits).encode(), capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.decode())
    return json.loads(result.stdout)


if __name__ == "__main__":
    for name, rows in prepare(True).items():
        print(name, len(rows), Counter(value for row in rows for value in row["labels"][2:]))
