"""狼队训练样本的数值契约。整局键和时间只用于分组，不送入网络。"""

import gzip
import json
import math
from pathlib import Path
import zlib

from behavior_inputs import require


# 离线格式只接收 core/board.mjs 已接入的两种标准板。白狼王计入狼队。
WOLF_COUNTS = {8: 2, 12: 4}
# JS 源端在取对数前要求归一化概率可用双精度正数表示。
MIN_LOG_WEIGHT = math.log(math.ulp(0.))


def validate(game):
    require(isinstance(game, dict) and set(game) == {"group", "startedAt", "example"}
            and isinstance(game["group"], str) and game["group"] and game["group"] == game["group"].strip()
            and type(game["startedAt"]) is int and 0 < game["startedAt"] < 1 << 53, "整局键或时间无效")
    n, words, labels, truth, windows = game["example"]
    require(type(n) is int and n in WOLF_COUNTS and type(truth) is int and 0 < truth < 1 << n
            and truth.bit_count() == WOLF_COUNTS[n],
            "板型或结算狼队无效")
    require(words and len(words) == len(labels) and windows, "缺少发言或投票窗口")
    for ids, label in zip(words, labels, strict=True):
        require(isinstance(ids, list) and 2 <= len(ids) <= 512 and all(type(i) is int and i >= 0 for i in ids)
                and type(label) is int and label in (0, 1), "词元或发言标签无效")
    used = {}
    previous = (1 << n) - 1
    for alive, views in windows:
        require(type(alive) is int and alive > 0 and alive & previous == alive and alive.bit_count() >= 3
                and alive & truth and views, "在场名单冲突或没有可用视角")
        previous = alive
        actors = set()
        for actor, sources, teams in views:
            require(type(actor) is int and 1 <= actor <= n and actor not in actors
                    and (alive & ~truth) & (1 << (actor - 1)), "本席重复、已出局或阵营错误")
            actors.add(actor)
            require(len(sources) == n and not sources[actor - 1] and any(sources), "本席发言或空输入")
            for i, indices in enumerate(sources):
                require(isinstance(indices, list) and len(indices) == len(set(indices)), "发言索引重复")
                for index in indices:
                    require(type(index) is int and 0 <= index < len(words)
                            and used.setdefault(index, i) == i
                            and labels[index] == (truth >> i) & 1, "发言索引或阵营冲突")
            masks = set()
            mass = 0.
            for mask, log_weight in teams:
                require(type(mask) is int and 0 < mask < 1 << n and mask not in masks
                        and mask.bit_count() == truth.bit_count() and not mask & (1 << (actor - 1))
                        and mask & alive and (alive & ~mask).bit_count() >= 2
                        and type(log_weight) in (int, float) and MIN_LOG_WEIGHT <= log_weight <= 0,
                        "狼队或先验无效")
                masks.add(mask)
                mass += math.exp(log_weight)
            require(truth in masks and len(masks) > 1 and abs(mass - 1.) < 1e-6, "狼队先验未归一或没有正确候选")
    require(len(used) == len(words), "存在不属于投票窗口的发言")


def read_games(path):
    path = Path(path)
    opener = gzip.open if path.suffix == ".gz" else open
    try:
        with opener(path, "rt", encoding="utf-8") as src:
            games = json.load(src)
    except (OSError, EOFError, zlib.error, UnicodeError, json.JSONDecodeError):
        raise ValueError("请核对整局样本文件和编码") from None
    require(isinstance(games, list) and games, "训练或验证集为空")
    for game in games:
        validate(game)
    return games


def split_games(training, validation):
    require(training and validation, "缺少整局训练或验证样本")
    rows = training + validation
    require(len({r["group"] for r in rows}) == len(rows), "整局键重复")
    require(max(g["startedAt"] for g in training) < min(g["startedAt"] for g in validation), "时间分界重叠")
    # 更换组名不能让同一局的发言集合跨入验证集。
    def signature(g):
        return tuple(sorted(tuple(line) for line in g["example"][1]))
    require(len({signature(g) for g in rows}) == len(rows), "训练或验证整局发言重复")
    return tuple([row["example"] for row in part] for part in (training, validation))
