"""全合成验证。只检查结构能力，不推断真实投票或胜率。"""

from itertools import permutations
import unittest

import numpy as np

from pairwise_leaders import interaction, shift_leaders


def masks(n):
    return (np.arange(1 << n)[:, None] >> np.arange(n)) & 1


class PairwiseLeadersTest(unittest.TestCase):
    def test_disjoint_ties(self):
        # 票型 1,1,2,2 和 3,3,4,4 各占一半。原加性头只加单席分及人数偏置。
        m = masks(4)
        scores = m @ np.array([.3, -.7, .9, .2]) + np.array([0., 1., 2., 0., 0.])[m.sum(1)]
        p = np.exp(scores)
        p /= p.sum()
        products = [p[3] * p[12], p[5] * p[10], p[6] * p[9]]
        np.testing.assert_allclose(products, [products[0]] * 3)
        # 互补对总质量至少为 6 * sqrt(products[0])，故真名单平均负对数至少 ln 6。
        self.assertGreaterEqual(-np.log(p[[3, 12]]).mean(), np.log(6) - 1e-12)
        prior = (m.sum(1) == 2).astype(float) / 6
        edges = np.zeros((4, 4))
        edges[0, 1] = edges[1, 0] = edges[2, 3] = edges[3, 2] = 20.
        q = shift_leaders(prior, edges, 1.)
        self.assertAlmostEqual(-np.log(q[[3, 12]]).mean(), np.log(2), places=7)
        self.assertTrue((q[prior == 0] == 0).all())
        np.testing.assert_array_equal(shift_leaders(prior, edges, 0.), prior)

    def test_renumber(self):
        rng = np.random.default_rng(3722)
        for n in range(3, 9):
            p = rng.dirichlet(np.ones(1 << n))
            a = rng.normal(size=(n, n))
            q = shift_leaders(p, a, .5)
            orders = permutations(range(n)) if n <= 5 else (rng.permutation(n) for _ in range(20))
            for order in orders:
                index = masks(n) @ (1 << np.asarray(order))
                moved = shift_leaders(p[index], a[np.ix_(order, order)], .5)
                np.testing.assert_allclose(moved, q[index], atol=1e-13, rtol=0.)

    def test_single_seat_terms_and_rank(self):
        for n in range(3, 9):
            u = np.arange(n) - 1.5
            np.testing.assert_allclose(interaction(u[:, None] + u[None]), 0., atol=1e-12)
            # 每条边逐一加分，验证纯二阶空间的全部自由度。
            basis = []
            for i, j in zip(*np.triu_indices(n, 1), strict=True):
                a = np.zeros((n, n))
                a[i, j] = a[j, i] = 1.
                basis.append(interaction(a))
            self.assertEqual(np.linalg.matrix_rank(basis, tol=1e-10), n * (n - 3) // 2)

    def test_invalid(self):
        for invalid in (np.eye(2), np.eye(9), np.zeros((3, 4)), np.full((4, 4), np.inf)):
            with self.assertRaises(ValueError):
                interaction(invalid)
        for prior, weight in [(np.zeros(16), 1.), (np.full(8, 1 / 8), .5), (np.full(16, 1 / 16), 2.)]:
            with self.assertRaises(ValueError):
                shift_leaders(prior, np.eye(4), weight)


if __name__ == "__main__":
    unittest.main()
