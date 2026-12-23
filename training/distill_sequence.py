"""用本地中文编码器给训练发言打软标签，再训练可在 CPU 上运行的序列模型。

teach 微调编码器并写出软标签，learn 用它训练学生并导出权重。两步都只读本地文件。
"""

import argparse
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import random
import re
import time

import torch
from torch import nn
import torch.nn.functional as F

import train_semantic as base
import train_sequence as seq
from train_semantic import require


LIVE = -1e3  # 低于此值表示该席没有在原文中出现，不参与软标签
WINDOW = 510  # 编码器的位置上限减去首尾标记，更长的部分只由学生阅读


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def items_of(path, board_size):
    """按时间返回（对局序号，发言）。与 load_splits 保留最早一段的次序一致。"""
    groups = base.ordered_groups(base.read_groups(path), set(), board_size)
    return [(n, item) for n, (_, items) in enumerate(groups) for item in items]


def row_key(item):
    return json.dumps(item, sort_keys=True, ensure_ascii=False)


def load(args, stats):
    games = {}
    for game, item in items_of(args.train, args.board_size):
        games.setdefault(row_key(item), game)

    def tag(row, sample):
        sample.game = games.get(row_key(row))
        return sample

    return base.load_splits(args.train, args.validation, args.board_size, args.core, stats=stats, mapper=tag,
                            mixed=True)


def folds(games, count, seed):
    """整局分折。同一局的发言不会同时出现在一位老师的训练和打分两侧。"""
    names = sorted(set(games))
    require(2 <= count <= len(names), "折数须在 2 和训练局数之间")
    random.Random(seed).shuffle(names)
    return {game: i % count for i, game in enumerate(names)}


def recombine(items, count, seed, limit=240):
    """只从训练局取句子，按同一发言席位裁剪、打乱并重组。结果没有人工标注。"""
    rng = random.Random(seed)
    pool = {}
    for item in items:
        sentences = [s for s in re.findall(r"[^。！？!?；;\n]+[。！？!?；;\n]*", item["text"]) if s.strip()]
        if sentences and not item["lastWord"]:
            pool.setdefault(item["seat"], []).append(sentences)
    seats, seen, out = sorted(pool), {item["text"] for item in items}, []
    # 语料太小时凑不满，限制尝试次数，实际数量写入统计。
    for _ in range(20 * count if seats else 0):
        if len(out) == count:
            break
        seat, parts = rng.choice(seats), []
        for _ in range(rng.choice([1, 2, 2, 3])):
            source = rng.choice(pool[seat])
            start = rng.randrange(len(source))
            parts += source[start:start + rng.randint(1, 4)]
        if rng.random() < .3:
            rng.shuffle(parts)
        text = "".join(parts)
        if rng.random() < .35:
            text = "".join(c for c in re.findall(r"[^，,。！？!?；;\n]+[，,。！？!?；;\n]*", text) if rng.random() > .2)
        text = text[:limit]
        if len(text) >= 12 and text not in seen:
            seen.add(text)
            out.append(dict(seat=seat, text=text, lastWord=False))
    return out


def unlabelled(items, board_size, core):
    """没有标注的发言，监督范围为空。没有提到任何席位的段落不带信息，直接去掉。"""
    kept, rows = [], []
    for start in range(0, len(items), 1024):
        part = items[start:start+1024]
        for item, data in zip(part, base.tokenize([i["text"] for i in part], board_size, core), strict=True):
            row = base.example({**item, "labels": {}, "annotated": []}, set(), data["tokens"], board_size)
            if any(row.targets):
                kept.append(item)
                rows.append(row)
    return kept, rows


class Teacher(seq.SequenceNet):
    """复用学生的取分方式，只把字符表示换成预训练编码器。"""

    def __init__(self, path, board_size):
        nn.Module.__init__(self)
        from transformers import BertModel
        self.encoder = BertModel.from_pretrained(path, add_pooling_layer=False, local_files_only=True)
        self.board_size, self.role_count = board_size, len(base.roles_for(board_size))
        self.head = nn.Linear(self.encoder.config.hidden_size, len(seq.fields_for(board_size)))
        nn.init.normal_(self.head.weight, std=.015)
        nn.init.constant_(self.head.bias, -2.5)

    def logits(self, ids):
        words = ids[:, :, 0]
        hidden = self.encoder(input_ids=words, attention_mask=words.ne(0).long(),
                              token_type_ids=ids[:, :, 1], return_dict=False)[0]
        return self.head(F.dropout(hidden, .12, self.training)).float()


