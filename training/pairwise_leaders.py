"""八人普通首投的离线容量对照。每位掩码表示按发言顺位编码的最高票名单。"""

import numpy as np


def interaction(edges):
    """对每个人数固定的名单，扣除可由单席分数相加解释的边分。"""
    edges = np.asarray(edges, dtype=float)
    if (edges.ndim != 2 or edges.shape[0] != edges.shape[1]
            or not 3 <= len(edges) <= 8 or not np.isfinite(edges).all()):
        raise ValueError("需要 3 到 8 席的有限方阵")
    n = len(edges)
    values = np.zeros(1 << n)
    if n == 3:
        return values
    # 投票边有方向，同在最高票名单内的两席无方向。自投只算单席证据。
    a = .5 * edges + .5 * edges.T
    np.fill_diagonal(a, 0.)
    # 拟合 a_ij = u_i + u_j。正规方程要求余量矩阵每行和为零。
    degree = a.sum(1)
    u = (degree - degree.sum() / (2 * (n - 1))) / (n - 2)
    i, j = np.triu_indices(n, 1)
    residual = a[i, j] - u[i] - u[j]
    membership = (np.arange(1 << n)[:, None] >> np.arange(n)) & 1
    size = membership.sum(1)
    # 只有两席及以上且还剩至少两名局外人时会出现纯二阶差别。
    valid = (size >= 2) & (size <= n - 2)
    m = membership[valid]
    pairs = size[valid] * (size[valid] - 1) // 2
    values[valid] = (m[:, i] * m[:, j]) @ residual / pairs
    if not np.isfinite(values).all():
        raise ValueError("边分超出计算范围")
    return values


def shift_leaders(prior, edges, weight):
    """按两席证据调整先验，只给原来可达的名单分配质量。权重为零时完全退回。"""
    scores = interaction(edges)
    p = np.asarray(prior, dtype=float)
    if (p.shape != scores.shape or not np.isfinite(p).all() or (p < 0).any()
            or abs(p.sum() - 1) > 1e-9 or not 0 <= weight <= 1):
        raise ValueError("名单概率或混合比例无效")
    if weight == 0 or not scores.any():
        return p.copy()
    q = p * np.exp(np.clip(scores, -40., 40.))
    return (1 - weight) * p + weight * q / q.sum()
