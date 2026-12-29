"""普通首投的无目标概率。只用于离线计算；不保存样本和权重。"""

import numpy as np


def features(day, current, past):
    """当日按普通发言顺序输入 (席号, 缺席原因)。过往为公开的已完成普通首投。"""
    if any(not 1 <= h["day"] < day for h in past):
        raise ValueError("过往记录必须早于本日")
    order = [s for s, _ in current]
    n = len(order)
    if n < 3 or len(set(order)) != n:
        raise ValueError("需要不重复的普通首投在场席位")
    gaps = sum(cause is not None for _, cause in current)
    previous = past[-1] if past and past[-1]["day"] == day - 1 else None
    rows = []
    for i, (actor, cause) in enumerate(current):
        if cause not in (None, "超时", "熔断", "异常"):
            raise ValueError("不识别的发言缺席原因")
        prior = [h for h in past if actor in h["alive"]]
        silent = [actor in h["gaps"] for h in prior]
        # 只统计公开票型中明确给出的弃票。不把未知、系统未投归为主动弃票。
        abstained = [h["actual"].get(str(actor), False) is None for h in prior]
        rows.append([
            1, int(cause is not None), int(cause == "熔断"), int(cause == "异常"),
            (n - 6) / 2, int(day == 1), i / (n - 1) - .5, (gaps - (cause is not None)) / (n - 1),
            int(bool(silent) and silent[-1]), sum(silent),
            int(bool(abstained) and abstained[-1]), sum(abstained),
            sum(v is None for v in previous["actual"].values()) if previous else 0,
        ])
    return np.asarray(rows, dtype=np.float64)


def _sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -35., 35.)))


def _fit(x, y, penalty):
    if not y.any() or y.all():
        raise ValueError("拟合每一步都需正反样本")
    coef = np.zeros(x.shape[1])
    ridge = np.eye(len(coef)) * penalty
    ridge[0, 0] = 0.

    def cost(w):
        z = x @ w
        return np.sum(np.logaddexp(0., z) - y * z) + .5 * w @ ridge @ w

    for _ in range(60):
        p = _sigmoid(x @ coef)
        gradient = x.T @ (p - y) + ridge @ coef
        if np.max(abs(gradient)) < 1e-7:
            return coef
        hessian = x.T @ ((p * (1 - p))[:, None] * x) + ridge
        step = np.linalg.solve(hessian, gradient)
        base = cost(coef)
        while cost(coef - step) > base:
            step *= .5
            if np.max(abs(step)) < 1e-12:
                return coef
        coef -= step
    raise ValueError("出勤回归未收敛")


def fit(x, labels, penalty=1.):
    """标签为 target、missed、abstain。非法投票人和缺标签样本在入模前排除。"""
    y = np.asarray(labels)
    if x.ndim != 2 or y.shape != (len(x),) or not np.isin(y, ["target", "missed", "abstain"]).all():
        raise ValueError("不能把未知票或无投票权归入无目标标签")
    if not np.isfinite(x).all() or not np.isfinite(penalty) or penalty <= 0:
        raise ValueError("无效训练数值")
    active = y != "missed"
    return np.column_stack((_fit(x, y == "missed", penalty),
                            _fit(x[active], y[active] == "abstain", penalty)))


def predict(x, weights):
    """每行三列为有目标、系统未投、明确弃票的边际概率。"""
    if weights.shape != (x.shape[1], 2) or not np.isfinite(weights).all() or not np.isfinite(x).all():
        raise ValueError("参数形状或数值错误")
    missed, skip = _sigmoid(x @ weights).T
    return np.column_stack(((1 - missed) * (1 - skip), missed, (1 - missed) * skip))


def distribute(conditional, estimates):
    """复用条件票向。最后一列只用于计票时合并无目标概率。"""
    n = len(conditional)
    for table, width in ((conditional, n), (estimates, 3)):
        if (table.shape != (n, width) or not np.isfinite(table).all() or (table < 0).any()
                or not np.allclose(table.sum(axis=1), 1, atol=1e-9, rtol=0)):
            raise ValueError("票型分布非法")
    return np.column_stack((estimates[:, :1] * (.99 * conditional + .01 / n), estimates[:, 1:].sum(1)))
