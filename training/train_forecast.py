"""按整局时间训练八人局首轮放逐预测器，导出 public-ballot-1 纯数据模型。"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess

import lightgbm as lgb
import numpy as np
from threadpoolctl import threadpool_limits

from behavior_inputs import load_games, check_order


CORE = Path(__file__).resolve().parent.parent / "core"
# 仅固定程序作为代码传给 Node。编码器文件和每个首投前的公开快照走标准输入。
EXTRACT = """
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createEncoder } from './cnn.mjs';
import { ballotFeatures, ballotColumns } from './ballot-forecast.mjs';
let encode;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!encode) {
    const bytes = readFileSync(message.path);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== message.digest) throw new Error('ENCODER_CHANGED');
    encode = createEncoder(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
    if (encode.boardSize !== 8) throw new Error('WRONG_BOARD_SIZE');
    process.stdout.write(JSON.stringify(ballotColumns) + '\\n');
  } else {
    process.stdout.write(JSON.stringify(ballotFeatures(message, encode)) + '\\n');
  }
}
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def exchange(process, obj):
    process.stdin.write(json.dumps(obj, allow_nan=False).encode() + b"\n")
    process.stdin.flush()
    response = process.stdout.readline()
    require(response, "获取首投特征失败，请检查 Node、配套编码器和输入板型")
    return json.loads(response)


def visible(day):
    return {"day": day["day"], "alive": day["alive"],
            "speeches": [{"text": s["text"], "seat": s["seat"]} for s in day["speeches"]]}


def dataset(games, process, width):
    rows, labels, sizes, spoken = [], [], [], []
    for game in games:
        require(game["boardSize"] == 8, "只支持八人局")
        for day in game["days"]:
            # 先计算全部公开特征，实际首投只在本地对齐训练标签。
            features = exchange(process, visible(day))
            if features is None:
                continue
            alive = day["alive"]
            for i, seat in enumerate(alive):
                target = day["actual"].get(str(seat))
                if target is None:  # 未知票和弃票均未提供存活候选人标签。
                    continue
                require(target in alive, "首投目标不在当日存活席中")
                rows.extend(features["rows"][i])
                labels.extend(int(other == target) for other in alive)
                sizes.append(len(alive))
                spoken.append(features["spoken"][i])
    require(sizes, "缺少有发言且目标已知的首投")
    x = np.asarray(rows, dtype=np.float32)
    require(x.shape == (sum(sizes), width) and np.isfinite(x).all(), "首投特征无效")
    return x, np.asarray(labels), np.asarray(sizes), np.asarray(spoken, dtype=bool)


def extract(train, calibration, encoder, digest, core):
    with subprocess.Popen(["node", "--input-type=module", "--eval", EXTRACT], cwd=core,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        names = exchange(process, {"path": str(encoder.resolve()), "digest": digest})
        tr = dataset(train, process, len(names))
        cal = dataset(calibration, process, len(names))
        process.stdin.close()
        require(process.wait() == 0, "首投特征导出失败")
    return names, tr, cal


def distribution(logits, sizes):
    # 每个投票人对本轮存活候选人单独做 softmax。
    offsets = np.cumsum(sizes) - sizes
    best = np.maximum.reduceat(logits, offsets)
    mass = np.exp(logits - np.repeat(best, sizes))
    return mass / np.repeat(np.add.reduceat(mass, offsets), sizes)


def objective(logits, dataset):
    p = distribution(logits, dataset.get_group())
    return p - dataset.get_label(), np.maximum(.001, p * (1 - p))


def tree(node):
    if "leaf_value" in node:
        value = node["leaf_value"]
        require(abs(value) <= 1024, "树节点分数超出范围")
        return value
    require(node["decision_type"] == "<=" and node["missing_type"] == "None", "树节点类型不支持")
    return [node["split_feature"], node["threshold"], tree(node["left_child"]), tree(node["right_child"])]


def confidence(p, y, sizes, spoken):
    offsets = np.cumsum(sizes) - sizes
    top = np.maximum.reduceat(p, offsets)
    winners = p == np.repeat(top, sizes)
    unique = np.add.reduceat(winners.astype(int), offsets) == 1
    hit = np.add.reduceat(winners * y, offsets)
    # 校准局达到 85% 精确率的最低阈值。1 表示只输出分布。
    for step in range(40, 91, 5):
        threshold = step / 100
        use = spoken & unique & (top >= threshold)
        if use.any() and hit[use].mean() >= .85:
            return threshold, int(use.sum()), int(hit[use].sum())
    return 1., 0, 0


def fit(train, calibration, names, digest):
    x, y, sizes, _ = train
    v, truth, widths, spoken = calibration
    best = None
    for leaves in (7, 15, 31):
        options = dict(objective=objective, learning_rate=.067, num_leaves=leaves, max_depth=6,
                       min_data_in_leaf=70, lambda_l2=3, feature_fraction=.79, max_bin=63,
                       num_threads=2, force_col_wise=True, deterministic=True, verbosity=-1, seed=177)
        data = lgb.Dataset(x, label=y, group=sizes)
        model = lgb.train(options, data, num_boost_round=150)
        for rounds in (45, 70, 95, 120, 150):
            logits = model.predict(v, raw_score=True, num_iteration=rounds, num_threads=2)
            require(np.isfinite(logits).all(), "模型输出无效")
            for step in range(30, 55):
                temp = step / 40
                p = distribution(logits / temp, widths)
                loss = -np.log(np.maximum(1e-300, p[truth == 1])).mean()
                if best is None or loss < best[0]:
                    best = (float(loss), model, leaves, rounds, temp, p)
    loss, model, leaves, rounds, temp, p = best
    threshold, selected, hits = confidence(p, truth, widths, spoken)
    # 保留校准时实际测过的树，不再用校准局拟合。
    trees = [tree(t["tree_structure"]) for t in model.dump_model(num_iteration=rounds)["tree_info"]]
    payload = dict(version="public-ballot-1", boardSize=8, round=1, cnnSha256=digest,
                   names=names, temp=temp, threshold=threshold, trees=trees)
    report = dict(trainBallots=len(sizes), calibrationBallots=len(widths), calibrationLogLoss=loss,
                  leaves=leaves, trees=len(trees), temperature=temp, threshold=threshold,
                  calibrationSelected=selected, calibrationHits=hits)
    return payload, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, required=True)
    parser.add_argument("--calibration", type=Path, required=True)
    parser.add_argument("--encoder", type=Path, required=True)
    parser.add_argument("--encoder-sha256", help="预先确认的编码器 SHA-256")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--core", type=Path, default=CORE)
    args = parser.parse_args()
    require(not args.output.exists(), "请指定新的模型输出文件")
    train, calibration = load_games(args.train, require_truth=False), load_games(args.calibration, require_truth=False)
    check_order(train, calibration)
    digest = hashlib.sha256(args.encoder.read_bytes()).hexdigest()
    require(args.encoder_sha256 in (None, digest), "编码器摘要不一致")
    names, tr, cal = extract(train, calibration, args.encoder, digest, args.core)
    with threadpool_limits(limits=2):
        model, report = fit(tr, cal, names, digest)
    payload = json.dumps(model, allow_nan=False, separators=(",", ":")).encode()
    with args.output.open("xb") as output:
        output.write(payload)
    report.update(encoderSha256=digest, sha256=hashlib.sha256(payload).hexdigest(),
                  trainGames=len(train), calibrationGames=len(calibration))
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("请核对输入、输出文件、UTF-8 编码和本地运行环境") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
