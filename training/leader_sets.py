"""八人普通首投的整桌最高票集合对照。只在离线评测中使用。"""

import argparse
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from time import perf_counter

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from behavior_inputs import check_order, load_games, public_days, require, validate
from follow_votes import _counts, _mode, _shared_target
from train_table_vote import TableModel, batches

SIZE = 8
NAMES = 1 << SIZE
TIES = np.array([m.bit_count() > 1 for m in range(NAMES)])
SOLO = 1 << np.arange(SIZE)


def winner(votes):
    """按发言先后编码席位。弃票、确认未投分别为 -1、-2，未知票不进评分。"""
    n = len(votes)
    require(3 <= n <= SIZE and all(isinstance(k, (int, np.integer)) and not isinstance(k, bool)
                                    and -2 <= k < n for k in votes), "未知或非法选票")
    count = np.bincount([k for k in votes if k >= 0], minlength=n)
    return int(((count > 0) & (count == count.max())) @ SOLO[:n])


def project(p, strength=0.):
    """全桌概率，每人最后一列为不投目标。复用改票计数表，最后一票也来自预测。"""
    n = len(p)
    require(3 <= n <= SIZE and p.shape == (n, n+1) and (p >= 0).all()
            and np.allclose(p.sum(1), 1, rtol=0, atol=1e-8), "整桌概率非法")
    steps, masks, *_ = _counts(n)
    require(not strength or (p[:, :-1] > 0).all(), "跟票对照需要平滑后正概率")
    shared, tables = _shared_target(p, strength)
    out = np.zeros(NAMES)
    for weight, rows in zip(shared, tables, strict=True):
        mass = np.ones(1)
        for row, step in zip(rows[:-1], steps, strict=True):
            mass = np.bincount(step.ravel(), weights=(row[:, None] * mass).ravel())
        out += weight * np.bincount(masks.ravel(), weights=(rows[-1, :, None] * mass).ravel(), minlength=NAMES)
    require(abs(out.sum() - 1.) < 1e-8 and out.min() >= 0., "票型质量错误")
    return out


def smoothed(conditional):
    n = len(conditional)
    return np.column_stack([.99 * (.99 * conditional + .01 / n), np.full(n, .01)])


def encode(public, model=None):
    # 此处不传标签、局键或日期。过往仅取早于当日的公开首投。
    rows = [dict(day=d["day"], speeches=d["speeches"], alive=d["alive"],
                 history=[dict(day=h["day"], actual=h["actual"]) for h in d["history"] if h["day"] < d["day"]])
            for d in public]
    script = Path(__file__).with_name("leader_inputs.mjs")
    source = dict(windows=rows, model=model)
    raw = subprocess.check_output(["node", str(script)], input=json.dumps(source, ensure_ascii=False).encode())
    data = json.loads(raw)
    if model is not None:
        return [np.asarray(row, float) for row in data["rows"]], np.asarray(data["elapsed"])
    shape = data["shape"]
    width = len(data["rows"][0][0][0]["features"])
    dims = (len(rows), SIZE, SIZE)
    x = np.zeros((*dims, width), np.float32)
    tokens = np.zeros((*dims, shape["mentions"], shape["left"] + shape["right"]), np.int32)
    live = np.zeros(dims[:2], np.bool_)
    for i, matrix in enumerate(data["rows"]):
        live[i, :len(matrix)] = True
        for j, row in enumerate(matrix):
            for k, cell in enumerate(row):
                x[i, j, k] = cell["features"]
                for m, context in enumerate(cell["contexts"]):
                    tokens[i, j, k, m] = context
    return tuple(torch.from_numpy(v) for v in (x, tokens, live)), data["elapsed"]


@dataclass
class Sample:
    inputs: tuple
    groups: np.ndarray
    games: int
    answers: np.ndarray
    labels: np.ndarray
    skipped: int
    encode_ms: list
    public: list

    def training(self, device):
        y = np.where(self.answers >= 0, self.answers, -100)
        return tuple(t.to(device) for t in (*self.inputs, torch.from_numpy(y), torch.from_numpy(self.labels)))


