"""八席投前全特征重编号。只替换合成器明确标注的席号。"""

from copy import deepcopy
from itertools import permutations
import unittest

import torch

from compare_numerals import compare, leaders, project, project_days
from synthetic_table import generate
from test_leader_sets import controlled, game
from train_table_vote import TableModel, member


class ShadowInputs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)

    def test_numbering(self):
        inputs = []
        for order in permutations(range(1, 6)):
            for w in controlled(order, count="2"):
                inputs.append(w)
            _, b, c, *_ = order
            speech = f"D2，我第1夜验{b}号是狼。{c}号有1.5票。我投{b}号。"
            w = deepcopy(w)
            w["speeches"][0]["text"] = speech
            inputs.append(w)
        original, _ = leaders.encode(inputs)
        # 仅换 2、3 真席。三种表述交错排列，原顺序和交换顺序的位置由生成器确认。
        swap = next(i for i, w in enumerate(inputs) if [s["seat"] for s in w["speeches"]] == [1, 3, 2, 4, 5])
        self.assertFalse(torch.equal(original[0][0], original[0][swap]))
        shadow, _ = leaders.encode(project_days(inputs))
        for tensor in shadow:
            for variant in range(3):
                entries = tensor[variant::3]
                self.assertTrue(torch.equal(entries, entries[0].expand_as(entries)))

    def test_cutoff(self):
        baseline = game()
        baseline["days"][1]["speeches"][0]["text"] = "第2天，我投8号。"
        changed = deepcopy(baseline)
        changed["days"][1].update(actual={"4": 1, "1": 8, "8": 4}, missed=[2])
        changed["days"][2]["speeches"][0]["text"] = "第3天，改票。"
        data = leaders.sample([baseline, changed])
        before = deepcopy(data.public)
        shadow = project(data)
        self.assertEqual(before, data.public)
        self.assertNotEqual(data.labels[1], data.labels[4])
        for tensor in shadow.inputs:
            self.assertTrue(torch.equal(tensor[1], tensor[4]))
        self.assertIsNone(shadow.public[1]["speeches"][-1]["text"])

    def test_synthetic(self):
        groups = [generate(12, i + 700, i * 50, size=8) for i in range(3)]
        for group in groups:
            for row in group:
                s = next(s for s in row["days"][0]["speeches"] if s["text"])
                s["text"] = "第2天，" + s["text"]
        model = dict(format="seat-table-v1", boardSize=8, temperature=1.,
                     members=[member(TableModel().state_dict())])
        result = compare(groups, reference=model, seeds=[441], epochs=1)
        for method in ("independent", "shared"):
            self.assertEqual(set(result[method]["held"]["methods"]), {"original", "frozen"})
        for method in ("direct", "matched"):
            held = result[method]["held"]
            self.assertEqual(held["windows"], 12)
            self.assertEqual(set(held["methods"]), {"original", "frozen", "refit"})
        with self.assertRaises(ValueError):
            compare([groups[0], groups[1], groups[0]], seeds=[441], epochs=1)


if __name__ == "__main__":
    unittest.main()
