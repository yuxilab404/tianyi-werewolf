"""用虚构发言和随机初始化的小编码器核验蒸馏流程。不下载模型，也不衡量效果。"""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase

import torch

check = TestCase()
LOAD = """
import { readFileSync } from 'node:fs';
import { createSequence } from './sequence.mjs';
const { model, item } = JSON.parse(readFileSync(0, 'utf8'));
const classify = createSequence(model);
process.stdout.write(JSON.stringify([classify.boardSize ?? model.boardSize, classify(item)]));
"""


def speeches(size, day, count):
    rows = []
    for i in range(count):
        target = 2 + (day + i) % (size - 1)
        text = f"第{day}天先听发言，{'甲乙丙丁戊己庚辛'[i % 8]}说得多。"
        for word, labels in ((f"我投{target}号。", {"vote": [target]}), (f"我倾向{target}号。", {"lean": [target]}),
                             (f"有人投{target}号。", {"reported": [target]})):
            rows.append(dict(text=text + word, seat=1, lastWord=False, labels=labels,
                             annotated=["vote", "lean", "reported"]))
    return rows


def encoder(folder, texts):
    from transformers import BertConfig, BertModel
    words = ["[PAD]", "[UNK]", "[CLS]", "[SEP]", *(str(n) for n in range(1, 13))]
    words += sorted({c for t in texts for c in t} - set(words))
    folder.mkdir()
    (folder / "vocab.txt").write_text("\n".join(words) + "\n", encoding="utf8")
    torch.manual_seed(1)
    BertModel(BertConfig(vocab_size=len(words), hidden_size=16, num_hidden_layers=1, num_attention_heads=2,
                         intermediate_size=32, max_position_embeddings=512),
              add_pooling_layer=False).save_pretrained(folder)


def check_parts(distill, size):
    games = [g for g in "abcdefg" for _ in range(3)]
    fold = distill.folds(games, 3, 7)
    check.assertEqual(set(fold), set("abcdefg"))
    check.assertEqual(set(fold.values()), {0, 1, 2})
    for bad in (1, 8):
        with check.assertRaises(ValueError):
            distill.folds(games, bad, 7)
    items = [dict(seat=1, text="我看2号不错。3号再听听！", lastWord=False),
             dict(seat=2, text="我投4号；5号先放一放。", lastWord=False),
             dict(seat=3, text="遗言说6号有问题，大家留意。", lastWord=True)]
    out = distill.recombine(items, 40, 3)
    check.assertEqual(out, distill.recombine(items, 40, 3))
    check.assertTrue(out)
    check.assertEqual(len({i["text"] for i in out}), len(out))
    for item in out:
        # 只重组本席说过的非遗言句子，也不原样重复训练发言。
        source = next(i["text"] for i in items if i["seat"] == item["seat"])
        check.assertIn(item["seat"], (1, 2))
        check.assertTrue(set(item["text"]) <= set(source))
        check.assertNotEqual(item["text"], source)
    kept, rows = distill.unlabelled([*out, dict(seat=1, text="没有提到任何人的一段话。", lastWord=False)],
                                    size, distill.base.CORE)
    check.assertEqual(len(kept), len(rows))
    check.assertNotIn("没有提到任何人的一段话。", [i["text"] for i in kept])
    check.assertFalse(any(any(r.mask) or any(r.mixed_mask) for r in rows))


def check_board(distill, core, folder, size):
    train = [dict(group=f"t{d}", at=f"2025-02-{d:02d}T00:00:00Z", boardSize=size, items=speeches(size, d, 4))
             for d in range(1, 5)]
    held = [dict(group="v", at="2025-03-01T00:00:00Z", boardSize=size, items=speeches(size, 9, 6))]
    paths = {}
    for name, data in (("train", train), ("validation", held)):
        paths[name] = folder / f"{name}.json"
        paths[name].write_text(json.dumps(data), encoding="utf8")
    encoder(folder / "encoder", [i["text"] for g in train + held for i in g["items"]])
    script = str(Path(distill.__file__).resolve())

    def run(command, output, *more, data=paths, ok=True):
        result = subprocess.run([sys.executable, "-B", script, command, "--train", str(data["train"]),
                                 "--validation", str(data["validation"]), "--board-size", str(size), "--core", str(core),
                                 "--device", "cpu", "--output", str(folder / output), "--min-positives", "2",
                                 *map(str, more)], capture_output=True, text=True)
        check.assertEqual(result.returncode == 0, ok, result.stderr[-2000:])
        return json.loads(result.stdout.splitlines()[-1]) if ok else result.stderr

    taught = run("teach", "soft.pt", "--encoder", folder / "encoder", "--folds", 2, "--full", 1, "--epochs", 1,
                 "--extra", 60)
    soft = torch.load(folder / "soft.pt", weights_only=True)
    check.assertGreater(taught["extra"], 0)
    check.assertEqual(len(soft["q"]), taught["train"]["supervised"] + taught["extra"])
    check.assertTrue(((soft["q"] >= 0) & (soft["q"] <= 1)).all())
    # 没有标注的类别不能拿来教学生。
    check.assertTrue({"good", "wolf", "suspect", "trust"} <= set(taught["notLearned"]))
    check.assertFalse({"vote", "lean", "reported", "weak_vote"} & set(taught["notLearned"]))

    options = ["--teacher", folder / "soft.pt", "--epochs", 40, "--repeat", 6, "--rate", .02,
               "--hidden", 24, "--project", 16, "--layers", 2]
    first, second = (run("learn", f"{name}.json", *options) for name in ("one", "two"))
    check.assertEqual(first["sha256"], second["sha256"])
    model = json.loads((folder / "one.json").read_text(encoding="utf8"))
    check.assertEqual((model["format"], model["boardSize"]), ("seat-bilstm-v3", size))
    item = dict(seat=1, text="我投3号。", lastWord=False)
    loaded = subprocess.run(["node", "--input-type=module", "--eval", LOAD], cwd=core, capture_output=True, check=True,
                            input=json.dumps(dict(model=model, item=item)).encode("utf8"))
    check.assertEqual(json.loads(loaded.stdout)[0], size)

    # 换了训练数据后，旧的软标签不能继续使用。
    changed = {**paths, "train": folder / "changed.json"}
    changed["train"].write_text(json.dumps(train[:3]), encoding="utf8")
    check.assertIn("软标签与当前数据不对应", run("learn", "three.json", *options, data=changed, ok=False))
    check.assertFalse((folder / "three.json").exists())
    return dict(boardSize=size, extra=taught["extra"], disabled=first["disabled"], repeatable=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parent.parent)
    root = parser.parse_args().repo_root.resolve()
    sys.path.insert(1, str(root / "training"))
    import distill_sequence as distill
    for size in (8, 12):
        check_parts(distill, size)
        with tempfile.TemporaryDirectory() as temp:
            print(json.dumps(check_board(distill, root / "core", Path(temp), size)))


if __name__ == "__main__":
    main()
