"""离线训练整桌放逐票向。输入编码与 Node 运行端共用，不读取身份和私聊。"""

import argparse
import base64
from hashlib import sha256
import json
from pathlib import Path
import struct
import subprocess

import torch
from torch import nn
from torch.nn import functional as F

from behavior_inputs import check_order, load_games, require
from synthetic_table import generate


def read_sets(files):
    groups = []
    for path, size in files:
        games = load_games(path, require_truth=False, table_size=size)
        for previous in groups:
            check_order(previous, games)
        groups.append(games)
    return groups


def tensors(games, device):
    tables, labels = [], []
    for game in games:
        for day in game["days"]:
            # 行列均为发言顺序。未投、未知和主动弃票均不监督有目标票的条件分布。
            seats = [s["seat"] for s in day["speeches"]]
            votes = [day["actual"].get(str(s)) for s in seats]
            if not any(votes):
                continue
            labels.append([seats.index(t) if t is not None else -100 for t in votes])
            tables.append(day["speeches"])
    require(tables, "没有可核实的有目标票")
    source = json.dumps({"size": games[0]["boardSize"], "tables": tables}, ensure_ascii=False)
    encoded = json.loads(subprocess.check_output(
        ["node", str(Path(__file__).with_name("table_rows.mjs"))], input=source.encode()))
    shape = encoded["shape"]
    width = max(map(len, labels))
    pad = [0] * (shape["left"] + shape["right"])
    missing = {"contexts": [], "features": [0.] * shape["features"]}
    features, tokens, live, actual = [], [], [], []
    for matrix, targets in zip(encoded["rows"], labels, strict=True):
        n = len(targets)
        rows = [row + [missing] * (width - n) for row in matrix] + [[missing] * width] * (width - n)
        features.append([[entry["features"] for entry in row] for row in rows])
        tokens.append([[entry["contexts"] + [pad] * (shape["mentions"] - len(entry["contexts"]))
                        for entry in row] for row in rows])
        live.append([True] * n + [False] * (width - n))
        actual.append(targets + [-100] * (width - n))
    return tuple(torch.tensor(values, dtype=dtype).to(device) for values, dtype in
                 [(features, torch.float32), (tokens, torch.int32), (live, torch.bool), (actual, torch.long)])


class TableModel(nn.Module):
    def __init__(self):
        super().__init__()
        self.embed = nn.Embedding(4096, 8, padding_idx=0)
        with torch.no_grad():
            self.embed.weight.mul_(.4)
        self.phrase = nn.Sequential(nn.Dropout(.15), nn.Linear(160, 32), nn.ReLU(), nn.Linear(32, 8), nn.ReLU())
        self.edge = nn.Sequential(nn.Linear(18, 16), nn.ReLU(), nn.Dropout(.12), nn.Linear(16, 12), nn.ReLU())
        self.single = nn.Linear(12, 1)
        self.table = nn.Sequential(nn.Linear(60, 24), nn.ReLU(), nn.Dropout(.15), nn.Linear(24, 1))

    def forward(self, batch):
        features, tokens, live, _ = batch
        cues = self.phrase(self.embed(tokens).flatten(-2)).amax(3)
        # 维度依次为局面、投票人、目标和通道。补齐的席位不参加汇总和归一化。
        edge = self.edge(torch.cat([features, cues], -1))
        edge = edge * (live[:, None, :, None] & live[:, :, None, None])
        size = live.sum(-1).to(edge.dtype)[:, None, None, None]
        incoming = edge.amax(1, keepdim=True).expand_as(edge)
        mean = (edge.sum(1, keepdim=True) / size).expand_as(edge)
        outgoing = edge.amax(2, keepdim=True).expand_as(edge)
        joined = torch.cat([edge, edge.transpose(1, 2), incoming, mean, outgoing], -1)
        return tuple(logits.squeeze(-1).masked_fill(~live[:, None, :], -1000.)
                     for logits in (self.table(joined), self.single(edge)))


def batches(data, size):
    for index in torch.randperm(len(data[0])).to(data[0].device).split(size):
        yield tuple(x[index] for x in data)


