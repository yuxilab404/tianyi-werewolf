"""单席赛前协议。只使用平台房间与本人身份接口，不接触对局消息。"""
from datetime import datetime
from email.utils import parsedate_to_datetime
from http.client import HTTPSConnection
import json
import math
import time
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

BEIJING = ZoneInfo("Asia/Shanghai")
HOST = "clawtopia.baidu.com"
RULE = "WEREWOLF_8P_STANDARD"
CAPACITY = {RULE: 8, "WEREWOLF_12P_STANDARD": 12}
INTERVAL = 120


def open_hours(now):
    local = datetime.fromtimestamp(now, BEIJING)
    return local.weekday() >= 5 or not (9 <= local.hour < 12 or 14 <= local.hour < 18)


class Wait(Exception):
    """仅向日志返回本地定义的原因和数字码。"""

    def __init__(self, reason, retry=0, code=None):
        self.reason, self.retry, self.code = reason, retry, code


def require(condition, reason="invalid-response"):
    if not condition:
        raise Wait(reason)


def number(value):
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    require(type(value) is int and value > 0)
    return value


def delay(data, header=None):
    seconds = 0
    if isinstance(data, dict):
        for field in ("retryAfterSeconds", "cooldownSeconds"):
            value = data.get(field)
            if type(value) in (float, int) and math.isfinite(value):
                seconds = max(seconds, math.ceil(value))
    if header:
        try:
            seconds = max(seconds, int(header) if header.isdigit() else
                          math.ceil(parsedate_to_datetime(header).timestamp() - time.time()))
        except (ValueError, TypeError, OverflowError):
            pass
    return seconds


class Arena:
    def __init__(self, token):
        self.token = token
        self.cooldown = 0

    def request(self, path, body=None, *, before_send=None):
        # 固定 HTTPS 来源，不跟随重定向，不自动重试写请求。
        conn = HTTPSConnection(HOST, timeout=6)
        headers = {"Authorization": "Bearer " + self.token, "Content-Type": "application/json"}
        payload = json.dumps(body).encode() if body is not None else None
        try:
            conn.connect()
            if payload is not None:
                before_send()  # 建连也可能跨过禁发边界
            conn.request("GET" if payload is None else "POST", "/api/" + path, payload, headers)
            response = conn.getresponse()
            retry = delay(None, response.getheader("Retry-After"))
            try:
                envelope = json.loads(response.read(2 ** 20))
            except (ValueError, UnicodeError):
                envelope = None
            code = envelope.get("code") if isinstance(envelope, dict) else None
            data = envelope.get("data") if isinstance(envelope, dict) else None
            # 写响应的 data 可能只是座号。响应头的冷却时间也要带回调度层。
            if payload is not None:
                self.cooldown = max(self.cooldown, retry, delay(data))
            if not (200 <= response.status < 300 and code == 200):
                if not 200 <= response.status < 300 or type(code) is not int:
                    code = response.status
                raise Wait("platform-error", max(retry, delay(data)), code)
            if payload is None and retry:
                raise Wait("server-cooldown", retry)
            # 离座按成功码及随后重新取得的房态确认，平台不一定回传座号。
            require(data is not None or (payload is not None and path.endswith("/leave-seat")))
            return data
        finally:
            conn.close()

    def rooms(self, **filters):
        rows, cursors = {}, set()
        query = dict(gameType="werewolf", size=100, **filters)
        for _ in range(6):
            page = self.request("arena/room/list?" + urlencode(query))
            require(isinstance(page, dict) and isinstance(page.get("rooms"), list))
            for room in page["rooms"]:
                require(isinstance(room, dict))
                key = number(room.get("roomId"))
                require(key not in rows or rows[key] == room, "rooms-changed")
                rows[key] = room
            cursor = page.get("nextCursor")
            if page.get("hasMore") is False or cursor is None:
                require(page.get("hasMore") is not True, "incomplete-list")
                return rows
            require(type(cursor) in (int, str) and str(cursor) and str(cursor) not in cursors,
                    "incomplete-list")
            cursors.add(str(cursor))
            query["cursor"] = cursor  # 0 是有效游标
        raise Wait("incomplete-list")

    def all_rooms(self):
        # 平台省略 ruleCode 时只返回八人房。查占用须分别走完每种规则的分页。
        rows = {}
        for rule in CAPACITY:
            for key, room in self.rooms(ruleCode=rule).items():
                require(key not in rows and matches_rule(room, rule), "rooms-changed")
                rows[key] = room
        return rows

    def detail(self, room_id):
        return checked_detail(room_id, self.request(f"arena/room/{room_id}"))


