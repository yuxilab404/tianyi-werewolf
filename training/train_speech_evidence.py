"""用已下载的中文 BERT 比较发言分类、狼队后验及同局排序。只按验证 Brier 选轮。"""

import argparse
from contextlib import nullcontext
from hashlib import sha256
import json
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import random

import numpy as np
import torch
from torch import nn

from behavior_inputs import require
from team_data import read_games, split_games
from team_loss import Game, training_loss

SCALES = (0., .25, .4, .5, .7, .85, 1., 1.25, 1.5)
MAXLEN = 256


def sample_digest(rows):
    return sha256(json.dumps(rows, separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def check_vocab(encoder, config, examples):
    raw = (encoder / "vocab.txt").read_bytes()
    # 保留词表内的特殊空白词元，与运行时只按换行符拆分的行为一致。
    vocab = raw.decode("utf-8").removesuffix("\n").split("\n")
    ids = {word: index for index, word in enumerate(vocab)}
    require(len(vocab) == config.vocab_size and ids.get("[PAD]") == config.pad_token_id == 0 and
            all(word in ids for word in ("[CLS]", "[SEP]", "[MASK]", "[UNK]")) and
            config.max_position_embeddings >= MAXLEN and len(raw) <= 2 * 1024 * 1024 and
            all(w[0] == ids["[CLS]"] and w[-1] == ids["[SEP]"] and max(w) < len(vocab) and
                len(w) <= MAXLEN for g in examples for w in g[1]), "底座、词表和词元不匹配")
    return raw


def sampling_prior(train, repeat):
    counts = [(sum(g[2]), len(g[2]), repeat if g[0] == 12 else 1) for g in train]
    return sum(positive * k for positive, _, k in counts) / sum(n * k for _, n, k in counts)


class Head(nn.Module):
    def __init__(self, encoder, attention="sdpa"):
        super().__init__()
        os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
        from transformers import BertModel
        self.enc = BertModel.from_pretrained(str(encoder), local_files_only=True,
                                             attn_implementation=attention, weights_only=True)
        self.drop = nn.Dropout(.1)
        self.out = nn.Linear(self.enc.config.hidden_size, 1)

    def forward(self, ids, attention):
        hidden = self.enc(input_ids=ids, attention_mask=attention).last_hidden_state[:, 0]
        return self.out(self.drop(hidden)).squeeze(-1)


def pack_games(games, limit):
    """一局的发言可以分桶算分，同一局的视角必须在同一步反传。"""
    group, used = [], 0
    for game in games:
        if group and used + len(game.words) > limit:
            yield group
            group, used = [], 0
        group.append(game)
        used += len(game.words)
    if group:
        yield group


def mask_words(ids, attention, mask_id, probability=.06):
    # 中文底座的保留词元截至 [MASK]。不改变填充、特殊符号和原始训练记录。
    hidden = (torch.rand(ids.shape, device=ids.device) < probability) & (ids > mask_id) & attention.bool()
    return ids.masked_fill(hidden, mask_id)


def score_batch(batch, model, device, limit, mask_id=None):
    words = [ids for g in batch for ids in g.words]
    order = sorted(range(len(words)), key=lambda i: len(words[i]))
    outputs = []
    start = 0
    use_cuda = device.type == "cuda"
    dtype = torch.bfloat16 if use_cuda and torch.cuda.is_bf16_supported() else torch.float16
    with torch.autocast("cuda", dtype=dtype) if use_cuda else nullcontext():
        while start < len(order):
            end = start + 1
            while end < len(order) and (end + 1 - start) * padded(len(words[order[end]])) <= limit:
                end += 1
            width = padded(len(words[order[end - 1]]))
            ids = np.zeros((end - start, width), dtype=np.int64)
            mask = np.zeros_like(ids)
            for i, index in enumerate(order[start:end]):
                row = words[index]
                ids[i, :len(row)] = row
                mask[i, :len(row)] = 1
            tokens = torch.as_tensor(ids, device=device)
            attention = torch.as_tensor(mask, device=device)
            if model.training and mask_id is not None:
                tokens = mask_words(tokens, attention, mask_id)
            outputs.append(model(tokens, attention))
            start = end
    restore = torch.as_tensor(np.argsort(order), device=device)
    return torch.cat(outputs).index_select(0, restore).float().split([len(g.words) for g in batch])


def padded(length):
    return ((length + 7) // 8) * 8


def select_scale(rows):
    # 按视角内实际参与评分的席次汇总。在 float32 中相除，七位小数平局留前。
    totals = torch.stack(rows).sum(0).cpu().numpy()
    require(np.isfinite(totals).all() and (totals[:, 4] > 0).all(), "验证分数无效")
    candidates = [dict(scale=a, brier=round(float(brier / count), 7), nll=round(float(nll / count), 7),
                       low=int(low), high=int(high), count=int(count))
                  for a, (brier, nll, low, high, count) in zip(SCALES, totals, strict=True)]
    return min(candidates, key=lambda row: row["brier"])


@torch.inference_mode()
def measure(games, model, device):
    model.eval()
    scales = torch.tensor(SCALES, device=device)
    boards = {}
    for game in games:
        boards.setdefault(game.size, []).append(game)
    report = {}
    for n, group in boards.items():
        rows = []
        for batch in pack_games(group, 128):
            for game, raw in zip(batch, score_batch(batch, model, device, 6144), strict=True):
                rows.append(game.measure(raw, scales))
        report[n] = select_scale(rows)
    return report


def learning_rate_multiplier(i, steps):
    # LambdaLR 初始化即询问第 0 步，和多轮微调的线性预热、衰减约定一致。
    # 一次更新的微型实验没有预热窗口，直接使用完整学习率。
    if steps == 1:
        return 1. if i == 0 else 0.
    warm = math.ceil(.1 * steps)
    return i / warm if i < warm else max(0., (steps - i) / (steps - warm))


def fit(train, valid, model, device, args, save):
    params = [{"params": [p for name, p in model.named_parameters()
                          if ("bias" in name or "LayerNorm" in name) == skip],
               "weight_decay": 0. if skip else .01} for skip in (False, True)]
    opt = torch.optim.AdamW(params, lr=2e-5, fused=device.type == "cuda")
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda" and not torch.cuda.is_bf16_supported())
    pool = [g for g in train if g.size == 8] + [g for g in train if g.size == 12] * args.repeat_twelve
    plan = []
    for _ in range(args.epochs):
        order = pool.copy()
        random.shuffle(order)
        plan.append(list(pack_games(order, 32)))
    steps = sum(map(len, plan))
    schedule = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: learning_rate_multiplier(i, steps))
    best = math.inf
    for epoch, sequence in enumerate(plan, 1):
        model.train()
        for batch in sequence:
            opt.zero_grad(set_to_none=True)
            outputs = score_batch(batch, model, device, 3072, args.mask_id if args.method == "pair" else None)
            loss = training_loss(batch, outputs, args.method)
            if not torch.isfinite(loss).item():
                raise ValueError("训练损失无效")
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            nn.utils.clip_grad_norm_(model.parameters(), 1.)
            scaler.step(opt)
            scaler.update()
            schedule.step()
        metrics = measure(valid, model, device)
        score = metrics[args.select]["brier"]
        if score < best:
            best = score
            save(epoch, metrics)
        print(json.dumps(dict(epoch=epoch, metrics=metrics)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train", type=Path, nargs="+", required=True)
    parser.add_argument("--validation", type=Path, nargs="+", required=True)
    parser.add_argument("--encoder", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--method", choices=["bce", "team", "pair"], required=True)
    parser.add_argument("--device", choices=["cpu", "cuda", "mps"], default="cpu")
    parser.add_argument("--seed", type=int, default=4711)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--repeat-twelve", type=int, default=3)
    parser.add_argument("--select", type=int, choices=[8, 12], default=12)
    args = parser.parse_args()
    require(args.repeat_twelve > 0 and args.epochs > 0 and not args.output.exists(), "轮数无效或输出已存在")
    device = torch.device(args.device)
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    train, valid = split_games(*[[g for p in paths for g in read_games(p)]
                                for paths in (args.train, args.validation)])
    require(any(g[0] == args.select for g in valid), "缺少选轮板型")
    model = Head(args.encoder).to(device)
    vocab = check_vocab(args.encoder, model.enc.config, train + valid)
    if args.method == "pair":
        ids = {word: i for i, word in enumerate(vocab.decode("utf-8").split("\n"))}
        args.mask_id = ids["[MASK]"]
        require(all(ids[key] < args.mask_id for key in ("[PAD]", "[UNK]", "[CLS]", "[SEP]")),
                "成对排序要求特殊词元排在掩码之前")
    config_hash = sha256((args.encoder / "config.json").read_bytes()).hexdigest()
    prior = sampling_prior(train, args.repeat_twelve)
    validation = sample_digest(valid)

    def save(epoch, metrics):
        checkpoint = dict(state=model.state_dict(), epoch=epoch, metrics=metrics, method=args.method,
                          seed=args.seed, vocab=sha256(vocab).hexdigest(), validation=validation,
                          config=config_hash, prior=prior)
        with TemporaryDirectory(dir=args.output.parent) as folder:
            pending = Path(folder) / "checkpoint.pt"
            torch.save(checkpoint, pending)
            pending.replace(args.output)

    fit([Game(row, device) for row in train], [Game(row, device) for row in valid], model, device, args, save)


if __name__ == "__main__":
    main()
