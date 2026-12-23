"""离线训练发言分类器。每次训练只接受一种人数，导出带身份通道布局的本地权重。"""

import argparse
import base64
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
from pathlib import Path
import random
import subprocess

import torch
from torch import nn
import torch.nn.functional as F


BASE_ROLES = ["VILLAGER", "SEER", "WITCH", "HUNTER", "WOLF"]
TARGETS = ["good", "wolf", "save", "poison", "suspect", "trust", "vote",
           "lean", "conditional", "reported", "denied", "withdraw"]
LEGACY = ["claim", *TARGETS[:7]]
SPECIAL = 4  # 补齐、未登录字、发言者席号、其他席号
TRAINER = 'semantic-cnn-2'
CORE = Path(__file__).resolve().parent.parent / "core"


def roles_for(size):
    return [*BASE_ROLES, "GUARD"] if size == 12 else list(BASE_ROLES)


def fields_for(size):
    return roles_for(size) + TARGETS


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def checked_object(pairs):
    require(len(dict(pairs)) == len(pairs), "JSON 键重复")
    return dict(pairs)


def read_groups(path):
    data = json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=checked_object)
    require(isinstance(data, list) and data, "需要非空的对局数组")
    return data


def ordered_groups(groups, seen, board_size):
    dated = []
    for game in groups:
        require(isinstance(game, dict) and {"group", "at", "items"} <= game.keys()
                and game.keys() <= {"group", "at", "items", "boardSize"}, "对局字段不完整或多余")
        require(type(game.get("boardSize", board_size)) is int
                and game.get("boardSize", board_size) == board_size, "对局人数不一致")
        group = game["group"]
        require(isinstance(group, str) and group.strip() and group.strip() == group
                and group not in seen, "同一局须合并所有视角，且不能重复或跨集")
        seen.add(group)
        require(isinstance(game["at"], str), "缺少开局时间")
        try:
            stamp = datetime.fromisoformat(game["at"].replace("Z", "+00:00"))
        except ValueError:
            raise ValueError("开局时间无效") from None
        require(stamp.tzinfo is not None, "开局时间需要时区")
        require(isinstance(game["items"], list) and game["items"], "对局发言数组为空或无效")
        dated.append((stamp, game["items"]))
    require(dated, "缺少对局")
    return sorted(dated, key=lambda entry: entry[0])


# 直接调用运行端分词，避免两个 Unicode 数据库对兼容字符的处理不一致。
# 只有程序固定的代码经 --eval 传入。发言通过 stdin 作为 JSON 数据读取。
TOKENIZER = r"""
import { readFileSync } from 'node:fs';
import { speechKey, speechTokens } from './seat-text.mjs';
const { size, texts } = JSON.parse(readFileSync(0, 'utf8'));
const result = texts.map(text => {
  const tokens = speechTokens(text, size);
  return { canonical: speechKey(text, size), tokens: tokens.map(({c, target}) => target || c) };
});
process.stdout.write(JSON.stringify(result));
"""


def tokenize(texts, board_size, core=CORE):
    require(type(board_size) is int and board_size in (8, 12), "只支持 8 或 12 席")
    payload = json.dumps({"size": board_size, "texts": texts}, ensure_ascii=False).encode("utf8")
    child = subprocess.run(["node", "--input-type=module", "--eval", TOKENIZER],
                           cwd=core, input=payload, capture_output=True)
    require(child.returncode == 0, "分词失败，请检查 Node 与 core 目录")
    return json.loads(child.stdout)


def vote_scope(item):
    """旧标注将倾向与承诺合并。没有 annotated 的材料按旧口径处理。"""
    return item.get("voteScope", "commitment" if "annotated" in item else "mixed")


