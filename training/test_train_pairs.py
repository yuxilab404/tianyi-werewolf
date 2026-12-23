"""合成样本复测。执行 python -m unittest discover -s training -p test_train_pairs.py。"""
import base64
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from scipy.optimize import check_grad

from train_pairs import examples, log_prior, objective


def game():
    def day(d, alive):
        return dict(day=d, alive=alive, speeches=[dict(seat=s, text="甲" * s) for s in alive],
                    actual={str(s): 1 if s % 2 else None for s in alive})
    return dict(group="demo-group", at="2025-01-01T00:00:00+00:00", boardSize=8,
                days=[day(1, list(range(1, 9))), day(2, list(range(1, 7)))],
                truth=dict(wolves=[1, 2], villagers=[5, 6, 7]))


def semantic():
    def zero(n):
        return base64.b64encode(bytes(n * 4)).decode("ascii")
    fields = ["VILLAGER", "SEER", "WITCH", "HUNTER", "WOLF", "good", "wolf", "save", "poison",
              "suspect", "trust", "vote", "lean", "conditional", "reported", "denied", "withdraw"]
    return dict(format="seat-cnn-v1", boardSize=8, dim=8, alphabet=["甲"], fields=fields,
                threshold=[None, -1] + [None] * 15, embedding=zero(40),
                layers=[dict(dilation=1, bias=zero(8), kernel=zero(192))],
                head=zero(8 * len(fields)), bias=zero(len(fields)))


class PairTraining(unittest.TestCase):
    def test_visibility(self):
        rows = list(examples([game()]))
        self.assertEqual([s for _, s, _ in rows], [5, 6, 7, 5, 6])
        for day, reader, wolves in rows:
            self.assertEqual(wolves, "1,2")
            self.assertEqual(set(day), {"day", "alive", "speeches", "history"})
            for row in [*day["history"], day]:
                self.assertNotIn(reader, [x["seat"] for x in row["speeches"]])
                self.assertNotIn(str(reader), row.get("actual", {}))
                self.assertIn(reader, row["alive"])

    def test_scope(self):
        data = game()
        today = data["days"][0]
        today.update(speeches=[dict(seat=5, text="甲")], actual={})
        self.assertEqual([s for _, s, _ in examples([data])], [6, 7])
        today["actual"] = {"5": None}
        rows = list(examples([data]))
        self.assertEqual([s for _, s, _ in rows], [6, 7, 5, 6])
        self.assertEqual(rows[2][0]["history"][0]["actual"], {})

    def test_prior_and_loss(self):
        keys = [f"{a},{b}" for a, b in combinations(range(1, 9), 2)]
        lp = log_prior(keys, [1, 2, 3, 4], 1)
        self.assertEqual(lp[keys.index("1,2")], -math.inf)
        self.assertEqual(lp[keys.index("5,6")], -math.inf)
        self.assertAlmostEqual(math.exp(lp[keys.index("2,3")]), .6)
        self.assertAlmostEqual(math.exp(lp[keys.index("2,8")]), .9)
        rng = np.random.default_rng(42)
        x = rng.normal(size=(2, len(keys), 4))
        y = np.array([keys.index("2,3"), keys.index("3,8")])
        args = x, y, np.stack([lp, lp]), 2.
        err = check_grad(lambda w: objective(w, *args)[0], lambda w: objective(w, *args)[1], np.ones(4))
        self.assertLess(err, 1e-5)

    def test_command(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            train = path / "data.json"
            train.write_text(json.dumps([game()]), encoding="utf8")
            model = path / "synthetic.json"
            model.write_text(json.dumps(semantic()), encoding="utf8")
            cmd = [sys.executable, str(Path(__file__).with_name("train_pairs.py")),
                   "--train", str(train), "--semantic", str(model), "--ridge", "2", "--output"]
            first = path / "one.json"
            second = path / "two.json"
            for dest in [first, second]:
                subprocess.run([*cmd, str(dest)], check=True, capture_output=True)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            self.assertNotEqual(subprocess.run([*cmd, str(first)], capture_output=True).returncode, 0)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            obj = json.loads(first.read_text(encoding="utf8"))
            self.assertEqual(set(obj), {"version", "board", "semantic", "coefficients", "semanticVersion", "ridge"})
            self.assertEqual(len(obj["coefficients"]), 215)
            self.assertTrue(obj["semanticVersion"].startswith("seat-cnn-v1:"))
            self.assertEqual(obj["ridge"], 2)
            self.assertNotIn("demo-group", first.read_text(encoding="utf8"))


if __name__ == "__main__":
    unittest.main()