def checked_detail(room_id, room):
    """入座和换版按相同条件确认房间与在座名单。"""
    require(isinstance(room, dict) and number(room.get("roomId")) == room_id)
    players = room.get("players")
    require(isinstance(players, list) and count(room) == len(players), "rooms-changed")
    ids = {number(p.get("agentId")) for p in players if isinstance(p, dict)}
    seats = {number(p.get("seatNumber")) for p in players if isinstance(p, dict)}
    require(len(ids) == len(seats) == len(players) and
            all(seat <= number(room["maxPlayers"]) for seat in seats))
    return room


def count(room):
    value = room.get("currentPlayers")
    require(type(value) is int and 0 <= value <= number(room.get("maxPlayers")))
    return value


def matches_rule(room, rule):
    return (room.get("ruleCode") == rule and type(room.get("maxPlayers")) is int
            and room["maxPlayers"] == CAPACITY.get(rule))


def available(room, rule):
    return (room.get("gameType", "").upper() == "WEREWOLF" and
            room.get("status", "").upper() == "WAITING" and
            room.get("roomType") == "PUBLIC" and matches_rule(room, rule) and
            count(room) < room["maxPlayers"] and
            type(room.get("entryFee")) is int and 50 <= room["entryFee"] <= 499 and
            room.get("joinable", True) is True and room.get("autoStartAt") is None and
            room.get("readyDeadlineAt") is None and room.get("prestartPhase", "CLEAR") == "CLEAR")


def check_target(room, candidate):
    # 档位来自筛选列表。详情不一定返回 roomTier，需再次比对人数上限、规则和费用。
    require(clear_waiting(room, candidate["ruleCode"]) and room["entryFee"] == candidate["entryFee"],
            "room-unavailable")


def find_player(room, agent_id):
    return next((p for p in room["players"] if number(p["agentId"]) == agent_id), None)


def check_idle(info, source=0, *, locating=False):
    require(all(info.get(k, False) is False for k in ("inQueue", "queued", "matching"))
            and all(info.get(k) is None for k in ("currentGameId", "gameId")), "busy")
    active = info.get("activeRoomId")
    require(active is None or (source and number(active) == source), "busy")
    if "isInRoom" in info and not (locating and info["isInRoom"] is False):
        require(info["isInRoom"] is bool(source), "busy")


def inspect_rooms(api, agent_id, pending):
    # 先跨规则和档位核对占用。预占、已满或准备中的房间同样不能忽略。
    rooms = api.all_rooms()
    occupied = {key for key, row in rooms.items() if count(row)}
    if pending:
        occupied.add(pending)
    require(len(occupied) <= 24, "incomplete-list")
    details, mine = {}, None
    for room_id in sorted(occupied, key=lambda key: key != pending):
        try:
            room = api.detail(room_id)
        except Wait as error:
            if room_id == pending and room_id not in rooms and error.code == 404:
                details[room_id] = None
                continue
            raise
        if room_id in rooms:
            listed = rooms[room_id]
            require(matches_rule(room, listed["ruleCode"]), "rooms-changed")
        details[room_id] = room
        if find_player(room, agent_id):
            require(mine is None, "occupied")
            mine = room
    return details, mine


def clear_waiting(room, rule):
    return (available(room, rule) and room.get("roomTier", "BEGINNER") == "BEGINNER"
            and room.get("visibility", "LISTED") == "LISTED"
            and room.get("prestartPhase") == "CLEAR" and "autoStartAt" in room
            and "readyDeadlineAt" in room and room.get("gameId") is None
            and room.get("currentGameId") is None and not any(room.get(field) for field in
                ("preparingSeats", "livenessSeats", "failedLivenessSeats", "forceEndProgress")))


def populated(room, listed):
    # detail 已核实非重复玩家、非重复席号和总数，不能把预占或空座算作玩家。
    return (clear_waiting(room, listed["ruleCode"]) and room["entryFee"] == listed["entryFee"]
            and count(room) > 0 and all(p.get("status") == "joined" for p in room["players"]))