def reader(path, board_size):
    """返回把一批发言转成编码器输入的函数。本人席号用第二种片段标记区分。"""
    words = {w: i for i, w in enumerate((Path(path) / "vocab.txt").read_text(encoding="utf8").splitlines())}
    require(words.get("[PAD]") == 0 and {"[UNK]", "[CLS]", "[SEP]"} <= words.keys() and
            all(str(n) in words for n in range(1, board_size + 1)), "编码器词表不适用")

    def convert(row):
        out = []
        for word, target in zip(row.words[:WINDOW], row.targets):
            symbol = str(target) if target else word.lower()
            out.append((words.get(symbol, words["[UNK]"]), int(word == 2), target))
        return [(words["[CLS]"], 0, 0), *out, (words["[SEP]"], 0, 0)]

    def collate(rows):
        encoded = [convert(r) for r in rows]
        width = max(map(len, encoded))
        data = torch.tensor([e + [(0, 0, 0)] * (width - len(e)) for e in encoded])
        return data[:, :, :2], data[:, :, 2]

    return collate


def by_length(rows, size):
    order = sorted(range(len(rows)), key=lambda i: -len(rows[i].words))
    return [order[i:i+size] for i in range(0, len(order), size)]


def autocast(device):
    return torch.autocast("cuda", torch.bfloat16, enabled=device == "cuda")


def tune(rows, args, seed, collate):
    torch.manual_seed(seed)
    rng = random.Random(seed)
    net = Teacher(args.encoder, args.board_size).to(args.device)
    positive, importance = seq.channel_weights(args.board_size, args.device)
    head = [p for name, p in net.named_parameters() if not name.startswith("encoder.")]
    optimizer = torch.optim.AdamW([{"params": net.encoder.parameters(), "lr": 2.5e-5},
                                   {"params": head, "lr": 6e-4}], weight_decay=.01)
    plan = by_length(rows, args.batch)
    steps = args.epochs * len(plan)
    warm = max(1, int(.08 * steps))
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda i: max(.03, min((i + 1) / warm, (steps - i) / max(1, steps - warm))))
    for _ in range(args.epochs):
        net.train()
        rng.shuffle(plan)
        for part in plan:
            batch = [rows[i] for i in part]
            ids, seats = collate(batch)
            y, mask = (t.to(args.device) for t in seq.supervision(batch, args.board_size))
            with autocast(args.device):
                scores = net(ids.to(args.device), seats.to(args.device))
            loss = F.binary_cross_entropy_with_logits(scores, y, pos_weight=positive, reduction="none")
            loss = (loss * mask * importance).sum() / mask.sum().clamp_min(1)
            require(torch.isfinite(loss), "训练损失非有限值")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1, error_if_nonfinite=True)
            optimizer.step()
            scheduler.step()
    return net


@torch.inference_mode()
def score(net, rows, args, collate):
    net.eval()
    width = sum(1 if k in base.roles_for(args.board_size) else args.board_size
                for k in seq.fields_for(args.board_size))
    out = torch.empty(len(rows), width)
    for part in by_length(rows, 3 * args.batch):
        ids, seats = collate([rows[i] for i in part])
        with autocast(args.device):
            values = net(ids.to(args.device), seats.to(args.device))
        out[part] = values.cpu()
    require(torch.isfinite(out).all(), "老师打分非有限值")
    return out


