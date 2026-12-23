"""用运行端特征离线训练转述归属和票向模型，导出纯数值 JSON。"""

import argparse
from array import array
import hashlib
import json
from pathlib import Path
import subprocess

import lightgbm as lgb
import numpy as np
from scipy.sparse import csr_matrix
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import MaxAbsScaler
from threadpoolctl import threadpool_limits

import train_semantic as semantic
from train_semantic import require


TARGETS = ("reported", "vote", "lean", "conditional", "denied")
# 每次只送一段公开发言。运行端返回数值特征，不接触标注或分组元数据。
EXTRACT = """
import { createInterface } from 'node:readline';
import { relationFeatures } from './relations.mjs';
for await (const line of createInterface({input: process.stdin})) {
  const [size, speech] = JSON.parse(line);
  process.stdout.write(JSON.stringify(relationFeatures(speech, size)) + '\\n');
}
"""


def examples(rows, size, core):
    regions = dict(semantic.regions(size))
    with subprocess.Popen(["node", "--input-type=module", "--eval", EXTRACT], cwd=core,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        for row, sample in rows:
            if not any(any(sample.mask[regions[k]]) for k in TARGETS):
                continue
            speech = {k: row[k] for k in ("text", "seat", "lastWord")}
            process.stdin.write(json.dumps([size, speech]).encode() + b"\n")
            process.stdin.flush()
            line = process.stdout.readline()
            require(line, "提取关系特征失败，请检查 Node 与 core 目录")
            for target, source, flat in json.loads(line):
                require(1 <= target <= size and 0 <= source <= size and source != row["seat"],
                        "候选席号无效")
                if source:
                    if "owners" not in row or not sample.mask[regions["reported"]][target-1]:
                        continue
                    # 已转述但该目标没有明确的来源时，不能认定所有候选来源都错。
                    owners = row["owners"]
                    if target in row["labels"].get("reported", []) and not any(t == target for _, t in owners):
                        continue
                    labels = [int([source, target] in owners)]
                else:
                    offsets = [regions[k].start + target - 1 for k in TARGETS]
                    labels = [sample.labels[i] if sample.mask[i] else -1 for i in offsets]
                if any(y >= 0 for y in labels):
                    yield bool(source), flat, labels
        process.stdin.close()
        require(process.wait() == 0, "运行端特征提取失败")


class Matrix:
    """按行构建稀疏矩阵，避免在内存常驻全部特征字典。"""

    def __init__(self, ids=None):
        self.columns = {} if ids is None else {key: i for i, key in enumerate(ids)}
        self.training = ids is None
        self.indices = array("i")
        self.values = array("f")
        self.starts = array("i", [0])
        self.labels = []

    def add(self, flat, labels):
        for key, value in zip(flat[::2], flat[1::2], strict=True):
            col = self.columns.get(key)
            if col is None and self.training:
                col = len(self.columns)
                self.columns[key] = col
            if col is not None:
                self.indices.append(col)
                self.values.append(value)
        self.starts.append(len(self.indices))
        self.labels.append(labels)

    def finish(self, min_count=1):
        ids = list(self.columns)
        x = csr_matrix((self.values, self.indices, self.starts), shape=(len(self.labels), len(ids)))
        if self.training:
            keep = np.flatnonzero(x.getnnz(axis=0) >= min_count)
            ids = [ids[i] for i in keep]
            x = x[:, keep]
        x.eliminate_zeros()
        x.sort_indices()
        return ids, x, np.asarray(self.labels, dtype=np.int8)


def matrices(rows, size, core, *, ids=None, min_count=1):
    groups = [Matrix(None if ids is None else ids[i]) for i in range(2)]
    for source, flat, labels in examples(rows, size, core):
        groups[source].add(flat, labels)
    return [m.finish(min_count) for m in groups]


def forest(model):
    dump = model.dump_model()
    require(dump["objective"] == "binary sigmoid:1", "不支持此树模型目标函数")
    result = []
    for tree in dump["tree_info"]:
        nodes = []

        def visit(branch):
            i = len(nodes)
            if "leaf_value" in branch:
                nodes.extend([-1, branch["leaf_value"], 0, 0])
            else:
                require(branch["decision_type"] == "<=" and branch["missing_type"] == "None",
                        "不支持此树模型分裂条件")
                nodes.extend([branch["split_feature"], branch["threshold"], 0, 0])
                nodes[i+2] = visit(branch["left_child"])
                nodes[i+3] = visit(branch["right_child"])
            return i // 4

        visit(tree["tree_structure"])
        result.append(nodes)
    return result


def train_head(x, scaled, y, validation, scaled_validation, truth, rounds):
    trees = lgb.train(dict(objective="binary", learning_rate=.08, max_depth=6, num_leaves=22,
                           min_data_in_leaf=12, feature_fraction=.65, bagging_fraction=.9,
                           bagging_freq=1, lambda_l2=1.2, max_bin=32, seed=7, verbosity=-1,
                           num_threads=2, force_col_wise=True),
                      lgb.Dataset(x, label=y), num_boost_round=rounds)
    linear = LogisticRegression(C=.23, solver="liblinear", class_weight={1: 3}, random_state=7)
    linear.fit(scaled, y)
    a = trees.predict(validation, num_threads=2)
    b = linear.predict_proba(scaled_validation)[:, 1]
    # 用较晚的验证局确定混合权重和阈值，与发言分类器一样偏重精确率。
    best = None
    for weight in (.15, .35, .5, .65, .85):
        scores = (1-weight)*a + weight*b
        for step in range(95, 4, -1):
            cut = step/100
            selected = scores >= cut
            f07 = 1.49 * truth[selected].sum() / (.49 * truth.sum() + selected.sum())
            if f07 > 0 and (best is None or f07 > best[0]):
                best = (float(f07), cut, weight)
    if best is None:
        return None
    value, cut, weight = best
    return value, [cut, weight, float(linear.intercept_[0]), linear.coef_[0].tolist(), forest(trees)]


def fit_group(kinds, train, validation, *, minimum, rounds, stats):
    ids, x, y = train
    _, v, truth = validation
    models = []
    if ids:
        scaler = MaxAbsScaler().fit(x)
        inverse = (1/scaler.scale_).tolist()
        sx = scaler.transform(x)
        sv = scaler.transform(v) if v.shape[0] else v
    else:
        ids, inverse = [0], [1]
    for i, kind in enumerate(kinds):
        # 没有足够监督的头固定得分 0.5，阈值 1，永不输出。
        models.append([1, 0, 0, [0]*len(ids), [[-1, 0, 0, 0]]])
        ty = y[:, i] if y.size else np.array([])
        vy = truth[:, i] if truth.size else np.array([])
        counts = [int((labels == 1).sum()) for labels in (ty, vy)]
        stats["positivePairs"][kind] = counts
        if (not x.shape[1] or min(counts) < minimum or not (ty == 0).any() or not (vy == 0).any()
                or (kind == "owner" and "reported" not in stats["calibrationF07"])):
            continue
        tr, va = ty >= 0, vy >= 0
        result = train_head(x[tr], sx[tr], ty[tr], v[va], sv[va], vy[va], rounds)
        if result:
            value, models[-1] = result
            stats["calibrationF07"][kind] = round(value, 6)
    return [ids, inverse, models]


def fit(train, validation, size, core, *, min_count, minimum, rounds, stats):
    require(all(type(n) is int and n > 0 for n in (min_count, minimum, rounds)), "训练参数须为正整数")
    stats.update(trainer="relations-v1", boardSize=size, minCount=min_count, minPositives=minimum,
                 rounds=rounds, positivePairs={}, calibrationF07={})
    tr = matrices(train, size, core, min_count=min_count)
    va = matrices(validation, size, core, ids=[m[0] for m in tr])
    with threadpool_limits(limits=2):
        groups = [fit_group(kinds, tr[i], va[i], minimum=minimum, rounds=rounds, stats=stats)
                  for i, kinds in enumerate((TARGETS, ("owner",)))]
    require(stats["calibrationF07"], "没有同时满足训练及验证条件的关系类别")
    stats["disabled"] = [k for k in (*TARGETS, "owner") if k not in stats["calibrationF07"]]
    return [1, size, *groups]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", required=True, type=Path)
    parser.add_argument("--validation", required=True, type=Path)
    parser.add_argument("--board-size", type=int, choices=(8, 12), required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--core", type=Path, default=semantic.CORE)
    parser.add_argument("--rounds", type=int, default=125)
    parser.add_argument("--min-count", type=int, default=16)
    parser.add_argument("--min-positives", type=int, default=10)
    args = parser.parse_args()
    stats = {}
    require(not args.output.exists(), "请为导出模型指定新文件")
    train, validation = semantic.load_splits(args.train, args.validation, args.board_size,
                                            args.core, stats=stats, mapper=lambda row, sample: (row, sample))
    model = fit(train, validation, args.board_size, args.core, min_count=args.min_count,
                minimum=args.min_positives, rounds=args.rounds, stats=stats)
    data = json.dumps(model, allow_nan=False, separators=(",", ":")).encode()
    with args.output.open("xb") as output:
        output.write(data)
    stats["sha256"] = hashlib.sha256(data).hexdigest()
    print(json.dumps(stats, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("请核对本地输入、输出文件、Node 和 UTF-8 JSON 编码") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
