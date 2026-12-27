"""纯合成的跨局切分、标签和视角契约。"""

import copy
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from team_data import read_games, split_games, validate


def sample(group="first", start=1, marker=5):
    teams = [[3, math.log(.6)], [5, math.log(.4)]]
    sources = [[0, 1], [2], [3], [], [], [], [], []]
    return dict(group=group, startedAt=start, example=[
        8, [[1, i, 2] for i in (marker, 6, 7, 8)], [1, 1, 1, 0], 3, [[255, [[8, sources, teams]]]],
    ])


class TeamData(unittest.TestCase):
    def test_bad_input_preserves_privacy(self):
        with TemporaryDirectory() as directory:
            for name, content in (("private.gz", b"PR-canary"), ("private.json", b"\x80"), ("absent.json", None)):
                path = Path(directory) / name
                if content is not None:
                    path.write_bytes(content)
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "^请核对整局样本文件和编码$"):
                    read_games(path)

    def test_disjoint_in_time_and_content(self):
        older = sample()
        newer = sample("second", 2, 9)
        validate(older)
        validate(newer)
        self.assertEqual(split_games([older], [newer]), ([older["example"]], [newer["example"]]))
        for collision in [sample("first", 2, 9), sample("second", 1, 9), sample("second", 2)]:
            with self.assertRaises(ValueError):
                split_games([older], [collision])

    def test_actor_labels_and_support(self):
        for index in range(9):
            row = copy.deepcopy(sample())
            _, words, labels, _, windows = row["example"]
            _, sources, teams = windows[0][1][0]
            if index == 0:
                sources[7] = [2]
            elif index == 1:
                sources[0].append(0)
            elif index == 2:
                labels[0] = 0
            elif index == 3:
                teams[0][0] = 6
            elif index == 4:
                teams[1][1] = math.log(.6)
            elif index == 5:
                teams[1][0] = 129
            elif index == 6:
                words.append([1, 2])
                labels.append(1)
            elif index == 7:
                sources[0].append(2)
            else:
                windows[0][1].append(windows[0][1][0])
            with self.subTest(index=index), self.assertRaises(ValueError):
                validate(row)

    def test_bad_roster_and_aliases(self):
        # 8 人局三狼，单变量的标签和先验仍相互相符。
        wrong = sample()
        wrong["example"][3] = 11
        wrong["example"][4][0][1][0][2][0][0] = 11
        wrong["example"][4][0][1][0][2][1][0] = 13
        ended = sample()
        ended["example"][4][0][0] = 131  # 只剩本席和两狼。
        invalid = sample()
        invalid["example"][4][0][1][0][2][1][1] = -1e30
        invalid["example"][4][0][1][0][2][0][1] = 0
        for row in (wrong, ended, invalid, sample("first ")):
            with self.subTest(row=row), self.assertRaises(ValueError):
                validate(row)
        next_game = sample("next", 3, 9)
        for training, validation in [
                ([sample(), sample("alias", 2)], [next_game]),
                ([sample()], [next_game, sample("alias", 4, 9)])]:
            with self.subTest(groups=len(training)), self.assertRaises(ValueError):
                split_games(training, validation)
