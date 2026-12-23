"""按单一板型训练双向 LSTM，导出带身份通道布局和网络尺寸的本地权重。"""

import argparse
from collections import Counter, defaultdict
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import random

import torch
from torch import nn
import torch.nn.functional as F

import train_semantic as base
from train_semantic import require


SPECIAL = {2: "<me>", 3: "<seat>"}
# v1 和 v2 的固定尺寸。其他尺寸按 v3 导出，上限与运行端一致。
ORIGINAL = dict(token=40, pair=16, hidden=64, project=96, layers=1)
LIMITS = dict(token=128, pair=64, hidden=256, project=256, layers=2)


def fields_for(size):
    return [*base.fields_for(size), "weak_vote"]


def symbols(row):
    return [SPECIAL.get(v, v) for v in row.words]


def vocabulary(train):
    chars, pairs = Counter(), Counter()
    for row in train:
        words = symbols(row)
        chars.update(words)
        pairs.update(zip(words, words[1:]))
    alphabet = [*SPECIAL.values(), *(c for c, n in chars.items() if n >= 2 and len(c) == 1)]
    # 0 留给补齐，1 留给未知字或字对。私有模型只保留两列词表符号，不拼接原文。
    tokens = {c: i for i, c in enumerate(alphabet, 2)}
    kept = [p for p, n in pairs.items() if n >= 6 and all(c in tokens for c in p)]
    require(0 < len(kept) <= 262144 and len(tokens) <= 65536,
            "需要出现至少六次的相邻字对，且词表必须符合运行端范围")
    return tokens, {p: i for i, p in enumerate(kept, 2)}


def supervision(rows, board_size):
    """逐段返回各通道的标签与监督范围，最后一组通道是辅助任务。"""
    y = torch.tensor([r.labels for r in rows], dtype=torch.float32)
    mask = torch.tensor([r.mask for r in rows], dtype=torch.float32)
    # 辅助任务判断本人想投谁，不分定票和倾向。两者都有监督时取并集，否则用混合口径的旧标注。
    # 旧标注只更新辅助头和共享层，不更新定票头与倾向头。
    regions = dict(base.regions(board_size))
    a, b = regions["vote"], regions["lean"]
    mixed = torch.tensor([r.mixed for r in rows], dtype=torch.float32)
    weak = torch.maximum(torch.maximum(y[:, a], y[:, b]), mixed)
    known = torch.maximum(mask[:, a] * mask[:, b],
                          torch.tensor([r.mixed_mask for r in rows], dtype=torch.float32))
    return torch.cat([y, weak], 1), torch.cat([mask, known], 1)


def channel_weights(board_size, device):
    """正例权重和各通道在损失中的比重，顺序与输出通道一致。"""
    def expand(roles, targets):
        return torch.tensor([*roles, *(p for p in targets for _ in range(board_size))],
                            dtype=torch.float32, device=device)

    roles = base.roles_for(board_size)
    role_weights = {"VILLAGER": 2, "SEER": 3, "WITCH": 3, "HUNTER": 4, "WOLF": 5, "GUARD": 4}
    return (expand([role_weights[r] for r in roles], [3, 3, 3, 5, 2, 2, 3, 4, 5, 3, 5, 4, 2]),
            expand([1] * len(roles), [1, 1, 1, 1, .85, .85, 1.6, 1.5, 1.5, 1.25, 1.5, 1, .5]))


def batches(rows, vocab, board_size):
    tokens, pairs = vocab
    # 反向 LSTM 也会经过右侧补齐，逐段固定宽度后再分批。
    groups = defaultdict(list)
    for row in rows:
        groups[32 * math.ceil(len(row.words) / 32)].append(row)
    for width, group in groups.items():
        for first in range(0, len(group), 64):
            part = group[first:first+64]
            ids = torch.zeros((len(part), width, 2), dtype=torch.long)
            seats = torch.zeros((len(part), width), dtype=torch.long)
            for i, row in enumerate(part):
                words = symbols(row)
                n = len(words)
                ids[i, :n, 0] = torch.tensor([tokens.get(w, 1) for w in words])
                ids[i, :n, 1] = torch.tensor([pairs.get(p, 1) for p in zip(words, words[1:])] + [1])
                seats[i, :n] = torch.tensor(row.targets)
            yield ids, seats, *supervision(part, board_size)