def sample(games):
    public, groups, answers, labels = [], [], [], []
    skipped = 0
    for g, game in enumerate(games):
        validate(game, require_truth=False, table_size=SIZE)
        for d, row in zip(public_days(game), game["days"], strict=True):
            actual, missed = row["actual"], set(row["missed"])
            order = [s["seat"] for s in d["speeches"]]
            if any(str(s) not in actual and s not in missed for s in order):
                skipped += 1
                continue
            votes = [-2 if s in missed else -1 if actual[str(s)] is None else order.index(actual[str(s)])
                     for s in order]
            public.append(d)
            groups.append(g)
            labels.append(winner(votes))
            answers.append(votes + [-100] * (SIZE - len(votes)))
    require(public, "没有完整首投")
    inputs, elapsed = encode(public)
    return Sample(inputs, np.array(groups), len(games), np.array(answers), np.array(labels), skipped, elapsed, public)


class LeaderGraph(TableModel):
    """共用本地字符编码器结构，直接模型不生成投票人到目标的概率。"""

    def __init__(self, width, direct):
        super().__init__()
        self.direct = direct
        self.edge[0] = nn.Linear(width + 8, 16)
        if direct:
            # 每人的入边、出边及反向关系都只沿发言顺序对齐。
            self.table[3] = nn.Linear(24, 12)
            self.node = nn.Sequential(nn.Linear(36, 24), nn.ReLU(), nn.Linear(24, 2))
            self.card = nn.Linear(36, SIZE+1)
            self.register_buffer("members", torch.tensor((np.arange(NAMES)[:, None] & SOLO) > 0,
                                                         dtype=torch.float32))
            self.register_buffer("size_bias", torch.tensor([-7., 0., -1., -2., -3., -4., -5., -6., -7.]))
            self.register_buffer("order", torch.arange(NAMES))
            self.register_buffer("counts", self.members.sum(1).long())
            del self.single

    def forward(self, inputs):
        x, tok, live = inputs
        if not self.direct:
            return super().forward((x, tok, live, None))
        cues = self.phrase(self.embed(tok).flatten(-2)).amax(3)
        valid = (live[:, None, :, None] & live[:, :, None, None])
        edge = self.edge(torch.cat((x, cues), -1)) * valid
        n = live.sum(1)
        count = n.to(edge.dtype)[:, None, None]
        msg = self.table(torch.cat((edge, edge.transpose(1, 2), edge.amax(1, True).expand_as(edge),
                                    (edge.sum(1) / count)[:, None].expand_as(edge),
                                    edge.amax(2, True).expand_as(edge)), -1)).relu() * valid
        nodes = torch.cat((msg.amax(1), msg.sum(1) / count, msg.amax(2)), -1)
        quality, shares = self.node(nodes).masked_fill(~live[:, :, None], -1000.).unbind(2)
        size = self.card(nodes.sum(1) / count[:, 0]) + self.size_bias
        # 空集与每种非空集合互斥。仅对存在的发言位置开放概率。
        logits = quality.log_softmax(1) @ self.members.T + size.index_select(1, self.counts)
        valid_names = self.order[None] < (2 ** n[:, None])
        return logits.masked_fill(~valid_names, -1000.), shares


def loss(logits, votes, labels, direct):
    if direct:
        return F.cross_entropy(logits, labels)
    return F.cross_entropy(logits.flatten(0, 1), votes.flatten(), reduction="sum") / (votes >= 0).sum().clamp_min(1)


def fit(train, valid, direct, seed, epochs):
    torch.manual_seed(seed)
    model = LeaderGraph(train[0].shape[-1], direct).to(train[0].device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.005, weight_decay=.05)
    best = float("inf")
    selected = None
    for epoch in range(1, epochs + 1):
        model.train()
        for batch in batches(train, 64):
            optimizer.zero_grad(set_to_none=True)
            primary, aux = model(batch[:3])
            votes, labels = batch[-2:]
            if direct:
                # 只监督每席收到几票，不拟合每位投票人投谁。
                counts = (votes[:, :, None] == torch.arange(SIZE, device=votes.device)).sum(1)
                extra = -(aux.log_softmax(1) * counts).sum() / counts.sum().clamp_min(1)
            else:
                extra = loss(aux, votes, labels, False)
            objective = loss(primary, votes, labels, direct) + .25 * extra
            objective.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5., error_if_nonfinite=True)
            optimizer.step()
        model.eval()
        with torch.no_grad():
            scores = model(valid[:3])[0]
            nll = loss(scores, *valid[-2:], direct).item()
            if nll < best:
                best = nll
                selected = (deepcopy(model).cpu(), epoch, scores.cpu())
    require(selected, "未取得有效模型")
    return selected