def validate_item(item, board_size):
    required = {"text", "lastWord", "seat", "labels"}
    allowed = required | {"annotated", "includesWolf", "includesGuard", "voteScope", "owners"}
    require(isinstance(item, dict) and required <= item.keys() <= allowed, "发言字段不完整或多余")

    def seat(n):
        return type(n) is int and 1 <= n <= board_size

    require(seat(item["seat"]) and isinstance(item["text"], str) and item["text"].strip(),
            "无效的发言者或原文")
    require(type(item["lastWord"]) is bool and type(item.get("includesWolf", False)) is bool,
            "遗言及狼身份覆盖标记应为布尔值")
    require(type(item.get("includesGuard", False)) is bool and
            (not item.get("includesGuard") or "GUARD" in roles_for(board_size)), "守卫声明覆盖标记无效")
    fields = item.get("annotated", LEGACY)
    require(isinstance(fields, list) and all(isinstance(k, str) for k in fields)
            and len(set(fields)) == len(fields), "监督范围不是无重复的字段数组")
    labels = item["labels"]
    require(isinstance(labels, dict) and labels.keys() <= set(fields) <= {"claim", *TARGETS},
            "标签超出监督范围")
    require("claim" not in labels or labels["claim"] in roles_for(board_size), "身份声明无效")
    require(labels.get("claim") != "WOLF" or item.get("includesWolf"), "狼身份声明缺少标注范围")
    require(labels.get("claim") != "GUARD" or item.get("includesGuard"), "守卫身份声明缺少标注范围")
    for key in TARGETS:
        values = labels.get(key, [])
        require(isinstance(values, list) and all(seat(n) for n in values)
                and len(set(values)) == len(values), "标注目标无效")
    owners = item.get("owners", [])
    require(isinstance(owners, list) and all(isinstance(p, list) and len(p) == 2
            and all(seat(n) for n in p) and p[0] != item["seat"]
            and p[1] in labels.get("reported", []) for p in owners)
            and len({tuple(p) for p in owners}) == len(owners), "转述来源无效")
    # 仅明确区分口径的监督才能更新本人定票。
    scope = vote_scope(item)
    require(scope in ("mixed", "commitment"), "未知的票向标注口径")
    if scope == "commitment":
        require(len(labels.get("vote", [])) + len(labels.get("lean", [])) <= 1,
                "本人定票和倾向只能有一个当前目标")
    else:
        require(len(labels.get("lean", [])) <= 1, "倾向只能有一个当前目标")
    return set(fields) - ({"vote"} if scope == "mixed" else set())


@dataclass
class Example:
    words: list
    targets: list
    labels: list
    mask: list
    # 混合口径的票意逐席标签与监督范围。只供序列模型的辅助任务使用。
    mixed: list
    mixed_mask: list


def example(item, fields, tokens, board_size):
    speaker, labels = item["seat"], item["labels"]
    targets = [c if type(c) is int else 0 for c in tokens]
    words = [(2 if t == speaker else 3) if t else c for c, t in zip(tokens, targets)]
    roles = roles_for(board_size)
    y = [int(labels.get("claim") == role) for role in roles]
    coverage = {"WOLF": item.get("includesWolf", False), "GUARD": item.get("includesGuard", False)}
    mask = [int("claim" in fields and coverage.get(r, True)) for r in roles]
    mentions = set(targets)
    opposites = {"good": "wolf", "wolf": "good", "suspect": "trust", "trust": "suspect"}
    for key in TARGETS:
        eligible = key in fields and not (item["lastWord"] and key in TARGETS[6:])
        for target in range(1, board_size + 1):
            valid = eligible and target in mentions and not (
                target == speaker and key in ("suspect", "trust"))
            # 同一发言对同一人的互斥立场或查验无法单独还原时，只屏蔽该对标签。
            if target in labels.get(key, []) and target in labels.get(opposites.get(key), []):
                valid = False
            y.append(int(valid and target in labels.get(key, [])))
            mask.append(int(valid))
    # 混合票意只说明本人想投谁，不能区分定票和倾向，所以与上面的定票标签分开存放。
    covered = (vote_scope(item) == "mixed" and "vote" in item.get("annotated", LEGACY)
               and not item["lastWord"])
    wanted = {*labels.get("vote", []), *labels.get("lean", [])}
    known = [int(covered and n in mentions) for n in range(1, board_size + 1)]
    mixed = [int(m and n in wanted) for n, m in enumerate(known, 1)]
    return Example(words, targets, y, mask, mixed, known)