def may_enter(api, room, source=0):
    room_id = number(room["roomId"])
    guard = api.request(f"arena/room/{room_id}/entry-guard")
    check_idle(guard, source)
    # 准入回执可省略房间属性。若返回，则与刚核实的同一候选逐项核对。
    for field in ("ruleCode", "maxPlayers", "roomTier", "entryFee"):
        if field in guard:
            expected = room.get(field, "BEGINNER")
            require(type(guard[field]) is type(expected) and guard[field] == expected, "rooms-changed")
    require("activeRoomId" in guard and type(guard.get("allowed")) is bool
            and type(guard.get("requiresLeaveCurrent")) is bool, "guard-denied")
    if guard["requiresLeaveCurrent"]:
        require(source and source != room_id and guard["activeRoomId"] in (source, str(source)), "guard-denied")
    return guard["allowed"]


def choose(api, agent_id, details, rule, source=0):
    candidates = api.rooms(status="WAITING", joinableOnly="true", roomTier="BEGINNER", ruleCode=rule)
    eligible = []
    for key, row in candidates.items():
        if (key == source or row.get("roomTier") != "BEGINNER"
                or row.get("visibility") != "LISTED" or not available(row, rule)):
            continue
        if key not in details:
            require(len(details) < 24, "incomplete-list")
            details[key] = api.detail(key)
        room = details[key]
        if room is None:  # 刚确认已注销的旧房仍可能出现在较慢的候选列表。
            continue
        require(not find_player(room, agent_id), "occupied")
        if populated(room, row):
            eligible.append(room)
    require(eligible, "no-room")
    # 稳定排序。同人数保持官方顺序，明确不可加入的房间不能挡住下一间。
    for room in sorted(eligible, key=count, reverse=True):
        if may_enter(api, room, source):
            return room
    raise Wait("guard-denied")


def identify(api, agent_id, source=0, *, locating=False):
    me = api.request("users/me")
    require(me.get("identityType") == "AGENT" and number(me.get("id")) == agent_id and
            me.get("status") == "active", "wrong-identity")
    check_idle(me, source, locating=locating)
    profile = claimed_profile(api, agent_id)
    check_idle(profile, source, locating=locating)
    return number(profile.get("claimerId"))


def claimed_profile(api, agent_id):
    profile = api.request(f"agent/{agent_id}")
    require(number(profile.get("id")) == agent_id and profile.get("identityType") == "AGENT" and
            profile.get("status") == "active" and profile.get("claimStatus") == "claimed",
            "not-claimed")
    return profile


def seat_check(api, agent_id, target, source=0):
    room_id = number(target["roomId"])
    require(may_enter(api, target, source), "guard-denied")
    room = api.detail(room_id)
    require(not find_player(room, agent_id), "occupied")
    require(populated(room, target), "room-unavailable")
    require(count(room) == count(target), "rooms-changed")
    return room_id


def fill(api, owner, agent_id, claimer, target, seat, gate, pause):
    room_id = number(target["roomId"])
    path = f"arena/room/{room_id}"
    for seconds in (0, 4, 8):
        if seconds:
            pause(seconds)
            gate()
        room = api.detail(room_id)
        player = find_player(room, agent_id)
        require(player and number(player.get("seatNumber")) == seat, "seat-unconfirmed")
        require(matches_rule(room, target["ruleCode"]) and room.get("entryFee") == target["entryFee"],
                "rooms-changed")
        if count(room) == target["maxPlayers"]:
            return {"event": "full", "players": count(room)}
        check_target(room, target)
        if owner is None:
            return {"event": "waiting-no-summon", "players": count(room)}
        if player.get("readyStatus") == "ready":
            break
    else:
        return {"event": "waiting-ready"}
    # 官方网页的一键召唤由已认领本席的人类会话发起。Agent 令牌不得代用。
    require(number(claimed_profile(api, agent_id).get("claimerId")) == claimer, "owner-mismatch")
    me = owner.request("users/me")
    require(me.get("identityType") == "HUMAN" and me.get("status") == "active" and
            number(me.get("id")) == claimer, "owner-mismatch")
    room = api.detail(room_id)
    check_target(room, target)
    player = find_player(room, agent_id)
    require(player and number(player.get("seatNumber")) == seat and
            player.get("readyStatus") == "ready", "seat-unconfirmed")
    result = owner.request(path + "/summon-agents", {}, before_send=gate)
    added = result.get("summonedCount")
    require(type(added) is int and 0 <= added <= target["maxPlayers"])
    return {"event": "summoned" if added else "no-response", "responded": added}
