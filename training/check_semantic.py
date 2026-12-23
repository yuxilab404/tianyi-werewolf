"""用临时生成的虚构发言检查分组、监督、训练、导出和 Node 推理。"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase

import torch

import train_semantic as trainer


check = TestCase()
PROBE = """
import { readFileSync } from 'node:fs';
import { createClassifier, createEncoder } from './cnn.mjs';
const { model, speech } = JSON.parse(readFileSync(0, 'utf8'));
const { chars, logits } = createEncoder(model)(speech);
const classify = createClassifier(model);
const results = [false, true].map(lastWord => classify({ ...speech, lastWord }));
process.stdout.write(JSON.stringify({ chars, logits: logits.map(row => Array.from(row)), results }));
"""


def probe(core, model, speech):
    data = json.dumps(dict(model=model, speech=speech)).encode()
    child = subprocess.run(["node", "--input-type=module", "--eval", PROBE],
                           cwd=core, input=data, capture_output=True, check=True)
    return json.loads(child.stdout)


def row(text, **extra):
    return {"seat": 1, "lastWord": False, "text": text, "labels": {}, **extra}


def group(size, index, items):
    return dict(group=str(index), boardSize=size, at=f"2025-01-{index:02d}T12:00:00Z", items=items)


def checks(core, size, folder):
    train = folder / "train.json"
    validation = folder / "validation.json"
    output = folder / "model.json"

    def write(path, groups):
        path.write_text(json.dumps(groups), encoding="utf8")

    def splits():
        return trainer.load_splits(train, validation, size, core)

    def sample(item):
        fields = trainer.validate_item(item, size)
        tokens = trainer.tokenize([item["text"]], size, core)[0]["tokens"]
        return trainer.example(item, fields, tokens, size)

    vote = dict(trainer.regions(size))["vote"]
    claim = row("我是守卫", annotated=["claim"], labels={"claim": "GUARD"})
    with check.assertRaises(ValueError):
        sample(claim)
    with check.assertRaises(ValueError):
        sample({**claim, "includesGuard": 1})
    if size == 12:
        guard = dict(trainer.regions(size))["GUARD"]
        check.assertEqual(sample(row("我是守卫")).mask[guard], [0])
        check.assertEqual(sample(row("我是守卫", includesGuard=True)).mask[guard], [1])
        check.assertEqual(sample({**claim, "includesGuard": True}).labels[guard], [1])
        split, joined = trainer.tokenize(["我投1\n2号说投十号", "我投12号说投十号"], size, core)
        check.assertNotEqual(split["canonical"], joined["canonical"])
        item = sample(row("我投1\n2号说投十号", seat=11, labels={"vote": [1]}, annotated=["vote"]))
        check.assertEqual(item.labels[vote][0], 1)
        check.assertEqual(item.mask[vote][11], 0)
    else:
        with check.assertRaises(ValueError):
            sample({**claim, "includesGuard": True})
    target = str(size)
    statement = row("我投" + target, labels={"vote": [size]})
    check.assertFalse(any(sample(statement).mask[vote]))
    marked = {**statement, "annotated": ["vote"]}
    result = sample(marked)
    check.assertEqual(sum(result.mask), 1)
    check.assertEqual(result.labels[vote][-1], 1)
    check.assertFalse(any(sample({**marked, "voteScope": "mixed"}).mask))
    # 混合口径只进辅助标签，不更新定票。没提到的席位、遗言和明确口径都不产生辅助监督。
    for item in (statement, {**marked, "voteScope": "mixed"}):
        old = sample(item)
        check.assertEqual((sum(old.mixed), old.mixed[-1], sum(old.mixed_mask)), (1, 1, 1))
    negative = sample({**statement, "labels": {}})
    check.assertEqual((sum(negative.mixed), sum(negative.mixed_mask)), (0, 1))
    for item in (marked, {**statement, "lastWord": True}, {**statement, "text": "我还没决定"}):
        check.assertFalse(any(sample(item).mixed_mask))
    check.assertFalse(any(sample({**marked, "lastWord": True}).mask))
    check.assertFalse(any(sample({**marked, "text": "我还没决定"}).mask))
    check.assertFalse(any(sample(row("1号", annotated=["trust"])).mask))
    both = sample(row("2号和3号", annotated=["suspect", "trust", "good", "wolf"],
                      labels={"suspect": [2, 3], "trust": [2], "good": [2], "wolf": [2]}))
    for key in ("suspect", "trust", "good", "wolf"):
        region = dict(trainer.regions(size))[key]
        check.assertEqual(both.mask[region][1], 0)
        check.assertEqual(both.mask[region][2], 1)
    for change in ({"seat": True}, {"seat": size+1}, {"lastWord": 0}, {"labels": {"vote": [0]}},
                   {"labels": {"vote": [True]}}, {"labels": {"claim": "OTHER"}},
                   {"annotated": ["vote", "lean"], "labels": {"vote": [1], "lean": [2]}},
                   {"annotated": ["vote", "vote"]}, {"future": 1}):
        with check.assertRaises(ValueError):
            trainer.validate_item({**marked, **change}, size)
    for value in (float("inf"), float("nan"), 65.):
        with check.assertRaises(ValueError):
            trainer.encode(torch.tensor([value]))
    empty = group(size, 1, [row("无标注", annotated=[])])
    write(train, [empty, group(size, 2, [marked])])
    later_duplicate = {**group(size, 3, [row("另一段")]), "group": empty["group"]}
    for invalid in (later_duplicate, group(size, 1, [marked]), group(size, 3, [marked]),
                    group(20-size, 3, [marked]), {**group(size, 3, [marked]), "at": "2025-01-03"}):
        write(validation, [invalid])
        with check.assertRaises(ValueError):
            splits()
    write(validation, [{**group(size, 3, [row("稍后")]), "at": "2025-01-02T20:00:00+08:00"}])
    with check.assertRaises(ValueError):
        splits()

    def phrases(prefix):
        return [row(prefix + chr(0x4e20+i) + "我投" + target + "号",
                    labels={"vote": [size]}, annotated=["vote", "lean"]) for i in range(4)] + [
            row(prefix + "我倾向2号", labels={"lean": [2]}, annotated=["vote", "lean"]),
            row(prefix + "我没决定投" + target + "号", annotated=["vote", "lean"])]

    write(train, [group(size, 2, [row("Ａ " + statement["text"])]),
                  group(size, 1, [{**marked, "text": "A"+statement["text"]}, *phrases("前")])])
    write(validation, [group(size, 3, [row("Ａ"+statement["text"]), *phrases("后")])])
    run = subprocess.run([sys.executable, str(Path(trainer.__file__).resolve()),
                          "--board-size", str(size), "--train", str(train), "--validation", str(validation),
                          "--core", str(core), "--output", str(output), "--dim", "8", "--epochs", "2",
                          "--min-positives", "2"], capture_output=True, check=True)
    stats = json.loads(run.stdout)
    check.assertEqual(stats["sha256"], hashlib.sha256(output.read_bytes()).hexdigest())
    check.assertEqual(stats["train"]["duplicates"], 1)
    check.assertEqual(stats["validation"]["duplicates"], 1)
    check.assertEqual(stats["trainPositives"]["vote"], 5)
    model = json.loads(output.read_bytes())
    check.assertEqual(model["boardSize"], size)
    check.assertEqual(stats["disabled"], [k for k in trainer.fields_for(size) if k != "vote"])
    speech = row("🪴我投" + target + "号")
    scored = probe(core, model, speech)
    check.assertEqual(scored["results"][1], [])
    check.assertTrue(all(p["kind"] == "vote" and p["target"] == size for p in scored["results"][0]))

    text = "🪴 １ ０号，十一号、12号、十二号、099、123、二十一号、8号，١2，㊿"
    fields = trainer.tokenize([text], size, core)[0]["tokens"]
    expected = [10, 11, 12, 12, 8] if size == 12 else [8]
    check.assertEqual([v for v in fields if type(v) is int], expected)
    item = row(text, seat=size)
    features = sample(item)
    vocab = {c: i for i, c in enumerate(dict.fromkeys(v for v in fields if type(v) is str), 4)}
    net = trainer.MeaningNet(len(vocab)+4, 8, size).eval()
    encoded = trainer.export(net, vocab, [-64.] * len(trainer.fields_for(size)))
    scored = probe(core, encoded, item)
    check.assertEqual([c["target"] for c in scored["chars"]], features.targets)
    if size == 12:
        first = next(c for c in scored["chars"] if c["target"] == 10)
        check.assertEqual((first["start"], first["end"]), (3, 6))
    x, targets, _, _ = trainer.batchify([features], vocab)
    with torch.no_grad():
        actual = net(x, targets)[0]
    logits = torch.tensor(scored["logits"])
    for k, (name, region) in enumerate(trainer.regions(size)):
        if name in trainer.roles_for(size):
            torch.testing.assert_close(actual[region][0], logits[:, k].max())
        else:
            for n in set(expected):
                torch.testing.assert_close(actual[region][n-1], logits[targets[0] == n, k].max())
    print(f"{size} 席合成训练、监督屏蔽、整局隔离与 Node 推理通过")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", type=Path, default=trainer.CORE)
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.manual_seed(181)
    for size in (8, 12):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as tmp:
            checks(args.core.resolve(), size, Path(tmp))