def load_splits(train_path, validation_path, board_size, core=CORE, *, stats=None, mapper=None, mixed=False):
    """按实际开局时间保留最早出现的发言。训练和验证共用去重集合。

    只有混合票意的发言默认不加载。能用它训练辅助任务的模型传入 mixed=True。
    """
    require(type(board_size) is int and board_size in (8, 12), "只支持 8 或 12 席")
    seen, texts = set(), set()
    train = ordered_groups(read_groups(train_path), seen, board_size)
    validation = ordered_groups(read_groups(validation_path), seen, board_size)
    require(train[-1][0] < validation[0][0], "验证局必须全部晚于训练局")

    def collect(groups, split):
        duplicates = 0
        rows = [item for _, items in groups for item in items]
        result = []
        for start in range(0, len(rows), 1024):
            batch = rows[start:start+1024]
            fields = [validate_item(row, board_size) for row in batch]
            encoded = tokenize([row["text"] for row in batch], board_size, core)
            for row, active, data in zip(batch, fields, encoded, strict=True):
                key = data["canonical"]
                require(key and data["tokens"], "空发言")
                if key in texts:
                    duplicates += 1
                    continue
                texts.add(key)
                sample = example(row, active, data["tokens"], board_size)
                if any(sample.mask) or mixed and any(sample.mixed_mask):
                    result.append(mapper(row, sample) if mapper else sample)
        require(result, "去重后没有可用监督")
        if stats is not None:
            stats[split] = dict(groups=len(groups), rows=len(rows), duplicates=duplicates,
                                supervised=len(result))
        return result

    return collect(train, 'train'), collect(validation, 'validation')


def batchify(items, vocab):
    size = len(items)
    length = max(2, max(len(row.words) for row in items))
    x = torch.zeros(size, length, dtype=torch.long)
    targets = torch.zeros_like(x)
    for i, row in enumerate(items):
        x[i, :len(row.words)] = torch.tensor([c if type(c) is int else vocab.get(c, 1) for c in row.words])
        targets[i, :len(row.targets)] = torch.tensor(row.targets)
    y = torch.tensor([row.labels for row in items], dtype=torch.float32)
    mask = torch.tensor([row.mask for row in items], dtype=torch.float32)
    return x, targets, y, mask


class MeaningNet(nn.Module):
    def __init__(self, vocabulary, dim, board_size):
        super().__init__()
        self.board_size = board_size
        self.lookup = nn.Embedding(vocabulary, dim, padding_idx=0)
        self.layers = nn.ModuleList(nn.Sequential(
            nn.Conv1d(dim, dim, 3, padding=d, dilation=d, bias=False),
            nn.BatchNorm1d(dim), nn.ReLU()) for d in (1, 2, 4, 8, 16))
        self.role_count = len(roles_for(board_size))
        self.project = nn.Conv1d(dim, len(fields_for(board_size)), 1)
        nn.init.constant_(self.project.bias, -3.0)

    def forward(self, x, targets):
        valid = x.ne(0)[:, None]
        h = self.lookup(x).transpose(1, 2)
        h = F.dropout(h, 0.12, training=self.training)
        for layer in self.layers:
            h = (0.5 * h + layer(h)) * valid
        tokens = self.project(h).masked_fill(~valid, -1e4)
        roles = tokens[:, :self.role_count].amax(2)
        other = tokens[:, self.role_count:]
        seats = h.new_full((x.size(0), len(TARGETS), self.board_size + 1), -1e4)
        seats.scatter_reduce_(2, targets[:, None].expand_as(other), other, "amax")
        return torch.cat((roles, seats[:, :, 1:].flatten(1)), 1)


