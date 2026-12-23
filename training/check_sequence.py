"""用现场生成的虚构发言核验双向 LSTM 训练、导出及 Node 逐位置分数。"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase

import torch

check = TestCase()
PROBE = """
import { readFileSync } from 'node:fs';
import { createSequenceEncoder, createSequence } from './sequence.mjs';
const { model, items } = JSON.parse(readFileSync(0, 'utf8'));
const encode = createSequenceEncoder(model);
const classify = createSequence(model);
process.stdout.write(JSON.stringify(items.map(item => {
  const { chars, logits } = encode(item);
  return { chars, scores: logits.map(row => Array.from(row)), candidates: classify(item),
           last: classify({ ...item, lastWord: true }) };
})));
"""


def phrases(size, prefix):
    rows = []
    for i in range(12):
        text = prefix + chr(0x5200 + i)
        for word, field in [("我投", "vote"), ("我倾向", "lean"), ("有人投", "reported")]:
            rows.append(dict(text=text + word + str(size) + "号", seat=1, lastWord=False,
                             labels={field: [size]}, annotated=["vote", "lean", "reported"]))
    rows.append(dict(text=prefix + "我投2号", seat=1, lastWord=False, labels={"vote": [2]}))
    # 只有混合票意监督，仅供辅助任务使用。
    rows.append(dict(text=prefix + "只标混合票意我投2号", seat=1, lastWord=False, labels={"vote": [2]},
                     annotated=["vote"], voteScope="mixed"))
    rows.append(dict(text=prefix + "最后我投2号", seat=1, lastWord=True, labels={"vote": [2]},
                     annotated=["vote", "lean"]))
    return rows


def check_board(trainer, core, folder, size, sizes):
    base = trainer.base
    train_path, valid_path, output = (folder / f"{key}.json" for key in ("train", "validation", "model"))

    def write(path, day, items):
        group = dict(group=f"fixture-{day}", at=f"2025-02-{day:02d}T00:00:00Z", boardSize=size, items=items)
        path.write_text(json.dumps([group]), encoding="utf8")

    def load():
        return base.load_splits(train_path, valid_path, size, core, stats=stats, mixed=True)

    stats = {}
    first, second = phrases(size, "甲"), phrases(size, "乙")
    write(train_path, 2, first)
    for day in (2, 1):
        write(valid_path, day, second)
        with check.assertRaises(ValueError):
            load()
    write(valid_path, 3, [first[0], *second])
    train, validation = load()
    check.assertEqual(stats["validation"]["duplicates"], 1)
    frozen = trainer.fit(train, validation, size, epochs=2, seed=426, min_positives=2, stats=stats,
                         sizes=sizes)
    net, vocab, limits = frozen
    check.assertEqual(stats["mixedVotePositives"], [2, 2])
    # 没有辅助任务的训练仍不加载这类发言。
    check.assertEqual([len(rows) + 1 for rows in base.load_splits(train_path, valid_path, size, core)],
                      [len(train), len(validation)])
    check.assertEqual(stats["trainPositives"]["vote"], 12)
    check.assertEqual(stats["trainPositives"]["lean"], 12)
    check.assertNotIn("乙", vocab[0])
    # 旧口径票意进入最后一列辅助监督，定票和倾向仍然没有监督。遗言两边都不计。
    regions = dict(base.regions(size))
    for text, last, weak in (("我投2号", False, 1), ("我投2号", True, 0)):
        item = dict(text=text, seat=1, lastWord=last, labels={"vote": [2]})
        sample = base.example(item, base.validate_item(item, size), base.tokenize([text], size, core)[0]["tokens"], size)
        _, _, y, mask = next(trainer.batches([sample], vocab, size))
        check.assertEqual((y[0, -size:].sum().item(), mask[0, -size:].sum().item()), (weak, weak))
        for key in ("vote", "lean"):
            check.assertFalse(mask[0, regions[key]].any().item())
    check.assertEqual(list(vocab[1].values()), list(range(2, 2 + len(vocab[1]))))
    model = trainer.export(*frozen)
    check.assertEqual(model["boardSize"], size)
    check.assertEqual(model["format"], "seat-bilstm-v3" if sizes else "seat-bilstm-v2" if size == 12 else "seat-bilstm-v1")
    check.assertIsNone(model["threshold"][-1])
    check.assertTrue(all(t is None or 0 < t < 1 for t in model["threshold"]))
    check.assertTrue(all(t is None for k, t in zip(trainer.fields_for(size), model["threshold"], strict=True)
                         if k not in {"vote", "lean", "reported"}))
    with check.assertRaises(ValueError):
        trainer.export(net, vocab, [float("nan")] * len(limits))

    # 第二次从 CLI 运行，检查训练种子、导出数值和文件校验摘要。
    command = [sys.executable, "-B", str(Path(trainer.__file__).resolve()), "--core", str(core),
               "--train", str(train_path), "--validation", str(valid_path), "--output", str(output),
               "--board-size", str(size), "--epochs", "2", "--seed", "426", "--min-positives", "2",
               *(str(v) for k, n in sizes.items() for v in ("--" + k, n))]
    env = dict(os.environ, PYTHONPATH=str(Path(base.__file__).resolve().parent))
    result = subprocess.run(command, env=env, capture_output=True, check=True)
    data = output.read_bytes()
    check.assertEqual(json.loads(result.stdout)["sha256"], hashlib.sha256(data).hexdigest())
    check.assertTrue(json.loads(data) == json.loads(json.dumps(model)), "相同种子训练结果不一致")

    texts = ["🪴 １ ０号，十一号、12号、十二号、099、123、二十一号、8号", "我倾向2号",
             f"我投{size}号",
             *["我" * (length - 2) + "投８" for length in (31, 32, 33, 257)]]
    items = [dict(seat=size, text=t, lastWord=False) for t in texts]
    payload = json.dumps(dict(model=model, items=items)).encode()
    child = subprocess.run(["node", "--input-type=module", "--eval", PROBE], cwd=core,
                           input=payload, capture_output=True, check=True)
    responses = json.loads(child.stdout)
    encoded = base.tokenize(texts, size, core)
    peaks, count, candidates = [], 0, 0
    for item, words, result in zip(items, encoded, responses, strict=True):
        sample = base.example({**item, "labels": {}}, set(), words["tokens"], size)
        check.assertEqual(sample.targets, [c["target"] for c in result["chars"]])
        ids, _, _, _ = next(trainer.batches([sample], vocab, size))
        n = len(sample.words)
        check.assertEqual(ids.shape[1], ((n + 31) // 32) * 32)
        check.assertEqual(ids[0, n-1, 1].item(), 1)
        check.assertFalse(ids[0, n:].any().item())
        with torch.no_grad():
            reference = net.logits(ids)[0, :n]
        actual = torch.tensor(result["scores"])
        check.assertEqual(actual.shape, reference.shape)
        torch.testing.assert_close(actual, reference, atol=1e-4, rtol=0)
        # 测试样本只启用 vote、lean、reported。候选在公共观察层处理冲突前应全部保留。
        check.assertFalse(result["last"])
        want = {}
        for j, threshold in enumerate(model["threshold"]):
            if threshold is None:
                continue
            for seat in set(sample.targets) - {0}:
                positions = [i for i, t in enumerate(sample.targets) if t == seat]
                peak = max(positions, key=lambda i: float(reference[i, j]))
                score = float(reference[peak, j].sigmoid())
                if score >= threshold:
                    loc = result["chars"][peak]
                    want[trainer.fields_for(size)[j], seat] = ([loc["start"], loc["end"]], score)
        check.assertEqual(len(want), len(result["candidates"]))
        for candidate in result["candidates"]:
            anchor, score = want.pop((candidate["kind"], candidate["target"]))
            check.assertEqual(candidate["anchor"], anchor)
            check.assertAlmostEqual(candidate["score"], score, delta=1e-5)
            candidates += 1
        peaks.append(float((actual - reference).abs().max()))
        count += n
    expect = [10, 11, 12, 12, 8] if size == 12 else [8]
    check.assertEqual([c["target"] for c in responses[0]["chars"] if c["target"]], expect)
    check.assertGreater(candidates, 0)
    return dict(boardSize=size, format=model["format"], positions=count, candidates=candidates,
                channels=len(trainer.fields_for(size)), maxAbs=max(peaks),
                bestEpoch=stats["bestEpoch"], repeatable=True)


def check_exclusive_loss(trainer):
    # 未覆盖的通道即便分数很大也无梯度，完全缺标的整行不影响其余样本。
    logits = torch.tensor([[0., 42.], [3., 4.], [0., -2.]], requires_grad=True)
    truth = torch.tensor([[1., 0.], [0., 0.], [0., 0.]])
    mask = torch.tensor([[1., 0.], [0., 0.], [1., 0.]])
    loss = trainer.exclusive_claim_loss(logits, truth, mask)
    torch.testing.assert_close(loss, 2 * torch.log(torch.tensor(2.)))
    loss.backward()
    torch.testing.assert_close(logits.grad, torch.tensor([[-.5, 0.], [0., 0.], [.5, 0.]]))
    with check.assertRaises(ValueError):
        trainer.exclusive_claim_loss(logits, 1 - truth, mask)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", default=Path(__file__).resolve().parents[1], type=Path)
    parser.add_argument("--core", type=Path, help="可指定独立的 Node 模块目录")
    parser.add_argument("--board-size", choices=(8, 12), type=int)
    args = parser.parse_args()
    root = args.repo_root.resolve()
    sys.path.insert(1, str(root / "training"))
    import train_sequence as trainer
    check_exclusive_loss(trainer)
    core = (args.core or root / "core").resolve()
    for size in ([args.board_size] if args.board_size else [8, 12]):
        # 第二组尺寸不是八的倍数，同时覆盖双层网络和内层乘加的余数部分。
        for sizes in ({}, dict(hidden=20, project=13, layers=2)):
            with tempfile.TemporaryDirectory() as temp:
                print(json.dumps(check_board(trainer, core, Path(temp), size, sizes)))


if __name__ == "__main__":
    main()
