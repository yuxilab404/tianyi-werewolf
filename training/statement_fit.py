"""整段主张合成对照。只在 CPU 上拟合、评分，保留汇总数字。"""

import argparse
import json
import os
from pathlib import Path
import random

import torch
from torch import nn
from torch.nn import functional as F

from statement_data import prepare
from train_semantic import require

GROUPS = (("guard", 0), ("civilian", 1), ("targets", slice(2, None)))


def local_encoder(path):
    directory = path.resolve(strict=True)
    require(directory.is_dir(), "需要本地 BERT 目录")
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    from transformers import BertModel
    net = BertModel.from_pretrained(str(directory), local_files_only=True, weights_only=True,
                                     add_pooling_layer=False)
    vocab = (directory / "vocab.txt").read_text(encoding="utf8").splitlines()
    ids = {word: i for i, word in enumerate(vocab)}
    require(len(ids) == len(vocab) == net.config.vocab_size and
            ids.get("[PAD]") == net.config.pad_token_id == 0 and
            {"[UNK]", "[CLS]", "[SEP]", *map(str, range(1, 13))} <= ids.keys(), "词表与底座不匹配")
    return net, ids


class Statement(nn.Module):
    def __init__(self, train, path):
        super().__init__()
        if path:
            self.encoder, self.ids = local_encoder(path)
            width = self.encoder.config.hidden_size
        else:
            words = sorted({word for row in train for word in row["words"]})
            self.ids = {word: i for i, word in enumerate(["[PAD]", "[UNK]", "[CLS]", "[SEP]", *words])}
            width = 32
            self.encoder = nn.Embedding(len(self.ids), width, padding_idx=0)
            self.context = nn.GRU(width, width // 2, batch_first=True, bidirectional=True)
        self.status = nn.Sequential(nn.Dropout(.16), nn.Linear(width * 2, 2))
        self.mention = nn.Sequential(nn.Dropout(.12), nn.Linear(width, 1))

    def forward(self, rows):
        ids = [[self.ids["[CLS]"], *(self.ids.get(w, self.ids["[UNK]"]) for w in r["words"]),
                self.ids["[SEP]"]] for r in rows]
        slots = [[0, *r["slots"], 0] for r in rows]
        x, seats = [nn.utils.rnn.pad_sequence(list(map(torch.tensor, batch)), batch_first=True)
                    for batch in (ids, slots)]
        mask = x.ne(0)
        if isinstance(self.encoder, nn.Embedding):
            packed = nn.utils.rnn.pack_padded_sequence(self.encoder(x), mask.sum(1), batch_first=True,
                                                       enforce_sorted=False)
            hidden = nn.utils.rnn.pad_packed_sequence(self.context(packed)[0], batch_first=True)[0]
        else:
            require(x.size(1) <= self.encoder.config.max_position_embeddings, "整段超过本地编码器窗口")
            hidden = self.encoder(input_ids=x, attention_mask=mask).last_hidden_state
        mean = (hidden * mask.unsqueeze(-1)).sum(1) / mask.sum(1, keepdim=True)
        roles = self.status(torch.cat([hidden[:, 0], mean], 1))
        logits = self.mention(hidden).squeeze(-1)
        # 第零列收集非目标词元，席号重复时只取最高分。
        targets = logits.new_full((len(rows), 13), -1e4)
        targets.scatter_reduce_(1, seats, logits, "amax")
        return torch.cat([roles, targets[:, 1:]], 1)


def loss(logits, y):
    terms = F.binary_cross_entropy_with_logits(logits, y.clamp_min(0), reduction="none")
    losses = []
    for (_, col), positive in zip(GROUPS, (3., 1., 3.)):
        labels = y[:, col]
        weight = torch.where(labels > 0, positive, (labels == 0).float())
        losses.append((weight * terms[:, col]).sum() / weight.sum().clamp_min(1))
    return torch.stack(losses).mean()


def labels(rows):
    return torch.tensor([r["labels"] for r in rows], dtype=torch.float32)


@torch.no_grad()
def validate(net, rows):
    net.eval()
    z = torch.cat([net(rows[i:i+24]) for i in range(0, len(rows), 24)])
    require(torch.isfinite(z).all(), "验证输出无效")
    y = labels(rows)
    scores = {}
    for name, col in GROUPS:
        known = y[:, col] >= 0
        gold = y[:, col][known]
        pred = z[:, col][known]
        require(gold.numel() > 0, "验证集缺少监督")
        scores[name] = dict(n=gold.numel(), bce=F.binary_cross_entropy_with_logits(pred, gold).item(),
                            tp=int(((pred >= 0) & (gold == 1)).sum()), fp=int(((pred >= 0) & (gold == 0)).sum()),
                            fn=int(((pred < 0) & (gold == 1)).sum()))
    exact = total = missing = 0
    for row, predicted in zip(rows, (z[:, 2:] >= 0).tolist()):
        if row["truth"] is None:
            continue
        truth = set(row["truth"])
        missing += len(truth - set(row["slots"]))
        total += 1
        exact += truth == {i for i, hit in enumerate(predicted, 1) if hit}
    scores["targets"]["fn"] += missing
    return dict(loss=sum(s["bce"] for s in scores.values()) / 3, scores=scores,
                targetSets=dict(exact=exact, total=total, unlocated=missing))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--encoder", type=Path)
    parser.add_argument("--augment", action="store_true")
    args = parser.parse_args()
    data = prepare(args.augment)
    # 控制步数一致。对照组重复整段，增补组换入固定目标的训练正反对。
    if not args.augment:
        data["train"] *= 4
    torch.set_num_threads(1)
    torch.manual_seed(91257)
    rng = random.Random(91257)
    net = Statement(data["train"], args.encoder)
    rate = 2.4e-5 if args.encoder else .003
    head = [p for name, p in net.named_parameters() if not name.startswith("encoder.")]
    optimizer = torch.optim.AdamW([dict(params=net.encoder.parameters(), lr=rate),
                                   dict(params=head, lr=6 * rate if args.encoder else rate)])
    best = None
    for epoch in range(1, 5):
        rng.shuffle(data["train"])
        net.train()
        for i in range(0, len(data["train"]), 24):
            rows = data["train"][i:i+24]
            optimizer.zero_grad(set_to_none=True)
            loss(net(rows), labels(rows)).backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
            optimizer.step()
        result = validate(net, data["validation"])
        if best is None or result["loss"] < best["loss"]:
            best = dict(epoch=epoch, **result)
    print(json.dumps(best))


if __name__ == "__main__":
    main()
