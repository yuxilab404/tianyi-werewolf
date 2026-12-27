"""按用途校验首投样本。字段白名单把本轮输入、实投和赛后身份分开。"""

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


def validate(game, *, require_truth=True, table_size=None):
    # 整桌票向只看同一天。跳过无放逐的日子，允许整局没有投票，不接收赛后身份。
    table = table_size is not None
    fields = {"group", "boardSize", "at", "days"}
    allowed = [] if table else [fields | {"truth"}]
    if not require_truth:
        allowed.append(fields)
    require(isinstance(game, dict) and set(game) in allowed, "对局字段或必要的赛后标签不完整")
    group = game["group"]
    require(isinstance(group, str) and group.strip() == group and group, "整局键无效")
    stamp = _timestamp(game["at"])
    size = game["boardSize"]
    require(type(size) is int and size in (8, 12) and size == (table_size if table else 8),
            "板型与首投模型不符")
    roster = set(range(1, size + 1))
    if "truth" in game:
        truth = game["truth"]
        require(isinstance(truth, dict) and set(truth) == {"wolves", "villagers"}, "缺少赛后身份")
        wolves = _seats(truth["wolves"], roster, 2)
        villagers = _seats(truth["villagers"], roster - wolves, 3)
        gods = roster - wolves - villagers
    days = game["days"]
    require(isinstance(days, list) and (table or days), "首投数组为空或无效")
    previous = roster
    last_day = 0
    window = {"day", "alive", "speeches", "actual"}
    if table:
        window.add("missed")
    for day, row in enumerate(days, 1):
        require(isinstance(row, dict) and set(row) == window
                and type(row["day"]) is int and (row["day"] > last_day if table else row["day"] == day),
                "首投日次无效")
        last_day = row["day"]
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
            valid_text = isinstance(speech["text"], str) and speech["text"].strip()
            require(type(seat) is int and seat in alive and seat not in seen
                    and (valid_text or table and speech["text"] is None),
                    "首投发言重复、缺失或席位无效")
            seen.add(seat)
        require(not table or seen == alive, "整桌发言顺位不完整")
        actual = row["actual"]
        require(isinstance(actual, dict) and set(actual) <= {str(s) for s in alive}
                and all(t is None or type(t) is int and t in alive for t in actual.values()),
                "实投席位或目标无效")
        if table:
            missed = row["missed"]
            require(isinstance(missed, list), "缺少系统确认的未投名单")
            _seats(missed, alive - {int(s) for s in actual}, len(missed))
    return stamp


def load_games(path, *, require_truth=True, table_size=None):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=_object)
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("首投文件须为 UTF-8 JSON") from None
    require(isinstance(data, list) and data, "缺少对局")
    games = sorted(data, key=lambda game: validate(game, require_truth=require_truth, table_size=table_size))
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
