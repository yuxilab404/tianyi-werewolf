"""用合成发言验证关系监督、数值导出和 Node 推理。"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase

import train_relations as trainer
from train_relations import semantic


check = TestCase()
PROBE = """
import { readFileSync } from 'node:fs';
import { createRelations } from './relations.mjs';
const [model, size, speeches] = JSON.parse(readFileSync(0, 'utf8'));
const classify = createRelations(model, size);
process.stdout.write(JSON.stringify(speeches.map(speech => classify(speech))));
"""


def item(text, labels, **extra):
    return dict(text=text, labels=labels, seat=1, lastWord=False, annotated=list(trainer.TARGETS)) | extra


def phrases(count, size, prefix):
    for i in range(count):
        tip = prefix + chr(0x4e20+i) + "。"
        yield item(f"{tip}2号说他投{size}号", {"reported": [size]}, owners=[[2, size]])
        yield item(f"{tip}我投{size}号，2号再等一轮", {"vote": [size]}, owners=[])
        yield item(f"{tip}2号和{size}号还没表态", {}, owners=[])


def checks(folder, core, size):
    train, validation, output = [folder / name for name in ("train.json", "validation.json", "model.json")]

    def write(path, index, items):
        game = dict(group=str(index), at=f"2025-05-0{index}T10:00:00Z", boardSize=size, items=items)
        path.write_text(json.dumps([game]), encoding="utf8")

    def splits():
        return semantic.load_splits(train, validation, size, core, mapper=lambda row, sample: (row, sample))

    # 未标来源的转述不参与来源损失。混合票意、遗言不参与定票损失。
    missing = item(f"2号要投{size}号", {"reported": [size]})
    mixed = item(f"我想投{size}号", {"vote": [size]}, voteScope="mixed")
    last = item(f"我原本打算投{size}号", {"vote": [size]}, lastWord=True)
    write(train, 1, [missing, mixed, last])
    write(validation, 1, [missing])
    with check.assertRaises(ValueError):
        splits()
    write(validation, 2, list(phrases(1, size, "乙")))
    small, _ = splits()
    targets, sources = trainer.matrices(small, size, core)
    check.assertEqual(sources[1].shape, (0, 0))
    check.assertEqual(targets[1].shape[0], 3)
    check.assertEqual(targets[2][:, 1].tolist(), [0, 0, -1])
    check.assertEqual(targets[2][:, 0].sum(), 1)
    with check.assertRaises(ValueError):
        semantic.validate_item({**missing, "owners": [[1, size]]}, size)

    write(train, 1, [missing, mixed, last, *phrases(24, size, "甲")])
    write(validation, 2, [dict(missing, text="２号 要投" + str(size) + "号"), *phrases(6, size, "乙")])
    run = subprocess.run([sys.executable, str(Path(trainer.__file__).resolve()),
                          "--train", str(train), "--validation", str(validation),
                          "--core", str(core), "--board-size", str(size), "--output", str(output),
                          "--rounds", "12", "--min-count", "2", "--min-positives", "2"],
                         check=True, capture_output=True)
    stats = json.loads(run.stdout)
    check.assertEqual(stats["sha256"], hashlib.sha256(output.read_bytes()).hexdigest())
    check.assertEqual(stats["validation"]["duplicates"], 1)
    check.assertEqual(stats["positivePairs"]["vote"], [24, 6])
    check.assertEqual(stats["positivePairs"]["reported"], [25, 6])
    check.assertEqual(stats["positivePairs"]["owner"], [24, 6])
    check.assertEqual(stats["disabled"], ["lean", "conditional", "denied"])
    data = json.loads(output.read_bytes())
    check.assertEqual(data[:2], [1, size])
    check.assertNotIn(b'"', output.read_bytes())
    speech = dict(text=f"🪴2号说他投{size}号", seat=1, lastWord=False)
    vote = dict(speech, text=f"🪴我投{size}号，2号再等一轮")
    payload = json.dumps([data, size, [speech, vote, dict(vote, lastWord=True)]]).encode()
    child = subprocess.run(["node", "--input-type=module", "--eval", PROBE], cwd=core,
                           input=payload, capture_output=True, check=True)
    reported, chosen, after = json.loads(child.stdout)
    check.assertTrue(any(m["kind"] == "reported" and m["target"] == size
                         and [2, size] in m.get("owners", []) for m in reported))
    check.assertTrue(any(m["kind"] == "vote" and m["target"] == size for m in chosen))
    check.assertEqual(after, [])
    print(f"{size} 席合成训练、未标注屏蔽、来源识别和 Node 推理通过")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", type=Path, default=semantic.CORE)
    args = parser.parse_args()
    for board_size in (8, 12):
        with tempfile.TemporaryDirectory() as tmp:
            checks(Path(tmp), args.core.resolve(), board_size)
