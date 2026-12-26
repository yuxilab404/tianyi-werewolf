"""用独立生成的训练、验证和测试集核对数值。实例不写入仓库。"""

import argparse
import json
from pathlib import Path
import subprocess

import torch

from behavior_inputs import check_order, require, validate
from synthetic_table import generate
from train_table_vote import calibrated, fit, tensors, TableModel


PROBE = """
import { readFileSync } from 'node:fs';
import { createTableModel } from './core/table-model.mjs';
import { evaluateTableVotes } from './evaluation/table-vote.mjs';
const { model, games } = JSON.parse(readFileSync(0, 'utf8'));
const predict = createTableModel(model, games[0].boardSize);
const rows = games.flatMap(g => g.days.map(({ speeches }) => {
  const probs = predict(speeches);
  return speeches.map(({ seat }) => speeches.map(s => probs[seat][s.seat]));
}));
console.log(JSON.stringify({ rows, stats: evaluateTableVotes(games, predict) }));
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--board-size", type=int, choices=(8, 12), default=12)
    parser.add_argument("--device", default="cpu", choices=["cpu", "mps", "cuda"])
    args = parser.parse_args()
    torch.set_num_threads(2)
    games = [generate(n, seed, offset, size=args.board_size)
             for n, seed, offset in [(64, 201, 0), (24, 202, 100), (32, 203, 200)]]
    # 四次提及的取舍、补齐偏置、漏发言和主动弃票一起比对。
    day = games[-1][0]["days"][0]
    a, b, c = day["speeches"][:3]
    a["text"] = (f'我想投{b["seat"]}号。' * 6) + "再听听。"
    b["text"] = None
    day["actual"][str(c["seat"])] = None
    day["missed"] = [s for s in day["missed"] if s != c["seat"]]
    for group in games:
        for game in group:
            validate(game, table_size=args.board_size, require_truth=False)
    for earlier, later in zip(games, games[1:]):
        check_order(earlier, later)
    train, validation, test = [tensors(group, args.device) for group in games]
    checkpoints = [fit([(train, 32)], validation, seed, 2) for seed in [2, 53]]
    model, _ = calibrated(checkpoints, validation, args.board_size)
    data = json.dumps({"model": model, "games": games[-1]}, allow_nan=False).encode()
    root = Path(__file__).resolve().parents[1]
    result = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", PROBE], input=data, cwd=root))
    with torch.no_grad():
        logits = []
        for state, _, _ in checkpoints:
            net = TableModel().to(args.device)
            net.load_state_dict(state)
            logits.append(net.eval()(test)[0].cpu())
        expected = (torch.stack(logits).mean(0) / model["temperature"]).softmax(-1)
        require(len(result["rows"]) == len(expected), "窗口数量不一致")
        error = max(float((torch.tensor(row) - item[:len(row), :len(row)]).abs().max())
                    for row, item in zip(result["rows"], expected, strict=True))
    require(error < 1e-5 and result["stats"]["abstained"] == 1, "部署概率或标签处理不一致")
    print(json.dumps(dict(device=args.device, maxError=error, **result["stats"])))


if __name__ == "__main__":
    main()