def teach(args):
    start, stats = time.time(), {}
    train, _ = load(args, stats)
    require(all(r.game is not None for r in train), "训练发言未能对应到对局")
    collate = reader(args.encoder, args.board_size)
    fold = folds([r.game for r in train], args.folds, args.seed)
    own = None
    for k in range(args.folds):
        net = tune([r for r in train if fold[r.game] != k], args, args.seed + k, collate)
        held = [i for i, r in enumerate(train) if fold[r.game] == k]
        values = score(net, [train[i] for i in held], args, collate)
        own = torch.full((len(train), values.shape[1]), float("nan")) if own is None else own
        own[held] = values
        del net
        print(json.dumps(dict(fold=k + 1, seconds=round(time.time() - start))), flush=True)
    require(torch.isfinite(own).all(), "折外打分不完整")
    items = recombine([item for _, item in items_of(args.train, args.board_size)], args.extra, args.seed)
    items, rows = unlabelled(items, args.board_size, args.core)
    q, live = torch.sigmoid(own), own > LIVE
    if rows:
        total = 0
        for k in range(args.full):
            net = tune(train, args, args.seed + args.folds + k, collate)
            values = score(net, rows, args, collate)
            total = total + torch.sigmoid(values) / args.full
            del net
            print(json.dumps(dict(full=k + 1, seconds=round(time.time() - start))), flush=True)
        q, live = torch.cat([q, total]), torch.cat([live, values > LIVE])
    # 训练集中正例太少的通道，老师没有学到东西，不让学生模仿。
    y, mask = seq.supervision(train, args.board_size)
    learned = torch.zeros(y.shape[1], dtype=torch.bool)
    regions = [*base.regions(args.board_size), ("weak_vote", slice(y.shape[1] - args.board_size, y.shape[1]))]
    skipped = []
    for key, region in regions:
        enough = int((y * mask)[:, region].any(1).sum()) >= args.min_positives
        learned[region] = enough
        if not enough:
            skipped.append(key)
    with args.output.open("xb") as output:
        args.output.chmod(0o600)
        torch.save(dict(train=digest(args.train), validation=digest(args.validation), boardSize=args.board_size,
                        items=items, q=q.half(), live=live, learned=learned), output)
    print(json.dumps(dict(**stats, extra=len(items), notLearned=skipped, seed=args.seed,
                          seconds=round(time.time() - start)), allow_nan=False))


def packed(rows, vocab, board_size, device, soft):
    """按宽度合并成大张量。软标签与同一段发言保持对应，用紧凑类型以便整体放入显存。"""
    groups = {}
    for i, row in enumerate(rows):
        groups.setdefault(math.ceil(len(row.words) / 32), []).append(i)
    out = []
    for index in groups.values():
        ids, seats, y, mask = (torch.cat(t) for t in zip(*seq.batches([rows[i] for i in index], vocab, board_size)))
        data = [ids.int(), seats.to(torch.int8), y.to(torch.uint8), mask.to(torch.uint8)]
        out.append([t.to(device) for t in [*data, *(t[index] for t in soft)]])
    return out