class SequenceNet(nn.Module):
    def __init__(self, vocab, board_size, sizes=None):
        super().__init__()
        self.sizes = {**ORIGINAL, **(sizes or {})}
        require(self.sizes.keys() == LIMITS.keys() and all(
            type(n) is int and 0 < n <= LIMITS[k] for k, n in self.sizes.items()), "网络尺寸无效")
        token, pair, hidden, project, layers = (self.sizes[k] for k in LIMITS)
        self.board_size = board_size
        self.token = nn.Embedding(len(vocab[0]) + 2, token, padding_idx=0)
        self.pair = nn.Embedding(len(vocab[1]) + 2, pair, padding_idx=0)
        self.rnn = nn.LSTM(token + 2 * pair, hidden, num_layers=layers, bidirectional=True, batch_first=True,
                           dropout=.15 if layers > 1 else 0)
        self.project = nn.Linear(2 * hidden, project)
        self.role_count = len(base.roles_for(board_size))
        self.head = nn.Linear(project, len(fields_for(board_size)))
        nn.init.constant_(self.head.bias, -2.)

    def logits(self, ids):
        words, right = self.token(ids[:, :, 0]), self.pair(ids[:, :, 1])
        left = F.pad(right[:, :-1], (0, 0, 1, 0))
        features = torch.cat([words, left, right], 2)
        hidden, _ = self.rnn(F.dropout(features, .2, self.training))
        return self.head(F.dropout(F.gelu(self.project(hidden)), .15, self.training))

    def forward(self, ids, seats):
        values = self.logits(ids)
        n = self.role_count
        roles = values[:, :, :n].masked_fill(ids[:, :, :1] == 0, -1e4).amax(1)
        mentions = values[:, :, n:]
        scores = values.new_full((len(ids), self.board_size + 1, mentions.size(2)), -1e4)
        scores.scatter_reduce_(1, seats.unsqueeze(-1).expand_as(mentions), mentions, "amax")
        return torch.cat([roles, scores[:, 1:].transpose(1, 2).flatten(1)], 1)


def export(net, vocab, limits):
    tokens, pairs = vocab
    require(len(limits) == len(base.fields_for(net.board_size)) and all(
        c is None or (math.isfinite(c) and -4 <= c <= 4) for c in limits), "分类阈值无效")
    require(type(net.board_size) is int and net.board_size in (8, 12), "模型人数无效")
    require(all(v == i for table in vocab for i, v in enumerate(table.values(), 2)),
            "词表索引不连续")
    require(all(c in SPECIAL.values() or len(c) == 1 for c in tokens)
            and all(a in tokens and b in tokens for a, b in pairs), "词表符号无效")
    require(len(tokens) + 2 == net.token.num_embeddings and len(pairs) + 2 == net.pair.num_embeddings,
            "权重与词表形状不一致")

    params = net.rnn.state_dict()
    token, pair = net.sizes["token"], net.sizes["pair"]

    def direction(layer, suffix):
        name = f"l{layer}{suffix}"
        weights = params["weight_ih_" + name]
        common = dict(hidden=base.encode(params["weight_hh_" + name]),
                      bias=base.encode(params["bias_ih_" + name] + params["bias_hh_" + name]))
        if layer:
            return dict(input=base.encode(weights), **common)
        return dict(word=base.encode(weights[:, :token]), left=base.encode(weights[:, token:token+pair]),
                    right=base.encode(weights[:, token+pair:]), **common)

    # 运行端使用 sigmoid 强度。辅助通道不输出候选。
    thresholds = [None if c is None else 1 / (1 + math.exp(-c)) for c in limits]
    version = dict(format="seat-bilstm-v2" if net.board_size == 12 else "seat-bilstm-v1")
    if net.sizes != ORIGINAL:
        version = dict(format="seat-bilstm-v3", sizes=net.sizes, upper=[
            dict(forward=direction(n, ""), backward=direction(n, "_reverse")) for n in range(1, net.sizes["layers"])])
    return dict(**version, boardSize=net.board_size, fields=fields_for(net.board_size),
                threshold=[*thresholds, None], tokens=list(tokens), bigrams=list(pairs),
                tokenWeights=base.encode(net.token.weight), pairWeights=base.encode(net.pair.weight),
                forward=direction(0, ""), backward=direction(0, "_reverse"),
                projection=base.encode(net.project.weight), projectionBias=base.encode(net.project.bias),
                head=base.encode(net.head.weight), headBias=base.encode(net.head.bias))


def exclusive_claim_loss(logits, labels, mask):
    """同一段选一个身份或没有声明。未核对的身份不参与归一化。"""
    require(not (labels * (1 - mask)).any() and labels.sum(1).max() <= 1, "身份标注与覆盖范围冲突")
    scores = logits.masked_fill(~mask.bool(), -1e4)
    absent = 1 - labels.sum(1, keepdim=True)
    gold = torch.cat([absent, labels], 1).argmax(1)
    return F.cross_entropy(F.pad(scores, (1, 0)), gold, reduction="sum")


