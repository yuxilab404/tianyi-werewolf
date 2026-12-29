"""虚构发言的分数、梯度及小模型训练检查。无需下载权重。"""

import argparse
import math
from types import SimpleNamespace
from unittest import TestCase

import torch
from torch import nn
from torch.nn import functional as F

from team_data import validate
from team_loss import Game, training_loss
from test_team_data import sample
from train_speech_evidence import SCALES, fit, learning_rate_multiplier, mask_words, measure, pack_games, score_batch, select_scale


class Tiny(nn.Module):
    def __init__(self):
        super().__init__()
        self.emb = nn.Embedding(12, 1)

    def forward(self, ids, attention):
        return (self.emb(ids).squeeze(-1) * attention).sum(1)


def check_loss(device):
    check = TestCase()
    for steps, expected in [(1, [1., 0.]), (2, [0., 1., 0.]), (3, [0., 1., .5, 0.])]:
        check.assertEqual([learning_rate_multiplier(i, steps) for i in range(steps + 1)], expected)
    for i in range(1360):
        check.assertEqual(learning_rate_multiplier(i, 1359), i / 136 if i < 136 else (1359 - i) / 1223)
    row = sample()
    validate(row)
    game = Game(row["example"], device)
    scores = torch.tensor([1., -2., .75, -.25], device=device, requires_grad=True)
    # 狼队候选为 {1,2} 与 {1,3}。1 号说两段，平均后在两个候选中抵消。
    delta = game.delta(scores)
    torch.testing.assert_close(delta, torch.tensor([[.25, -.75]], device=device))
    logit = scores[2] - scores[3] + math.log(.6 / .4)
    exact = -F.logsigmoid(logit)
    smooth = .6 * exact - .4 * F.logsigmoid(-logit)
    auxiliary = F.binary_cross_entropy_with_logits(scores - math.log(3), game.labels)
    oracle = (.97 * exact + .03 * smooth) / 2 + .18 * auxiliary + .004 * scores.square().mean()
    result = training_loss([game], [scores], "team")
    torch.testing.assert_close(result, oracle)
    torch.testing.assert_close(torch.autograd.grad(result, scores)[0], torch.autograd.grad(oracle, scores)[0])
    torch.testing.assert_close(training_loss([game], [scores], "bce"),
                               F.binary_cross_entropy_with_logits(scores, game.labels))
    # 只比较开口的在场他席。1 号的两段按席平均，不能比 2 号多算一次。
    def check_pair(pair):
        actual = training_loss([game], [scores], "pair")
        expected = .65 * F.binary_cross_entropy_with_logits(scores - math.log(3), game.labels)
        expected = expected + .35 * pair + .004 * scores.square().mean()
        torch.testing.assert_close(actual, expected)
        torch.testing.assert_close(torch.autograd.grad(actual, scores)[0],
                                   torch.autograd.grad(expected, scores)[0])

    check_pair((F.softplus(scores[3] - scores[:2].mean()) + F.softplus(scores[3] - scores[2])) / 2)
    game.active[0, 0] = False
    check_pair(F.softplus(scores[3] - scores[2]))
    game.active[0, 2] = False
    check_pair(0.)
    game = Game(row["example"], device)
    ids = torch.tensor([[1, 5, 3, 8, 2, 0]], device=device)
    attention = torch.tensor([[1, 1, 1, 0, 1, 0]], device=device)
    altered = mask_words(ids, attention, 4, probability=1.)
    torch.testing.assert_close(altered, torch.tensor([[1, 4, 3, 8, 2, 0]], device=device))
    check.assertEqual(ids[0, 1].item(), 5)
    metrics = game.measure(scores, torch.tensor([0., 1.], device=device))
    check.assertAlmostEqual(metrics[0, 0].item(), .32, places=6)
    check.assertEqual(metrics[0, 4].item(), 7)
    check.assertLess(metrics[1, 0].item(), metrics[0, 0].item())
    # 两个尺度的未舍入差小于一个有效位。浮点末位不应改变选轮和选尺度。
    near = torch.zeros((len(SCALES), 5), device=device)
    near[:, 4] = 7
    near[:, 0] = .32
    near[0, 0] = .319994211
    near[1, 0] = .319994152
    check.assertLess(near[1, 0].item(), near[0, 0].item())
    tie = select_scale([near])
    check.assertEqual((tie["scale"], tie["brier"]), (SCALES[0], .0457135))
    near[2, 0] = .31999
    check.assertEqual(select_scale([near])["scale"], SCALES[2])
    near[1, 4] = 0
    with check.assertRaisesRegex(ValueError, "验证分数无效"):
        select_scale([near])

    # 长短混排和一局跨多个词元桶均需按原顺序复原，不能把补齐位计成词元。
    second = sample("second", 2, 10)
    second["example"][1][1] = [1, *([6] * 17), 2]
    validate(second)
    other = Game(second["example"], device)
    batch = [game, other]
    check.assertEqual(list(pack_games(batch, 5)), [[game], [other]])
    model = Tiny().to(device)
    for g, raw in zip(batch, score_batch(batch, model, device, 24), strict=True):
        direct = torch.stack([model.emb(torch.tensor(ids, device=device)).sum() for ids in g.words])
        torch.testing.assert_close(raw, direct)
    for method in ("team", "bce", "pair"):
        saved = []
        model = Tiny().to(device)
        args = SimpleNamespace(method=method, repeat_twelve=1, epochs=2, select=8, mask_id=4)
        before = model.emb.weight.detach().clone()
        fit([game], [other], model, device, args, lambda epoch, report: saved.append((epoch, report)))
        check.assertTrue(saved)
        check.assertFalse(torch.equal(before, model.emb.weight))
        check.assertTrue(math.isfinite(measure([other], model, device)[8]["brier"]))
    print("狼队评分、梯度、分桶和三种训练目标检查通过")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    torch.manual_seed(17)
    check_loss(torch.device(parser.parse_args().device))