def encode(tensor):
    require(torch.isfinite(tensor).all() and tensor.abs().max() <= 64, "模型数值超出运行端范围")
    data = tensor.detach().cpu().contiguous().numpy().astype("<f4").tobytes()
    return base64.b64encode(data).decode("ascii")


def export(net, vocab, thresholds):
    fields = fields_for(net.board_size)
    require(len(thresholds) == len(fields) and all(
        v is None or (type(v) in (float, int) and abs(v) <= 64) for v in thresholds), "阈值无效")
    require(0 < len(vocab) <= 6144 and all(isinstance(c, str) and len(c) == 1 and vocab[c] == i
            for i, c in enumerate(vocab, SPECIAL)), "字表无效")
    require(net.lookup.num_embeddings == len(vocab) + SPECIAL and 8 <= net.lookup.embedding_dim <= 96
            and type(net.board_size) is int and net.board_size in (8, 12), "网络结构无效")
    params = []
    for convolution, norm, _ in net.layers:
        scale = norm.weight / torch.sqrt(norm.running_var + norm.eps)
        matrix = convolution.weight * scale[:, None, None]
        bias = norm.bias - norm.running_mean * scale
        params.append({"dilation": convolution.dilation[0],
                       "kernel": encode(matrix.permute(2, 1, 0)), "bias": encode(bias)})
    return {"format": "seat-cnn-v2" if net.board_size == 12 else "seat-cnn-v1",
            "boardSize": net.board_size, "dim": net.lookup.embedding_dim,
            "alphabet": list(vocab), "fields": fields, "threshold": thresholds,
            "embedding": encode(net.lookup.weight), "layers": params,
            "head": encode(net.project.weight[:, :, 0].T), "bias": encode(net.project.bias)}


def regions(board_size):
    pos = 0
    roles = roles_for(board_size)
    for key in fields_for(board_size):
        width = 1 if key in roles else board_size
        yield key, slice(pos, pos + width)
        pos += width


def support(batches, board_size):
    positives = torch.cat([(y * m).bool() for _, _, y, m in batches])
    return {key: int(positives[:, region].any(dim=1).sum())
            for key, region in regions(board_size)}


@torch.no_grad()
def validate(net, batches, enabled):
    net.eval()
    device = next(net.parameters()).device
    pred = torch.cat([net(x.to(device), t.to(device)).cpu() for x, t, _, _ in batches])
    require(torch.isfinite(pred).all(), "验证集得分非有限值")
    labels = torch.cat([y for _, _, y, _ in batches])
    mask = torch.cat([m for _, _, _, m in batches]).bool()
    thresholds, scores = [], {}
    for key, region in regions(net.board_size):
        if key not in enabled:
            thresholds.append(None)
            continue
        valid = mask[:, region]
        truth = labels[:, region][valid].bool()
        p = pred[:, region][valid]
        # 按类选 F0.7。全无命中时保留未知，不输出无证据的标签。
        cutoffs = torch.arange(4.0, -4.01, -0.25)
        selected = p[None] >= cutoffs[:, None]
        hits = (selected & truth).sum(1)
        score = 1.49 * hits / (0.49 * truth.sum() + selected.sum(1))
        best = int(score.argmax())
        thresholds.append(float(cutoffs[best]) if hits[best] else None)
        scores[key] = round(float(score[best]), 6)
    return sum(scores.values()) / len(enabled), scores, thresholds


