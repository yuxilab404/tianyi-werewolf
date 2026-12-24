"""八人普通首投的跟票对照。所有存活席都可投，允许弃票，只接收投前分布。"""

from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations_with_replacement
from math import isfinite

import numpy as np


def _marginal(alive, self_seat, probabilities):
    n = len(alive)
    if not (3 <= n <= 8 and all(type(s) is int and 1 <= s <= 8 for s in alive)
            and len(set(alive)) == n and type(self_seat) is int and self_seat in alive):
        raise ValueError('需要八人局的存活名单和本席')
    valid = set(map(str, alive))
    if not isinstance(probabilities, dict) or set(probabilities) - valid:
        raise ValueError('投票人无效')
    for row in probabilities.values():
        if (not isinstance(row, dict) or set(row) - valid
                or not all(type(x) in (int, float) and 0 <= x <= 1 for x in row.values())
                or abs(sum(row.values()) - 1) > 1e-9):
            raise ValueError('条件票向分布无效')

    # 与核心计票器的默认参数一致，均匀混合 1%，弃票独立占一份概率。
    rows = []
    for voter in alive:
        if voter == self_seat:
            continue
        row = probabilities.get(str(voter))
        if row is None:
            rows.append(np.full(n, 1 / n))
        else:
            rows.append(np.array([row.get(str(t), 0.) for t in alive]) / sum(row.values()))
    u = 1 / (n + 1)
    return np.column_stack([.99 * (1 - u) * np.array(rows) + .01 * u, np.full(n - 1, u)])


def _shared_target(p, strength):
    """先抽一个共同目标，各席独立决定是否跟随。混合后每席的边际票向保持不变。"""
    if type(strength) not in (float, int) or not isfinite(strength) or not 0 <= strength <= 1:
        raise ValueError('跟票强度必须在 0 到 1 之间')
    if strength == 0:
        return np.ones(1), p[None, :, :]
    voting = 1 - p[:, -1:]
    targets = p[:, :-1] / voting
    shared = targets.mean(axis=0)
    # 对角线尽量安排同一目标，剩余质量按两侧的差额相乘。三个轴是投票人、共同目标、实际目标。
    common = np.minimum(shared, targets)
    left, right = shared - common, targets - common
    residual = right.sum(axis=1, keepdims=True)
    joint = left[:, :, None] * (right / np.where(residual > 0, residual, 1.))[:, None, :]
    index = np.arange(len(shared))
    joint[:, index, index] += common
    conditional = joint.transpose(1, 0, 2) / shared[:, None, None]
    q = np.broadcast_to(p, (len(shared), *p.shape)).copy()
    q[:, :, :-1] = (1 - strength) * p[None, :, :-1] + strength * voting[None, :, :] * conditional
    return shared, q


@lru_cache(maxsize=6)
def _counts(n):
    """合并其他 n−1 人投完后的相同计数，再依次加入本席每种投法。"""
    steps = []
    states = {0: 0}
    basis = [9 ** j for j in range(n + 1)]
    for k in range(1, n):
        order = list(combinations_with_replacement(range(n + 1), k))
        new = {sum(basis[j] for j in combo): i for i, combo in enumerate(order)}
        steps.append(np.array([[new[s + d] for s in states] for d in basis], dtype=np.intp))
        states = new
    counts = np.array([np.bincount(combo, minlength=n + 1)[:n] for combo in order], np.int8)
    masks = []
    for j in range(n + 1):
        votes = counts + (np.arange(n) == j)
        leaders = (votes > 0) & (votes == votes.max(axis=1, keepdims=True))
        masks.append(leaders.astype(np.intp) @ (1 << np.arange(n)))
    masks = np.array(masks)
    critical = (masks != masks[:1]).any(axis=0)
    lines, inverse = np.unique(masks.T, axis=0, return_inverse=True)
    return steps, masks, critical, lines, inverse.ravel()


@dataclass
class Prediction:
    outcomes: np.ndarray
    critical: float
    mode: np.ndarray
    joint_mode: np.ndarray


def _mode(p):
    ties = p.max(axis=-1, keepdims=True) - p <= 1e-12
    return np.where(ties.sum(axis=-1) == 1, p.argmax(axis=-1), -1)


def predict(alive, self_seat, probabilities, strength=0.):
    """投法按 alive 排列，弃票在末尾。最高票名单按 alive 下标编码，0 表示无人得票。"""
    p = _marginal(alive, self_seat, probabilities)
    n = len(alive)
    shared, q = _shared_target(p, strength)
    if (not np.isfinite(q).all() or (q < 0).any()
            or not np.allclose(q.sum(axis=2), 1, rtol=0, atol=1e-9)
            or not np.allclose(np.einsum('c,cvt->vt', shared, q), p, rtol=0, atol=1e-9)):
        raise ValueError('混合改变了原始票向')

    steps, masks, critical, lines, inverse = _counts(n)
    # 在给定的共同目标下独立推演，投完后再混合，保留同一张票面对全部选择的影响。
    weights = np.ones((len(shared), 1))
    for voter, step in enumerate(steps):
        weights = np.stack([np.bincount(step.ravel(), weights=(v[:, None] * w).ravel())
                            for v, w in zip(q[:, voter, :], weights)])
    mix = shared @ weights
    outcomes = np.stack([np.bincount(m, weights=mix, minlength=1 << n) for m in masks])
    line_mass = np.bincount(inverse, weights=mix)
    if not (np.allclose(outcomes.sum(axis=1), 1, rtol=0, atol=1e-9)
            and abs(line_mass.sum() - 1) <= 1e-9):
        raise ValueError('票型概率总和异常')
    joint = int(_mode(line_mass))
    joint_mode = lines[joint].copy() if joint >= 0 else np.full(n + 1, -1)
    return Prediction(outcomes, float(mix[critical].sum()), _mode(outcomes), joint_mode)