def learn(train, valid, direct, seeds, epochs):
    trials = [fit(train, valid, direct, seed, epochs) for seed in seeds]
    models, steps, scores = zip(*trials)
    with torch.no_grad():
        cpu = tuple(t.cpu() for t in valid[:3])
        gap = max((m(cpu)[0].softmax(-1) - z.softmax(-1)).abs().max().item() for m, z in zip(models, scores))
        avg = torch.stack(scores).mean(0)
        target = tuple(t.cpu() for t in valid[-2:])
        nll, temp = min((loss(avg / (k/20), *target, direct).item(), k/20) for k in range(12, 37))
    return models, dict(epochs=steps, temperature=temp, nll=nll, cpuGap=gap)


@torch.no_grad()
def predict(fitted, inputs):
    models, stats = fitted
    logits = torch.stack([model(inputs)[0] for model in models]).mean(0)
    return (logits.double() / stats["temperature"]).softmax(-1).numpy()


def predictions(fitted, data):
    result, times = [], []
    predict(fitted, tuple(x[:1] for x in data.inputs))
    for i, length in enumerate(data.inputs[2].sum(1).tolist()):
        inputs = tuple(x[i:i+1] for x in data.inputs)
        start = perf_counter()
        p = predict(fitted, inputs)[0]
        if not fitted[0][0].direct:
            p = project(smoothed(p[:length, :length]))
        times.append(1000 * (perf_counter() - start))
        result.append(p)
    return np.stack(result), times


def brier(p, y):
    return 1 + np.square(p).sum(1) - 2*p[np.arange(len(y)), y]


def select_threshold(scores, ties):
    def objective(t):
        calls = scores >= t
        return 2 * (calls & ties).sum() / max(1, calls.sum() + ties.sum())
    return max((k/20 for k in range(1, 20)), key=lambda t: (objective(t), t))


def tie_call(ties, calls):
    tp = int((calls & ties).sum())
    n = int(calls.sum())
    m = int(ties.sum())
    return dict(correct=tp, predicted=n, precision=tp/n if n else None, recall=tp/m if m else None)


def collapse(p):
    return np.column_stack((p[:, 0], p[:, SOLO], p[:, TIES].sum(1)))


def grade(p, labels, threshold):
    require(p.shape == (len(labels), NAMES) and np.allclose(p.sum(1), 1., atol=1e-8, rtol=0)
            and p.min() >= 0, "名单分布非法")
    truth = TIES[labels]
    compact = collapse(p)
    y = collapse(np.eye(NAMES)[labels]).argmax(1)
    call = _mode(compact)
    best = _mode(p)
    q = compact[:, -1]
    exact = best == labels
    items = dict(brier=brier(p, labels), compact=brier(compact, y), hit=exact,
                 tieBrier=(q - truth) ** 2)
    report = {k: float(v.mean()) for k, v in items.items()}
    top_tie = _mode(np.where(TIES[None], p, -1.))
    report.update(hits=int(exact.sum()), tieHits=int((exact & truth).sum()),
                  bestAmongTies=int(((top_tie == labels) & truth).sum()),
                  tiesExpected=float(q.sum()), tieCall=tie_call(truth, call == SIZE+1),
                  threshold=threshold, alert=tie_call(truth, q >= threshold),
                  alertListHits=int(((q >= threshold) & (top_tie == labels) & truth).sum()))
    return report, items


def paired(changes, groups, games):
    # 按整局配对，零窗口局也在重抽总体里。每次重算有效窗口分母。
    draws = np.random.default_rng(51127).multinomial(games, np.full(games, 1/games), size=5000)
    totals = draws @ np.bincount(groups, minlength=games)
    keep = totals > 0
    result = {}
    for key, diff in changes.items():
        sums = draws @ np.bincount(groups, weights=diff, minlength=games)
        result[key] = [float(diff.mean()), *np.quantile(sums[keep]/totals[keep], [.025, .975]).tolist()]
    return result