def fit(train, validation, board_size, *, dim, epochs, seed, min_positives, stats):
    require(type(board_size) is int and board_size in (8, 12), "只支持 8 或 12 席")
    require(type(dim) is int and 8 <= dim <= 96, "维度须为 8 至 96")
    require(type(seed) is int and 0 <= seed < 2**63, "种子无效")
    require(all(type(n) is int and n > 0 for n in (epochs, min_positives)),
            "轮次和最低正例数必须是正整数")
    torch.set_num_threads(1)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    counts = Counter(c for row in train for c in row.words if type(c) is str)
    vocab = {c: i + SPECIAL for i, (c, _) in enumerate(counts.most_common(6144))}
    require(vocab, "训练集没有可用字符")
    net = MeaningNet(len(vocab) + SPECIAL, dim, board_size)
    raw = sorted(train, key=lambda row: len(row.words))
    batches = [batchify(raw[i:i+48], vocab) for i in range(0, len(raw), 48)]
    val_batches = [batchify(validation[i:i+64], vocab) for i in range(0, len(validation), 64)]
    train_counts = support(batches, board_size)
    val_counts = support(val_batches, board_size)
    fields = fields_for(board_size)
    enabled = {k for k in fields if min(train_counts[k], val_counts[k]) >= min_positives}
    require(enabled, "没有同时满足训练及验证正例数要求的类别")
    stats.update(trainer=TRAINER if board_size == 8 else "semantic-cnn-guard-1", boardSize=board_size, dim=dim, seed=seed, epochs=epochs,
                 minPositives=min_positives, trainPositives=train_counts, validationPositives=val_counts)
    optimizer = torch.optim.AdamW(net.parameters(), lr=0.004)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, epochs, eta_min=0.00035)
    weights = torch.tensor([5.0]*net.role_count + [p for p in
        (8., 8., 10., 12., 2., 3., 5., 6., 8., 5., 10., 12.) for _ in range(board_size)])
    boost = torch.tensor([1.0]*net.role_count + [p for p in
        (1., 1., 1., 1., .65, .8, 1., 3., 3., 3., 3., 3.) for _ in range(board_size)])
    best, model = -1, None
    for epoch in range(1, epochs + 1):
        net.train()
        rng.shuffle(batches)
        for x, targets, y, mask in batches:
            optimizer.zero_grad(set_to_none=True)
            logits = net(x, targets)
            loss = F.binary_cross_entropy_with_logits(logits, y, reduction="none", pos_weight=weights)
            value = (loss * mask * boost).sum() / mask.sum()
            require(torch.isfinite(value), "训练损失非有限值")
            value.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 3.0, error_if_nonfinite=True)
            optimizer.step()
        scheduler.step()
        score, details, thresholds = validate(net, val_batches, enabled)
        if score > best:
            best = score
            model = export(net, vocab, thresholds)
            stats.update(bestEpoch=epoch, calibrationF07=details,
                         disabled=[k for k, limit in zip(fields, thresholds, strict=True) if limit is None])
    require(any(t is not None for t in model["threshold"]), "验证集无有效命中")
    return model


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", required=True, type=Path)
    parser.add_argument("--validation", required=True, type=Path)
    parser.add_argument("--board-size", type=int, choices=(8, 12), required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--core", type=Path, default=CORE)
    parser.add_argument("--epochs", type=int, default=20)
    parser.add_argument("--seed", type=int, default=181)
    parser.add_argument("--dim", type=int, default=40)
    parser.add_argument("--min-positives", type=int, default=10,
                        help="每类在两个集合中各自至少需要的有效正例发言数")
    args = parser.parse_args()
    stats = {}
    require(not args.output.exists(), "请为导出模型指定新文件")
    train, validation = load_splits(args.train, args.validation, args.board_size, args.core, stats=stats)
    model = fit(train, validation, args.board_size, dim=args.dim, epochs=args.epochs,
                seed=args.seed, min_positives=args.min_positives, stats=stats)
    data = json.dumps(model, allow_nan=False, separators=(",", ":"), ensure_ascii=False).encode("utf8")
    with args.output.open("xb") as output:
        output.write(data)
    stats["sha256"] = hashlib.sha256(data).hexdigest()
    print(json.dumps(stats, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("请核对本地输入、输出文件和 UTF-8 JSON 编码") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
