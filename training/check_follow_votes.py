"""用逐票枚举和核心计票器交叉核对跟票实验。"""

import json
import subprocess
import unittest
from itertools import product
from pathlib import Path

import numpy as np

from follow_votes import _counts, _marginal, _shared_target, predict


def fixtures():
    rng = np.random.default_rng(8819)
    for n in range(3, 9):
        seats = rng.permutation(np.arange(1, 9))[:n].tolist()
        random = {str(s): dict(zip(map(str, seats), rng.dirichlet(np.ones(n)).tolist())) for s in seats}
        hard = {str(s): {str(seats[0] if i < n // 2 else seats[1]): 1.} for i, s in enumerate(seats)}
        for probs in [{}, random, hard, {str(seats[2]): {str(seats[0]): 1.}}]:
            yield seats, probs


def enumerate_votes(p, strength):
    n = p.shape[1] - 1
    shared, q = _shared_target(p, strength)
    out = np.zeros((n + 1, 1 << n))
    critical = 0.
    for votes in product(range(n + 1), repeat=n - 1):
        mass = float(shared @ q[:, np.arange(n - 1), votes].prod(axis=1))
        options = set()
        for target in range(n + 1):
            counts = [votes.count(k) + (k == target) for k in range(n)]
            mask = sum(1 << k for k in range(n) if counts[k] and counts[k] == max(counts))
            out[target, mask] += mass
            options.add(mask)
        critical += mass * (len(options) > 1)
    return out, critical


class FollowVotes(unittest.TestCase):
    def test_independent_matches_core(self):
        cases = [dict(alive=seats, selfSeat=seats[0], probabilities=p) for seats, p in fixtures()]
        proc = subprocess.run(['node', str(Path(__file__).with_suffix('.mjs'))],
                              input=json.dumps(cases), text=True, capture_output=True, check=True)
        ref = json.loads(proc.stdout)
        self.assertEqual(len(ref), 24)
        for case, target in zip(cases, ref, strict=True):
            result = predict(case['alive'], case['selfSeat'], case['probabilities'])
            np.testing.assert_allclose(result.outcomes, target['outcomes'], rtol=0, atol=1e-10)
            np.testing.assert_array_equal(result.mode, target['mode'])

    def test_marginals_and_all_small_ballots(self):
        for seats, probs in fixtures():
            for strength in (0., .25, .5, .75, 1.):
                p = _marginal(seats, seats[0], probs)
                weights, q = _shared_target(p, strength)
                np.testing.assert_array_equal(q[:, :, -1], 1 / (len(seats) + 1))
                mixed = (weights @ q.reshape(len(weights), -1)).reshape(p.shape)
                np.testing.assert_allclose(mixed, p, rtol=0, atol=1e-12)
                result = predict(seats, seats[0], probs, strength)
                changed = {**probs, str(seats[0]): {str(seats[2]): 1.}}
                same = predict(seats, seats[0], changed, strength)
                np.testing.assert_array_equal(result.outcomes, same.outcomes)
                if len(seats) <= 5:
                    out, critical = enumerate_votes(p, strength)
                    np.testing.assert_allclose(out, result.outcomes, rtol=0, atol=1e-11)
                    self.assertAlmostEqual(critical, result.critical, places=11)

    def test_shared_choice_and_feasible_slate(self):
        p = _marginal([1, 2, 3], 1, {})
        shared, q = _shared_target(p, .75)
        self.assertGreater(np.sum((q[:, 0, :] * q[:, 1, :]).sum(axis=1) * shared), np.dot(*p) + .05)
        # 每项单独取众数会拼出一组不可能同时出现的名单。
        probs = {'2': {'1': .4, '2': .3, '3': .3}, '3': {'1': .5, '2': .3, '3': .2}}
        demo = predict([1, 2, 3], 1, probs)
        legal = _counts(3)[3]
        self.assertFalse((legal == demo.mode).all(axis=1).any())
        self.assertTrue((legal == demo.joint_mode).all(axis=1).any())

    def test_result_does_not_share_cached_counts(self):
        probs = {'2': {'1': .4, '2': .3, '3': .3}, '3': {'1': .5, '2': .3, '3': .2}}
        result = predict([1, 2, 3], 1, probs)
        expected = result.joint_mode.copy()
        result.joint_mode[:] = 255
        np.testing.assert_array_equal(predict([1, 2, 3], 1, probs).joint_mode, expected)

    def test_invalid_inputs(self):
        for row in [None, {'4': 1}, {'2': True}, {'3': .4}, {'2': float('nan')}, {'1': 2, '2': -1}]:
            with self.assertRaises(ValueError):
                predict([1, 2, 3], 1, {'2': row})
        for strength in [-.2, 1.1, float('nan'), True]:
            with self.assertRaises(ValueError):
                predict([1, 2, 3], 1, {}, strength)
        for seats in [[1, 3, 3], [1, 2, 10], [1, 2], [2, 3, 4]]:
            with self.assertRaises(ValueError):
                predict(seats, 1, {})


if __name__ == '__main__':
    unittest.main()