def compare(forecasts, thresholds, data, reference="direct"):
    reports, rows = {}, {}
    for key, p in forecasts.items():
        reports[key], rows[key] = grade(p, data.labels, thresholds[key])
    deltas = {}
    for key, values in rows.items():
        if key != reference:
            diff = {k: rows[reference][k].astype(float) - v.astype(float) for k, v in values.items()}
            deltas[key] = paired(diff, data.groups, data.games)
    if "shared" in rows and "original" in rows:
        diff = {k: v.astype(float) - rows["original"][k].astype(float) for k, v in rows["shared"].items()}
        shared_minus_original = paired(diff, data.groups, data.games)
    else:
        shared_minus_original = None
    return dict(sharedMinusOriginal=shared_minus_original, games=data.games, windows=len(data.labels), skipped=data.skipped,
                ties=int(TIES[data.labels].sum()), noVotes=int((data.labels == 0).sum()),
                methods=reports, reference=reference, paired=deltas)


def project_many(tables, strength=0.):
    result, times = [], []
    for p in tables:
        start = perf_counter()
        result.append(project(smoothed(p), strength))
        times.append((perf_counter()-start)*1000)
    return np.stack(result), np.array(times)


def choose_strength(tables, labels):
    return min((k/5 for k in range(5)), key=lambda a: brier(project_many(tables, a)[0], labels).mean())


def evaluate(groups, reference, device="cpu", seeds=range(441, 446), epochs=14):
    require(len(groups) == 3 and 1 <= len(seeds) <= 8 and len(set(seeds)) == len(seeds)
            and epochs >= 1, "组数、种子或训练轮次不符")
    for i, group in enumerate(groups):
        for earlier in groups[:i]:
            check_order(earlier, group)
    require(isinstance(reference, dict) and reference.get("boardSize") == SIZE, "需要八人逐席模型")
    training, validation = map(sample, groups[:2])
    train, valid = training.training(device), validation.training(device)
    require((train[-2] >= 0).any() and (valid[-2] >= 0).any(), "逐席对照需要有目标票")
    validation_tables, _ = encode(validation.public, reference)
    models = {name: learn(train, valid, name == "direct", seeds, epochs) for name in ("direct", "matched")}
    strength = choose_strength(validation_tables, validation.labels)

    def apply(data, tables, elapsed):
        forecasts, ms = {}, {}
        for key, model in models.items():
            p, times = predictions(model, data)
            forecasts[key], ms[key] = p, np.asarray(times) + data.encode_ms
        for key, alpha in (("original", 0.), ("shared", strength)):
            p, times = project_many(tables, alpha)
            forecasts[key], ms[key] = p, times + elapsed
        return forecasts, ms

    dev, _ = apply(validation, validation_tables, 0.)
    thresholds = {k: select_threshold(p[:, TIES].sum(1), TIES[validation.labels]) for k, p in dev.items()}
    test = sample(groups[-1])
    outputs, ms = apply(test, *encode(test.public, reference))
    return dict(device=device, seeds=list(seeds), epochs=epochs, strength=strength,
                fitted={k: stats for k, (_, stats) in models.items()},
                fitGames=training.games, fitWindows=len(training.labels), fitSkipped=training.skipped,
                validation=compare(dev, thresholds, validation), held=compare(outputs, thresholds, test),
                latencyMs={key: np.quantile(x, [.5, .95, 1.]).tolist() for key, x in ms.items()})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("train", "validation", "test", "model"):
        parser.add_argument("--" + flag, type=Path, required=True)
    parser.add_argument("--sha256", required=True, help="与上述拟合、验证组配套的八人逐席模型摘要")
    parser.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    parser.add_argument("--epochs", type=int, default=14)
    parser.add_argument("--seeds", type=int, nargs="+", default=list(range(441, 446)))
    args = parser.parse_args()
    torch.set_num_threads(1)
    groups = [load_games(path, table_size=SIZE, require_truth=False)
              for path in (args.train, args.validation, args.test)]
    raw = args.model.read_bytes()
    require(sha256(raw).hexdigest() == args.sha256, "逐席模型摘要不符")
    model = json.loads(raw)
    report = evaluate(groups, model, args.device, args.seeds, args.epochs)
    print(json.dumps(dict(report, modelSha256=args.sha256), allow_nan=False))


if __name__ == "__main__":
    main()
