"""独立核对首投训练、校准和测试的输入隔离。"""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest

from behavior_inputs import check_order, load_games, public_days, validate


def game(group="demo", at="2025-01-01T00:00:00Z"):
    current = {"day": 1, "alive": list(range(1, 9)), "speeches": [{"seat": 3, "text": "看4号"}],
               "actual": {"1": None, "2": 5}}
    following = dict(deepcopy(current), day=2, alive=list(range(1, 8)), actual={"3": 1})
    return dict(group=group, at=at, boardSize=8, days=[current, following],
                truth=dict(wolves=[1, 2], villagers=[3, 4, 5]))


class BehaviorInputs(unittest.TestCase):
    def test_history(self):
        data = game()
        early, late = public_days(data)
        self.assertEqual(set(early), {"day", "speeches", "alive", "history"})
        self.assertEqual(early["history"], [])
        self.assertNotIn("actual", late)
        self.assertEqual(late["history"][0]["actual"], {"1": None, "2": 5})
        data["days"][0]["actual"]["1"] = 3
        self.assertIsNone(late["history"][0]["actual"]["1"])

    def test_no_private_data(self):
        for patch in [dict(truth={}), dict(boardSize=12), dict(at="2025-02-01"), dict(group=""),
                      dict(secret={}), dict(truth=dict(wolves=[1, 1], villagers=[1, 3, 4]))]:
            with self.assertRaises(ValueError):
                validate(dict(game(), **patch))
        for patch in [dict(day=3), dict(alive=[1, 1, 2, 4]), dict(alive=[1, 2, 3]),
                      dict(speeches=[dict(seat=3, text="甲", private=True)]), dict(actual={"3": True}),
                      dict(actual={"01": 5}), dict(actual={"7": 8}), dict(actual={"8": 1})]:
            bad = game()
            bad["days"][1].update(patch)
            with self.assertRaises(ValueError):
                validate(bad)
        clash = game()
        clash["days"][0]["alive"].remove(6)
        with self.assertRaises(ValueError):
            validate(clash)

    def test_temporal_groups(self):
        first = game()
        next_game = game("next", "2025-01-01T09:00:00+08:00")
        check_order([first], [next_game])
        with self.assertRaises(ValueError):
            check_order([first], [dict(next_game, group=first["group"])])
        with self.assertRaises(ValueError):
            check_order([first], [dict(next_game, at="2025-01-01T08:00:00+08:00")])
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "games.json")
            file.write_text(json.dumps([next_game, first]), encoding="utf8")
            self.assertEqual(load_games(file), [first, next_game])
            for text in [json.dumps([first, first]), '[{"a":1,"a":2}]']:
                file.write_text(text, encoding="utf8")
                with self.assertRaises(ValueError):
                    load_games(file)

    def test_unknown_roles_only_for_table_forecasts(self):
        data = game()
        del data["truth"]
        with self.assertRaises(ValueError):
            validate(data)
        validate(data, require_truth=False)
        data["days"][0]["alive"] = [1, 2]
        with self.assertRaises(ValueError):
            validate(data, require_truth=False)
