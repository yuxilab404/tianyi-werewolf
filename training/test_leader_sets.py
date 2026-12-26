"""用虚构的普通首投核对标签、可见性、重编号与概率。"""

from copy import deepcopy
from itertools import permutations, product
import unittest

import numpy as np
import torch

from behavior_inputs import validate
from follow_votes import _shared_target
from leader_sets import (LeaderGraph, NAMES, TIES, collapse, encode, evaluate, grade, paired,
                         predict, project, sample, smoothed, winner)
from synthetic_table import generate
from train_table_vote import TableModel, member


def game(order=(4, 1, 8, 2)):
    a, b, c, d = order
    rows = []
    for day in [1, 2, 3]:
        text = [f"我是预言家。昨晚验了{c}号是狼。今天我投{c}号。",
                f"我投{d}号。", f"我反对{a}号。", None]
        rows.append(dict(day=day, alive=sorted(order), missed=[d],
                         speeches=[dict(seat=s, text=t) for s, t in zip(order, text, strict=True)],
                         actual={str(a): c, str(b): d, str(c): None}))
    return dict(group="synthetic", boardSize=8, at="2000-01-01T00:00:00Z", days=rows)


def controlled(order, count="二"):
    # 合成器知道哪些是计数。只替换席号，日序和票数必须保持不变。
    a, b, c, d, e = order
    for text in (f"第{count}天，{c}号是狼。", f"{b}号有{count}票，我投{c}号。"):
        yield dict(day=2, alive=sorted(order),
                   history=[dict(day=1, actual={str(s): 6 for s in range(1, 8)})],
                   speeches=[dict(seat=a, text=text), dict(seat=b, text="我是平民。"),
                             dict(seat=c, text="我是平民。"), dict(seat=d, text="我是平民。"),
                             dict(seat=e, text="我还没决定。")])


