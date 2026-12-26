"""合成样本校验。运行本文件不需要本地权重或显卡。"""

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from behavior_inputs import check_order, load_games, validate
from synthetic_table import generate


def sample():
    return dict(group="example", at="2026-01-01T00:00:00Z", boardSize=12, days=[
        dict(day=2, alive=[1, 2, 10, 12],
             speeches=[dict(seat=10, text="我是平民。"), dict(seat=2, text=None),
                       dict(seat=1, text="我怀疑十二号。"), dict(seat=12, text="我投1号。")],
             actual={"1": 12, "2": None}, missed=[10]),
        dict(day=4, alive=[1, 2, 12],
             speeches=[dict(seat=12, text="先听一圈。"), dict(seat=1, text="不投他。"),
                       dict(seat=2, text="我投12号。")],
             actual={"2": 12}, missed=[])
    ])


def check_table(game):
    return validate(game, require_truth=False, table_size=12)


class TableInput(unittest.TestCase):
    def test_separate_boards(self):
        for game in generate(48, 221, size=8):
            validate(game, require_truth=False, table_size=8)
            self.assertLessEqual(max(game['days'][0]['alive']), 8)
            with self.assertRaises(ValueError):
                check_table(game)
        with self.assertRaises(ValueError):
            generate(3, 127, size=9)

    def test_seed_and_time(self):
        a, b = generate(64, 191), generate(32, 192, 100)
        check_order(a, b)
        self.assertEqual(a, generate(64, 191))
        for game in a + b:
            check_table(game)
            day, = game["days"]
            self.assertEqual(set(day["alive"]), set(map(int, day["actual"])) | set(day["missed"]))
        with self.assertRaises(ValueError):
            check_order(a, generate(32, 191, 100))
        with self.assertRaises(ValueError):
            check_order(a, generate(32, 192))
        for args in [(0, 1), (1, -191), (2, 191, -1)]:
            with self.assertRaises(ValueError):
                generate(*args)

    def test_private_information_and_missing_ballots(self):
        game = sample()
        check_table(game)
        check_table(dict(game, days=[]))
        with self.assertRaises(ValueError):
            validate(game, table_size=8, require_truth=False)
        for patch in [dict(truth={}), dict(role="SEER"), dict(boardSize=8), dict(extra=1)]:
            with self.assertRaises(ValueError):
                check_table(dict(game, **patch))
        for patch in [dict(missed=[2]), dict(missed=[1, 1]), dict(missed=[9]), dict(missed=None),
                      dict(actual={"04": 1}), dict(actual={"2": True}), dict(actual={"2": 11}),
                      dict(actual={"2": 0}), dict(sheriffSeat=12), dict(day=0),
                      dict(speeches=game["days"][0]["speeches"][1:])]:
            changed = deepcopy(game)
            changed["days"][0].update(patch)
            with self.assertRaises(ValueError):
                check_table(changed)
        for patch in [dict(private=True), dict(text=" "), dict(text=[]), dict(seat=2), dict(target=10)]:
            changed = deepcopy(game)
            changed["days"][0]["speeches"][0].update(patch)
            with self.assertRaises(ValueError):
                check_table(changed)
        with self.assertRaises(ValueError):
            check_table(dict(game, days=game["days"][::-1]))

    def test_no_pass_through_to_legacy(self):
        with TemporaryDirectory() as folder:
            path = Path(folder, "synthetic.json")
            path.write_text(json.dumps([sample()]), encoding="utf-8")
            self.assertEqual(load_games(path, table_size=12, require_truth=False), [sample()])
            with self.assertRaises(ValueError):
                load_games(path, require_truth=False)
            missing = sample()
            del missing["days"][0]["missed"]
            with self.assertRaises(ValueError):
                check_table(missing)


if __name__ == "__main__":
    unittest.main()
