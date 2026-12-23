"""校验八人标准板的首投样本。字段白名单把本轮输入、实投和赛后身份分开。"""

from datetime import datetime
import json
from pathlib import Path


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "JSON 键重复")
    return obj


def _timestamp(text):
    require(isinstance(text, str), "开局时间格式无效")
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        raise ValueError("开局时间格式无效") from None
    require(stamp.tzinfo is not None, "开局时间需要时区")
    return stamp


def _seats(values, allowed, size):
    require(isinstance(values, list) and len(values) == size
            and all(type(s) is int and s in allowed for s in values)
            and len(set(values)) == size, "席位无效或重复")
    return set(values)


def validate(game, *, require_truth=True):
    fields = {"group", "boardSize", "at", "days"}
    require(isinstance(game, dict) and (set(game) == fields | {"truth"}
            or not require_truth and set(game) == fields), "对局字段或必要的赛后标签不完整")
    group = game["group"]
    require(isinstance(group, str) and group.strip() == group and group, "整局键无效")
    stamp = _timestamp(game["at"])
    size = game["boardSize"]
    require(type(size) is int and size == 8, "当前首投模型仅支持标准八人场")
    roster = set(range(1, size + 1))
    if "truth" in game:
        truth = game["truth"]
        require(isinstance(truth, dict) and set(truth) == {"wolves", "villagers"}, "缺少赛后身份")
        wolves = _seats(truth["wolves"], roster, 2)
        villagers = _seats(truth["villagers"], roster - wolves, 3)
        gods = roster - wolves - villagers
    days = game["days"]
    require(isinstance(days, list) and days, "首投数组为空或无效")
    previous = roster
    for day, row in enumerate(days, 1):
        require(isinstance(row, dict) and set(row) == {"day", "alive", "speeches", "actual"}
                and type(row["day"]) is int and row["day"] == day, "首投记录须从第一天起连续排列")
        require(isinstance(row["alive"], list), "缺少存活席位")
        alive = _seats(row["alive"], previous, len(row["alive"]))
        require(len(alive) >= 3, "首投存活人数不足")
        if "truth" in game:
            require(alive & wolves and alive & villagers and alive & gods, "首投时身份与继续游戏的条件冲突")
        previous = alive
        speeches = row["speeches"]
        require(isinstance(speeches, list) and speeches, "首投前没有可用发言")
        seen = set()
        for speech in speeches:
            require(isinstance(speech, dict) and set(speech) == {"seat", "text"}, "仅允许公开发言与席号")
            seat = speech["seat"]
            require(type(seat) is int and seat in alive and seat not in seen
                    and isinstance(speech["text"], str) and speech["text"].strip(),
                    "首投发言重复、缺失或席位无效")
            seen.add(seat)
        actual = row["actual"]
        require(isinstance(actual, dict) and set(actual) <= {str(s) for s in alive}
                and all(t is None or type(t) is int and t in alive for t in actual.values()),
                "实投席位或目标无效")
    return stamp


def load_games(path, *, require_truth=True):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=_object)
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("首投文件须为 UTF-8 JSON") from None
    require(isinstance(data, list) and data, "缺少对局")
    games = sorted(data, key=lambda game: validate(game, require_truth=require_truth))
    require(len({g["group"] for g in games}) == len(games), "整局键重复")
    return games


def check_order(earlier, later):
    require(earlier and later, "两个集合均需包含对局")
    require({g["group"] for g in earlier}.isdisjoint(g["group"] for g in later), "同局不能跨集合")
    require(max(_timestamp(g["at"]) for g in earlier) < min(_timestamp(g["at"]) for g in later),
            "两个集合的开局时间重叠")


def public_days(game):
    """当日只含首投前发言和名单。实投仅在进入下一天时出现在历史中。"""
    history = []
    for row in game["days"]:
        today = {"day": row["day"], "alive": sorted(row["alive"]),
                 "speeches": [dict(seat=e["seat"], text=e["text"]) for e in row["speeches"]]}
        yield {**today, "history": history}
        history = history + [{**today, "actual": dict(row["actual"])}]
