"""离线拟合标准八人局的双狼组合似然。仅使用活着的平民在每天首投前可见的信息。"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys

import numpy as np
from scipy.optimize import minimize
from scipy.special import logsumexp

from behavior_inputs import load_games, public_days


def masked(day, reader):
    """本席保留在存活名单里，屏蔽本人发言及历史投票。"""
    def visible(row):
        return dict(day=row["day"], alive=list(row["alive"]),
                    speeches=[dict(seat=e["seat"], text=e["text"]) for e in row["speeches"]
                              if e["seat"] != reader])

    history = [
        dict(**visible(row), actual={a: b for a, b in row["actual"].items() if a != str(reader)})
        for row in day["history"]
    ]
    return dict(**visible(day), history=history)


def examples(games):
    for game in games:
        wolves = ",".join(map(str, sorted(game["truth"]["wolves"])))
        for day in public_days(game):
            # 与 projectDay 一致，先判断历史是否有公开实投记录，再屏蔽本席。
            if any(not row["actual"] for row in day["history"]):
                continue
            for reader in sorted(game["truth"]["villagers"]):
                if reader in day["alive"] and any(s["seat"] != reader for s in day["speeches"]):
                    yield masked(day, reader), reader, wolves


def log_prior(keys, alive, reader):
    # 固定本席为存活平民后，另外 5 个好人中有 2 民 3 神。
    # 按每种双狼组合下神仍存活的比例计算，狼全死或本席是狼时没有合法世界。
    live = set(alive)
    if reader not in live:
        raise ValueError("已出局的平民没有首投决策")
    result = np.full(len(keys), -np.inf)
    for i, name in enumerate(keys):
        wolves = set(map(int, name.split(",")))
        if reader in wolves or not live & wolves:
            continue
        remaining = len(live - wolves - {reader})
        if remaining:
            result[i] = math.log1p(-math.comb(2, remaining) / math.comb(5, remaining))
    return result


def feature_data(games, semantic):
    semantic = Path(semantic).absolute()
    with semantic.open("rb") as source:
        sha = hashlib.file_digest(source, "sha256").hexdigest()
    script = Path(__file__).with_name("pair_features.mjs")
    rows = sum(1 for _ in examples(games))
    if not rows:
        raise ValueError("没有平民首投样本")
    with subprocess.Popen(["node", str(script), str(semantic), sha], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as proc:
        try:
            header = proc.stdout.readline()
            if not header:
                raise ValueError("语义模型加载失败")
            info = json.loads(header)
            names, keys = info["pairFeatures"], info["pairKeys"]
            x = np.empty((rows, len(keys), len(names)), dtype=np.float64)
            y = np.empty(rows, dtype=np.int64)
            lp = np.empty((rows, len(keys)), dtype=np.float64)
            for i, (day, reader, truth) in enumerate(examples(games)):
                y[i] = keys.index(truth)
                lp[i] = log_prior(keys, day["alive"], reader)
                if not np.isfinite(lp[i, y[i]]):
                    raise ValueError("双狼标签违反当日人数约束")
                proc.stdin.write(json.dumps(day, ensure_ascii=True).encode("ascii") + b"\n")
                proc.stdin.flush()
                data = proc.stdout.read(x[i].nbytes)
                if len(data) != x[i].nbytes:
                    raise ValueError("特征矩阵不完整")
                x[i] = np.frombuffer(data, dtype="<f8").reshape(x[i].shape)
            proc.stdin.close()
            if proc.wait() or not np.isfinite(x).all():
                raise ValueError("无法生成有效的训练矩阵")
        except BaseException:
            proc.kill()
            raise
    return x, y, lp, names, info["semanticVersion"]


def objective(w, x, y, lp, ridge):
    flat = x.reshape(-1, x.shape[-1])
    scores = (flat @ w).reshape(lp.shape) + lp
    norm = logsumexp(scores, axis=1)
    selected = np.arange(len(y)), y
    loss = np.sum(norm - scores[selected]) + .5 * ridge * (w @ w)
    residual = np.exp(scores - norm[:, None])
    residual[selected] -= 1.
    return loss, flat.T @ residual.ravel() + ridge * w


def train(games, semantic, ridge):
    if not math.isfinite(ridge) or ridge <= 0:
        raise ValueError("ridge 必须是有限正数")
    x, y, lp, names, version = feature_data(games, semantic)
    fit = minimize(objective, np.zeros(len(names)), args=(x, y, lp, ridge), jac=True,
                   method="L-BFGS-B", options={"maxiter": 400, "ftol": 1e-10})
    if not fit.success or not np.isfinite(fit.x).all() or np.abs(fit.x).max() > 64:
        raise ValueError("训练未收敛或系数超出模型范围")
    return dict(version="pair-logit-v2", board=dict(players=8, wolves=2, villagers=3),
                semantic=True, semanticVersion=version, ridge=ridge,
                coefficients=dict(zip(names, fit.x.tolist(), strict=True)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, required=True)
    parser.add_argument("--semantic", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ridge", type=float, default=2.)
    args = parser.parse_args()
    if os.path.lexists(args.output):
        raise ValueError("输出文件已存在，请选择新路径")
    model = train(load_games(args.train), args.semantic, args.ridge)
    payload = json.dumps(model, allow_nan=False, separators=(",", ":"))
    with args.output.open("x", encoding="utf-8") as target:
        target.write(payload + "\n")
    print("已生成双狼组合模型，特征数", len(model["coefficients"]))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc) if type(exc) is ValueError else "训练输入、执行环境或输出路径无效")