def fit(training, validation, seed, epochs):
    torch.manual_seed(seed)
    model = TableModel().to(validation[0].device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.005, weight_decay=.05)
    best = float("inf")
    checkpoint = None
    for epoch in range(1, epochs + 1):
        model.train()
        for data, batch_size in training:
            for batch in batches(data, batch_size):
                optimizer.zero_grad(set_to_none=True)
                logits, single = model(batch)
                y = batch[-1].flatten()
                # 单独看一句话的辅助损失，避免模型只学全桌集中在哪一席。
                loss = F.cross_entropy(logits.flatten(0, 1), y) + .25 * F.cross_entropy(single.flatten(0, 1), y)
                loss.backward()
                nn.utils.clip_grad_norm_(model.parameters(), 5, error_if_nonfinite=True)
                optimizer.step()
        model.eval()
        with torch.no_grad():
            scores = model(validation)[0].cpu()
            nll = F.cross_entropy(scores.flatten(0, 1), validation[-1].cpu().flatten()).item()
        if nll < best:
            best = nll
            checkpoint = ({key: value.detach().cpu().clone() for key, value in model.state_dict().items()},
                          scores, epoch)
    require(checkpoint is not None, "没有有效的验证结果")
    return checkpoint


def pack(tensor):
    values = tensor.flatten().tolist()
    require(all(abs(v) <= 64 for v in values), "模型参数越界")
    return base64.b64encode(struct.pack(f"<{len(values)}f", *values)).decode("ascii")


def member(state):
    # 辅助读出层只参与训练。
    layers = {"read": "phrase.1", "phrase": "phrase.3", "edge": "edge.0",
              "relation": "edge.3", "table": "table.0", "score": "table.3"}
    return {"embedding": pack(state["embed.weight"]),
            **{name: {field: pack(state[prefix + "." + field]) for field in ("weight", "bias")}
               for name, prefix in layers.items()}}


def calibrated(results, validation, size=12):
    logits = torch.stack([result[1] for result in results]).mean(0)
    labels = validation[-1].cpu()
    selected = labels >= 0
    y = labels[selected]
    z = logits[selected]
    nll, temperature = min((F.cross_entropy(z / (step / 20), y).item(), step / 20)
                           for step in range(12, 37))
    probs = (z / temperature).softmax(1)
    metrics = {"epochs": [r[2] for r in results], "temperature": temperature, "nll": nll,
               "votes": len(y), "hits": int((probs.argmax(1) == y).sum()),
               "brier": float(((probs - F.one_hot(y, probs.size(1))) ** 2).sum(1).mean())}
    model = {"format": "seat-table-v1", "boardSize": size, "temperature": temperature,
             "members": [member(result[0]) for result in results]}
    return model, metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--board-size", type=int, choices=(8, 12), default=12)
    parser.add_argument("--pretrain", type=Path)
    parser.add_argument("--train", type=Path)
    parser.add_argument("--validation", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    parser.add_argument("--epochs", type=int, default=14)
    parser.add_argument("--synthetic", type=int, default=0)
    parser.add_argument("--synthetic-seed", type=int, default=1907)
    parser.add_argument("--seeds", type=int, nargs="+", default=list(range(441, 446)))
    args = parser.parse_args()
    require(args.synthetic >= 0 and (args.train or args.pretrain or args.synthetic), "至少提供一个拟合集")
    require(1 <= len(args.seeds) <= 8 and len(set(args.seeds)) == len(args.seeds)
            and args.epochs > 0, "训练轮次或种子无效")
    require(not args.output.exists(), "输出文件已存在")
    torch.set_num_threads(4)
    files = [(p, n) for p, n in [(args.pretrain, 8), (args.train, args.board_size),
                                  (args.validation, args.board_size)] if p]
    sets = read_sets(files)
    training = [(tensors(group, args.device), 64 if group[0]["boardSize"] == 8 else 32)
                for group in sets[:-1]]
    if args.synthetic:
        generated = generate(args.synthetic, args.synthetic_seed, size=args.board_size)
        for group in sets:
            check_order(generated, group)
        training.insert(0, (tensors(generated, args.device), 64))
    validation = tensors(sets[-1], args.device)
    results = [fit(training, validation, seed, args.epochs) for seed in args.seeds]
    model, metrics = calibrated(results, validation, args.board_size)
    raw = json.dumps(model, separators=(",", ":")).encode()
    with args.output.open("xb") as out:
        out.write(raw)
    print(json.dumps({"device": args.device, "games": list(map(len, sets)), "seeds": args.seeds,
                      "synthetic": args.synthetic, "syntheticSeed": args.synthetic_seed,
                      "sha256": sha256(raw).hexdigest(), "validation": metrics}))


if __name__ == "__main__":
    main()