class HighestSets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)
        torch.manual_seed(313)

    def test_labels(self):
        self.assertEqual(winner([-1, -2, -1]), 0)
        self.assertEqual(winner([0, 0, 2]), 1)
        self.assertEqual(winner([1, 0, 2]), 7)
        self.assertEqual(winner([2, 3, 2, 3]), 12)
        # 八席中发生 6 比 2 的合票，另有六席两人未投后出现 2 比 1 比 1。
        self.assertEqual(winner([1, 1, 1, 1, 1, 1, 2, 2]), 2)
        self.assertEqual(winner([0, 0, 1, 2, -2, -2]), 1)
        with self.assertRaises(ValueError):
            winner([1, None, 2])
        data = game()
        del data["days"][1]["actual"]["8"]
        observed = sample([data])
        self.assertEqual((observed.skipped, len(observed.labels)), (1, 2))
        self.assertTrue(TIES[observed.labels].all())

    def test_exact_vs_individual_assignments(self):
        rng = np.random.default_rng(422)
        for n in range(3, 6):
            p = smoothed(rng.dirichlet(np.ones(n), size=n))
            for strength in (0., .8):
                shared, tables = _shared_target(p, strength)
                expected = np.zeros(NAMES)
                for assignment in product(range(n+1), repeat=n):
                    counts = [assignment.count(s) for s in range(n)]
                    mask = sum(1 << i for i, x in enumerate(counts) if x and x == max(counts))
                    expected[mask] += shared @ tables[:, np.arange(n), assignment].prod(1)
                np.testing.assert_allclose(project(p, strength), expected, atol=1e-12, rtol=0)
        # 全部弃票与每人同票分开，后两项都无人直接出局。
        p = np.eye(4, 4)
        q = np.zeros_like(p)
        q[:, -1] = 1
        mass = np.stack([project(q[:3]), project(p[:3])])
        self.assertEqual(collapse(mass).argmax(1).tolist(), [0, 9])

    def test_time_and_numbering(self):
        initial = game()
        changed = deepcopy(initial)
        changed["days"][1].update(actual={"1": 4, "8": 4, "2": 8}, missed=[4])
        changed["days"][2]["speeches"][0]["text"] = "我昨天投错了。"
        mapped = game((1, 7, 5, 3))
        for g in (initial, changed, mapped):
            validate(g, require_truth=False, table_size=8)
        data = sample([initial, changed, mapped])
        x, tokens, live = data.inputs
        for t in (x, tokens, live):
            self.assertTrue(torch.equal(t[1], t[4]))
            self.assertTrue(torch.equal(t[:3], t[6:]))
        self.assertNotEqual(data.labels[1], data.labels[4])
        self.assertEqual(x[0, 0, 2, -2], 0)
        self.assertEqual(x[1, 0, 2, -2], 1)
        self.assertEqual(x[1, 0, 2, 11], 1)  # 自称预言家
        self.assertEqual(x[1, 1, 3, 15], 1)  # 公开宣投
        graph = LeaderGraph(x.shape[-1], True).eval()
        # 与离线延迟测试相同，每次投前仅推理一窗。
        p = np.concatenate([predict(([graph], dict(temperature=1.)), tuple(x[i:i+1] for x in data.inputs))
                            for i in range(len(data.labels))])
        np.testing.assert_array_equal(p[1], p[4])
        np.testing.assert_array_equal(p[:3], p[6:])
        np.testing.assert_allclose(p.sum(1), 1., rtol=0, atol=1e-10)
        self.assertEqual(p[:, 16:].sum(), 0)
        for patch in (dict(truth={}), dict(privateInfo={}), dict(role="WOLF")):
            with self.assertRaises(ValueError):
                sample([dict(initial, **patch)])
        dirty = deepcopy(initial)
        dirty["days"][0]["speeches"][0]["afterVote"] = True
        with self.assertRaises(ValueError):
            sample([dirty])

    def test_number_literals_and_graph_permutations(self):
        # 只对可控文字做端到端等变性保证。自然文本中的阿拉伯数字可能与席号冲突。
        orders = list(permutations(range(1, 6)))
        texts = [row for order in orders for row in controlled(order)]
        inputs, _ = encode(texts)
        for t in inputs:
            self.assertTrue(torch.equal(t, t[:2].repeat(len(orders), *([1] * (t.ndim-1)))))

        # 另在编码后交换两条席位轴，保留发言先后的特征值。按同一置换还原集合下标。
        x, tokens, live = inputs
        index = torch.tensor([list(o) + [6, 7, 8] for o in orders]) - 1
        graph = LeaderGraph(x.shape[-1], True).eval()
        mask = (torch.arange(32)[None, :, None] >> torch.arange(5)) & 1
        mapped = (mask << index[:, None, :5]).sum(2).numpy()
        for row in (0, 1):
            edges = tuple(t[row][index[:, :, None], index[:, None, :]] for t in (x, tokens))
            p = predict(([graph], dict(temperature=1.)), (*edges, live[:len(index)]))
            np.testing.assert_allclose(p[:, :32], p[0, mapped], rtol=0, atol=2e-6)
            self.assertEqual(p[:, 32:].sum(), 0)

    def test_compact_category_and_complete_list(self):
        # 所有并列集合的和排第一，最可能的单个集合却只含一席。
        p = np.zeros((1, NAMES))
        p[0, [1, 3, 5, 6]] = [.4, .25, .2, .15]
        metrics, _ = grade(p, np.array([3]), .5)
        self.assertEqual(metrics["tieHits"], 0)
        self.assertEqual(metrics["tieCall"]["correct"], 1)
        self.assertEqual(metrics["alertListHits"], 1)
        self.assertEqual(metrics["bestAmongTies"], 1)
        self.assertAlmostEqual(metrics["tiesExpected"], .60)
        self.assertAlmostEqual(metrics["compact"], .32)

    def test_groups_and_offline_cpu(self):
        rows = [generate(16, i+151, i*100, size=8) for i in range(3)]
        with self.assertRaises(ValueError):
            evaluate([rows[0], rows[1], rows[0]], None)
        with self.assertRaises(ValueError):
            evaluate([rows[0], rows[2], rows[1]], None)
        # 一个无窗口局与一个两窗口局，二者重抽时必须保持成组。
        interval = paired({"loss": np.array([0., 1.])}, np.array([1, 1]), 2)
        self.assertEqual(interval["loss"], [.5, .5, .5])
        reference = dict(format="seat-table-v1", boardSize=8, temperature=1.,
                         members=[member(TableModel().state_dict())])
        report = evaluate(rows, reference, epochs=1, seeds=[784])
        self.assertEqual(report["held"]["windows"], 16)
        self.assertEqual(set(report["held"]["methods"]), {"direct", "matched", "original", "shared"})


if __name__ == "__main__":
    unittest.main()
