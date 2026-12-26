"""把单段发言分数按席汇总，在每个投票视角的可行狼队上归一。"""

import math

import numpy as np
import torch
from torch.nn import functional as F


class Game:
    def __init__(self, example, device):
        n, self.words, labels, truth, windows = example
        self.size = n
        self.wolves = truth.bit_count()
        self.labels = torch.tensor(labels, device=device, dtype=torch.float32)
        views = [(alive, *v) for alive, day in windows for v in day]
        count = len(views)
        width = max(len(teams) for _, _, _, teams in views)
        index = np.arange(n)

        def members(bits):
            return (bits >> index) & 1

        self.truth = torch.tensor(members(truth), device=device, dtype=torch.float32)
        self.active = torch.tensor(np.stack([members(alive & ~(1 << (actor - 1)))
                                             for alive, actor, _, _ in views]), device=device, dtype=torch.bool)
        pool = np.zeros((count, n, len(self.words)), dtype=np.float32)
        masks = np.zeros((count, width, n), dtype=np.float32)
        # 补齐的候选不参与归一。保留有限值，避免平滑项出现 0 乘负无穷。
        log_prior = np.full((count, width), -1e4, dtype=np.float32)
        correct = np.empty(count, dtype=np.int64)
        for i, (_, _, sources, teams) in enumerate(views):
            for seat, indices in enumerate(sources):
                if indices:
                    pool[i, seat, indices] = 1 / len(indices)
            correct[i] = [bits for bits, _ in teams].index(truth)
            masks[i, :len(teams)] = members(np.array([bits for bits, _ in teams])[:, None])
            log_prior[i, :len(teams)] = [weight for _, weight in teams]
        self.pool, self.masks, self.base, self.correct = (
            torch.as_tensor(x, device=device) for x in (pool, masks, log_prior, correct))

    def delta(self, scores):
        seat = self.pool @ scores.float()
        return (self.masks @ seat.unsqueeze(-1)).squeeze(-1)

    def rank_loss(self, z):
        # 每个视角先对开口且仍在场的狼、好人两两比较，排除本席。
        # 无法形成一对的视角不参与分母。整局无人可比时仅保留分类和正则。
        seat = self.pool @ z
        active = self.active & (self.pool.sum(-1) > 0)
        wolf = active & self.truth.bool()
        good = active & ~self.truth.bool()
        pairs = wolf[:, :, None] & good[:, None, :]
        costs = F.softplus(seat[:, None, :] - seat[:, :, None])
        counts = pairs.sum((1, 2))
        per_view = (costs * pairs).sum((1, 2)) / counts.clamp_min(1)
        return per_view.sum() / (counts > 0).sum().clamp_min(1)

    def loss(self, scores, method):
        z = scores.float()
        # 辅助头以板型阵营比例为底率。模型输出本身代表对数证据增量。
        offset = math.log(self.wolves / (self.size - self.wolves))
        auxiliary = F.binary_cross_entropy_with_logits(z + offset, self.labels)
        if method == "pair":
            return .65 * auxiliary + .35 * self.rank_loss(z) + .004 * z.square().mean()
        posterior = (self.base + self.delta(z)).log_softmax(-1)
        exact = F.nll_loss(posterior, self.correct)
        smooth = -(self.base.exp() * posterior).sum(-1).mean()
        return (.97 * exact + .03 * smooth) / self.wolves + .18 * auxiliary + .004 * z.square().mean()

    def measure(self, scores, scales):
        weights = self.base[None] + scales[:, None, None] * self.delta(scores)[None]
        wolf = (weights.softmax(-1).unsqueeze(-1) * self.masks[None]).sum(2)
        p = wolf[:, self.active].clamp(1e-7, 1 - 1e-7)
        truth = self.truth.expand_as(self.active)[self.active][None].expand_as(p)
        return torch.stack([((p - truth) ** 2).sum(1),
                            F.binary_cross_entropy(p, truth, reduction="none").sum(1),
                            ((p <= .1) & (truth > 0)).sum(1), ((p >= .8) & (truth == 0)).sum(1),
                            torch.ones_like(p).sum(1)], dim=1)


def training_loss(games, outputs, method):
    if method == "bce":
        return F.binary_cross_entropy_with_logits(torch.cat(outputs).float(), torch.cat([g.labels for g in games]))
    if method not in ("team", "pair"):
        raise ValueError("未知训练目标")
    return torch.stack([g.loss(z, method) for g, z in zip(games, outputs, strict=True)]).mean()