def fit(train, validation, extra, soft, learned, board_size, *, epochs, seed, min_positives, sizes, device, stats,
        rate=.003, repeat=1):
    torch.set_num_threads(4)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    vocab = seq.vocabulary(train)
    net = seq.SequenceNet(vocab, board_size, sizes).to(device)
    average = deepcopy(net)
    # 有人工标注的发言远少于重组文本，按次数重复以免被淹没。
    order = [*range(len(train))] * repeat + [*range(len(train), len(train) + len(extra))]
    rows = train + extra
    data = packed([rows[i] for i in order], vocab, board_size, device, [t[order] for t in soft])
    valid = list(seq.batches(validation, vocab, board_size))
    seen = base.support(seq.batches(train, vocab, board_size), board_size)
    held = base.support(valid, board_size)
    enabled = {k for k in base.fields_for(board_size) if min(seen[k], held[k]) >= min_positives}
    require(enabled, "没有同时满足训练与验证正例数要求的类别")
    positive, importance = seq.channel_weights(board_size, device)
    learned = learned.to(device)
    # 长发言减小批次，避免显存随宽度增长。
    sizes_by_group = [max(8, min(128, 40960 // d[0].shape[1])) for d in data]
    plan = [(g, i) for g, d in enumerate(data) for i in range(0, len(d[0]), sizes_by_group[g])]
    steps, step, best = epochs * len(plan), 0, -1
    optimizer = torch.optim.AdamW(net.parameters(), lr=rate, weight_decay=.02)
    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda i: min(
        (i + 1) / 200, .5 * (1 + math.cos(math.pi * min(1, i / steps))) + .01))
    for epoch in range(1, epochs + 1):
        net.train()
        shuffled = [torch.randperm(len(d[0]), device=device) for d in data]
        rng.shuffle(plan)
        for g, i in plan:
            pick = shuffled[g][i:i+sizes_by_group[g]]
            ids, seats, y, mask, q, live = (t[pick] for t in data[g])
            out = net(ids.long(), seats.long())
            hard = F.binary_cross_entropy_with_logits(out, y.float(), pos_weight=positive, reduction="none") * mask
            copied = F.binary_cross_entropy_with_logits(out, q.float(), reduction="none") * (live & learned)
            loss = ((.15 * hard + copied) * importance).sum() / len(ids)
            require(torch.isfinite(loss), "训练损失非有限值")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 3, error_if_nonfinite=True)
            optimizer.step()
            scheduler.step()
            step += 1
            with torch.no_grad():
                for a, b in zip(average.parameters(), net.parameters(), strict=True):
                    a.lerp_(b, 1 - min(.998, (step + 1) / (step + 10)))
        if 2 * epoch < epochs:
            continue
        for kind, candidate in (("average", average), ("last", net)):
            value, metrics, cutoffs = base.validate(candidate, valid, enabled)
            if value > best:
                best, selected, limits = value, deepcopy(candidate), cutoffs
                stats.update(bestEpoch=epoch, weights=kind, calibrationF07=metrics, disabled=[
                    k for k, c in zip(seq.fields_for(board_size), [*cutoffs, None], strict=True) if c is None])
    require(best > 0, "验证集无有效命中")
    stats.update(trainer="semantic-distill-1", boardSize=board_size, sizes=selected.sizes, seed=seed, epochs=epochs,
                 minPositives=min_positives, trainPositives=seen, validationPositives=held, device=device)
    return selected, vocab, limits


def learn(args):
    stats = {}
    train, validation = load(args, stats)
    # 只按张量和基本类型读取，不执行文件中的对象。
    taught = torch.load(args.teacher, map_location="cpu", weights_only=True)
    require(taught["train"] == digest(args.train) and taught["validation"] == digest(args.validation) and
            taught["boardSize"] == args.board_size, "软标签与当前数据不对应")
    _, extra = unlabelled(taught["items"], args.board_size, args.core)
    require(len(taught["q"]) == len(train) + len(extra), "软标签与发言段数不符")
    frozen = fit(train, validation, extra, (taught["q"], taught["live"]), taught["learned"], args.board_size,
                 epochs=args.epochs, seed=args.seed, min_positives=args.min_positives, device=args.device,
                 sizes={k: getattr(args, k) for k in seq.LIMITS}, stats=stats,
                 rate=args.rate, repeat=args.repeat)
    data = json.dumps(seq.export(*frozen), allow_nan=False, separators=(",", ":"), ensure_ascii=False).encode("utf8")
    with args.output.open("xb") as output:
        output.write(data)
    stats.update(extra=len(extra), teacher=digest(args.teacher), sha256=hashlib.sha256(data).hexdigest())
    print(json.dumps(stats, allow_nan=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("teach", "learn"):
        command = commands.add_parser(name)
        command.add_argument("--train", type=Path, required=True)
        command.add_argument("--validation", type=Path, required=True)
        command.add_argument("--board-size", type=int, choices=(8, 12), required=True)
        command.add_argument("--output", type=Path, required=True)
        command.add_argument("--core", type=Path, default=base.CORE)
        command.add_argument("--device", choices=("cpu", "cuda"), default="cuda")
        command.add_argument("--seed", type=int, default=426)
        command.add_argument("--min-positives", type=int, default=5)
    command = commands.choices["teach"]
    command.add_argument("--encoder", type=Path, required=True, help="本地 BERT 类编码器目录")
    command.add_argument("--folds", type=int, default=5)
    command.add_argument("--full", type=int, default=2, help="给重组文本打分的全量老师个数")
    command.add_argument("--epochs", type=int, default=4)
    command.add_argument("--batch", type=int, default=16)
    command.add_argument("--extra", type=int, default=150000, help="重组文本段数")
    command = commands.choices["learn"]
    command.add_argument("--teacher", type=Path, required=True)
    command.add_argument("--epochs", type=int, default=10)
    command.add_argument("--rate", type=float, default=.003, help="学习率")
    command.add_argument("--repeat", type=int, default=2, help="有标注的发言每轮重复几次")
    for key in seq.LIMITS:
        command.add_argument("--" + key, type=int, default=seq.ORIGINAL[key])
    args = parser.parse_args()
    require(not args.output.exists(), "请为输出指定新文件")
    require(args.epochs > 0 and (args.repeat > 0 and 0 < args.rate < 1 if args.command == "learn" else
                                 args.extra >= 0 and args.full > 0 and args.batch > 0), "训练参数无效")
    (teach if args.command == "teach" else learn)(args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, UnicodeError, json.JSONDecodeError):
        raise SystemExit("请核对本地输入、输出文件和 UTF-8 JSON 编码") from None
    except ValueError as error:
        raise SystemExit(str(error)) from None