def fit(train, validation, board_size, *, epochs, seed, min_positives, stats, claim_loss="binary",
        device="cpu", sizes=None):
    require(claim_loss in ("binary", "exclusive"), "未知的身份损失")
    require(type(board_size) is int and board_size in (8, 12), "只支持 8 或 12 席")
    require(type(seed) is int and 0 <= seed < 2**63, "种子无效")
    require(all(type(x) is int and x > 0 for x in (epochs, min_positives)), "轮次和最低正例数应为正整数")
    torch.set_num_threads(2)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    vocab = vocabulary(train)
    net = SequenceNet(vocab, board_size, sizes).to(device)
    training = list(batches(train, vocab, board_size))
    valid = list(batches(validation, vocab, board_size))
    seen = base.support(training, board_size)
    held = base.support(valid, board_size)
    enabled = {k for k in base.fields_for(board_size) if min(seen[k], held[k]) >= min_positives}
    require(enabled, "没有同时满足训练与验证正例数要求的类别")
    stats.update(trainer="semantic-bilstm-1" if board_size == 8 else "semantic-bilstm-guard-1",
                 boardSize=board_size, sizes=net.sizes, seed=seed, epochs=epochs, claimLoss=claim_loss,
                 minPositives=min_positives, trainPositives=seen, validationPositives=held, device=device,
                 mixedVotePositives=[int(sum(any(r.mixed) for r in rows)) for rows in (train, validation)])
    optimizer = torch.optim.AdamW(net.parameters(), lr=.006, weight_decay=.02)
    scheduler = torch.optim.lr_scheduler.MultiStepLR(optimizer, [6, 9, 11], gamma=.5)

    positive, importance = channel_weights(board_size, device)
    best = -1
    for epoch in range(1, epochs + 1):
        net.train()
        rng.shuffle(training)
        for batch in training:
            ids, seats, labels, mask = (t.to(device) for t in batch)
            optimizer.zero_grad(set_to_none=True)
            scores = net(ids, seats)
            # 默认按标签独立训练。互斥对照只改变身份部分，逐席目标仍可同时为真。
            offset = net.role_count if claim_loss == "exclusive" else 0
            losses = F.binary_cross_entropy_with_logits(scores[:, offset:], labels[:, offset:],
                                                        pos_weight=positive[offset:], reduction="none")
            loss = (losses * mask[:, offset:] * importance[offset:]).sum()
            if offset:
                loss = loss + exclusive_claim_loss(scores[:, :offset], labels[:, :offset], mask[:, :offset])
            loss = loss / len(ids)
            require(torch.isfinite(loss), "训练损失非有限值")
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 3, error_if_nonfinite=True)
            optimizer.step()
        scheduler.step()
        score, metrics, cutoffs = base.validate(net, valid, enabled)
        if score > best:
            best, selected, limits = score, deepcopy(net), cutoffs
            stats.update(bestEpoch=epoch, calibrationF07=metrics, disabled=[
                k for k, c in zip(fields_for(board_size), [*cutoffs, None], strict=True) if c is None])
    require(best > 0, "验证集无有效命中")
    return selected, vocab, limits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, required=True)
    parser.add_argument("--validation", type=Path, required=True)
    parser.add_argument("--board-size", type=int, choices=(8, 12), required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--core", type=Path, default=base.CORE)
    parser.add_argument("--seed", type=int, default=426)
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--min-positives", type=int, default=10)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu", help="cuda 只加速训练，不保证逐位复现")
    for key in ("hidden", "project", "layers"):
        parser.add_argument("--" + key, type=int, default=ORIGINAL[key])
    parser.add_argument("--claim-loss", choices=("binary", "exclusive"), default="binary")
    args = parser.parse_args()
    require(not args.output.exists(), "请指定新的输出文件")
    require(args.device == "cpu" or torch.cuda.is_available(), "没有可用的 CUDA 显卡")
    stats = {}
    train, validation = base.load_splits(args.train, args.validation, args.board_size, args.core, stats=stats,
                                         mixed=True)
    frozen = fit(train, validation, args.board_size, epochs=args.epochs, seed=args.seed,
                 min_positives=args.min_positives, stats=stats, claim_loss=args.claim_loss, device=args.device,
                 sizes={k: getattr(args, k) for k in ("hidden", "project", "layers")})
    payload = json.dumps(export(*frozen), allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
    with args.output.open("xb") as stream:
        stream.write(payload)
    stats["sha256"] = hashlib.sha256(payload).hexdigest()
    print(json.dumps(stats, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("请核对本地输入、输出文件和 UTF-8 JSON 编码") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
