"""无需私有样本的八人首投训练、导出与训练端和运行端数值一致性检查。"""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase

import numpy as np

import train_forecast as trainer
from behavior_inputs import check_order, load_games


check = TestCase()
PROBE = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEncoder } from './cnn.mjs';
import { ballotFeatures, createVoteEstimator } from './ballot-forecast.mjs';
const { model, encoder, days, digest } = JSON.parse(readFileSync(0, 'utf8'));
const input = days[0];
const encode = createEncoder(JSON.parse(encoder));
const bytes = Buffer.from(encoder);
const predict = createVoteEstimator(model, bytes);
assert.equal(predict.cnnSha256, digest);
assert.throws(() => createVoteEstimator(model));
assert.throws(() => createVoteEstimator(model, Buffer.from(encoder + ' ')));
for (const patch of [{ boardSize: 12 }, { round: 2 }, { names: [] }, { threshold: 2 },
    { temp: 0 }, { trees: [[0, 0, NaN, 0]] }, { trees: [[-1, 0, 0, 0]] }]) {
  assert.throws(() => createVoteEstimator({ ...model, ...patch }, bytes));
}
const empty = { predictions: {}, probabilities: {} };
for (const patch of [{ day: 0 }, { speeches: [] }, { alive: [1, 1, 2] }, { boardSize: 12 },
    { pk: true }, { round: 2 }, { speeches: [{ seat: 2, text: '遗言', lastWord: true }] }]) {
  assert.deepEqual(predict({ ...input, ...patch }), empty);
}
assert.throws(() => ballotFeatures(input, createEncoder({ ...JSON.parse(encoder), boardSize: 12 })));
const result = predict(input);
const noise = { ...input, actual: { 1: 4 }, truth: { wolves: [1, 2] }, history: [{ actual: { 2: 3 } }],
  speeches: [...input.speeches, { seat: 8, text: '未知', day: input.day + 1 }, { seat: 7, text: '复投', round: 2 }] };
assert.deepEqual(ballotFeatures(input, encode), ballotFeatures(noise, encode));
assert.deepEqual(result, predict(noise));
assert.equal(result.predictions[7], undefined);
assert.equal(result.predictions[8], undefined);
for (const seat of input.alive) {
  const p = result.probabilities[seat];
  assert.ok(Object.hasOwn(p, seat));
  assert.ok(Math.abs(Object.values(p).reduce((a,b) => a+b, 0) - 1) < 1e-10);
}
const tie = createVoteEstimator({ ...model, trees:[0], threshold:0 }, bytes);
assert.deepEqual(tie(input).predictions, {});
const self = createVoteEstimator({ ...model, trees:[[model.names.indexOf('self'), .5, 0, 5]], threshold:0 }, bytes);
assert.equal(self(input).predictions[1], 1);
model.trees.length = 0;
assert.deepEqual(result, predict(input));
process.stdout.write(JSON.stringify(days.map(day => predict(day))));
"""


def zero_encoder():
    def zeros(count):
        return base64.b64encode(bytes(4*count)).decode()

    fields = ["VILLAGER", "SEER", "WITCH", "HUNTER", "WOLF", "good", "wolf", "save", "poison",
              "suspect", "trust", "vote", "lean", "conditional", "reported", "denied", "withdraw"]
    return dict(format="seat-cnn-v1", boardSize=8, alphabet=["投"], dim=8, fields=fields,
                embedding=zeros(40), threshold=[None]*17,
                layers=[dict(dilation=1, bias=zeros(8), kernel=zeros(3*8*8))],
                head=zeros(8*17), bias=zeros(17))


def games(start, count):
    result = []
    for i in range(start, start+count):
        days = []
        for day in (1, 2):
            alive = list(range(1, 9))
            targets = {str(s): (s+i+day-1) % 8 + 1 for s in alive}
            speeches = [dict(seat=s, text=f"我投{targets[str(s)]}号") for s in alive[:6]]
            del targets["8"]  # 缺票
            targets["6"] = None  # 已知弃票
            days.append(dict(day=day, alive=alive, speeches=speeches, actual=targets))
        result.append(dict(group=f"synthetic-{i}", at=f"2025-06-{i:02d}T10:00:00Z", boardSize=8,
                           truth=dict(wolves=[1, 2], villagers=[3, 4, 5]), days=days))
    return result


def checks(core, folder):
    train, cal, encoder, output = (folder / f"{k}.json" for k in ("train", "cal", "encoder", "output"))
    train.write_text(json.dumps(games(1, 16)), encoding="utf8")
    cal.write_text(json.dumps(games(17, 4)), encoding="utf8")
    encoder.write_text(json.dumps(zero_encoder()), encoding="utf8")
    earlier, later = load_games(train), load_games(cal)
    with check.assertRaises(ValueError):
        check_order(earlier, earlier)
    with check.assertRaises(ValueError):
        check_order(later, earlier)
    digest = hashlib.sha256(encoder.read_bytes()).hexdigest()
    command = [sys.executable, "-B", str(Path(trainer.__file__).resolve()), "--train", str(train),
               "--calibration", str(cal), "--encoder", str(encoder), "--output", str(output),
               "--core", str(core)]
    wrong = subprocess.run([*command, "--encoder-sha256", "0"*64], capture_output=True)
    check.assertNotEqual(wrong.returncode, 0)
    check.assertFalse(output.exists())
    passed = subprocess.run([*command, "--encoder-sha256", digest], capture_output=True, check=True)
    stats = json.loads(passed.stdout)
    check.assertEqual(stats["sha256"], hashlib.sha256(output.read_bytes()).hexdigest())
    check.assertEqual(stats["trainBallots"], 16*2*6)
    check.assertEqual(stats["calibrationBallots"], 4*2*6)
    check.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
    check.assertEqual(stats["sha256"], hashlib.sha256(output.read_bytes()).hexdigest())
    model = json.loads(output.read_bytes())
    days = [d for game in later for d in game["days"]]
    inputs = [trainer.visible(day) for day in days]
    for snapshot in inputs:
        check.assertEqual(set(snapshot), {"day", "alive", "speeches"})
        for line in snapshot["speeches"]:
            check.assertEqual(set(line), {"seat", "text"})
    payload = dict(model=model, encoder=encoder.read_text(encoding="utf8"), days=inputs, digest=digest)
    probe = subprocess.run(["node", "--input-type=module", "--eval", PROBE], cwd=core,
                           input=json.dumps(payload).encode(), capture_output=True, check=True)
    # Node 不获取实投，返回全部分布后再由 Python 核对校准时的损失和首选票。
    losses, selected, hits = [], 0, 0
    for day, result in zip(days, json.loads(probe.stdout), strict=True):
        check.assertEqual(set(result["probabilities"]), set("12345678"))
        for actor, target in day["actual"].items():
            if target is None:
                continue
            losses.append(-np.log(result["probabilities"][actor][str(target)]))
            if actor in result["predictions"]:
                selected += 1
                hits += int(result["predictions"][actor] == target)
    check.assertAlmostEqual(np.mean(losses), stats["calibrationLogLoss"], places=10)
    check.assertEqual(selected, stats["calibrationSelected"])
    check.assertEqual(hits, stats["calibrationHits"])
    check.assertEqual(trainer.confidence(np.array([.5, .5]), np.array([1, 0]),
                                       np.array([2]), np.array([True])), (1., 0, 0))
    print(json.dumps(stats))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core", type=Path, default=trainer.CORE)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as tmp:
        checks(args.core.resolve(), Path(tmp))
