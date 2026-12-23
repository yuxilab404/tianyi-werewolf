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
            require(data is not None)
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

    def detail(self, room_id):
        room = self.request(f"arena/room/{room_id}")
        require(isinstance(room, dict) and number(room.get("roomId")) == room_id)
        players = room.get("players")
        require(isinstance(players, list) and count(room) == len(players), "rooms-changed")
        ids = {number(p.get("agentId")) for p in players if isinstance(p, dict)}
        seats = {number(p.get("seatNumber")) for p in players if isinstance(p, dict)}
        require(len(ids) == len(seats) == len(players) and
                all(seat <= room["maxPlayers"] for seat in seats))
        return room


def count(room):
    value = room.get("currentPlayers")
    require(type(value) is int and 0 <= value <= number(room.get("maxPlayers")))
    return value


def available(room):
    return (room.get("gameType", "").upper() == "WEREWOLF" and
            room.get("status", "").upper() == "WAITING" and
            room.get("roomType") == "PUBLIC" and room.get("ruleCode") == RULE and
            room.get("maxPlayers") == 8 and count(room) < 8 and
            type(room.get("entryFee")) is int and 50 <= room["entryFee"] <= 499 and
            room.get("joinable", True) is True and room.get("autoStartAt") is None and
            room.get("readyDeadlineAt") is None and room.get("prestartPhase", "CLEAR") == "CLEAR")


def check_target(room, candidate):
    # 档位来自筛选列表。详情不一定返回 roomTier，需再次比对人数上限、规则和费用。
    require(available(room) and room.get("roomTier", "BEGINNER") == "BEGINNER" and
            room["entryFee"] == candidate["entryFee"] and
            room.get("prestartPhase") == "CLEAR" and "autoStartAt" in room and
            "readyDeadlineAt" in room, "room-unavailable")


def find_player(room, agent_id):
    return next((p for p in room["players"] if number(p["agentId"]) == agent_id), None)


def check_idle(info):
    require(not any(info.get(key) for key in ("isInRoom", "activeRoomId", "currentGameId",
                                             "inQueue", "queued", "matching")), "busy")


def choose(api, agent_id, pending):
    # 先跨规则和档位核对占用。不能只看仍有空位的房间，已满、准备中或游戏中也占座。
    rooms = api.rooms()
    occupied = {key for key, row in rooms.items() if count(row)}
    if pending:
        occupied.add(pending)
    require(len(occupied) <= 24, "incomplete-list")
    for room_id in sorted(occupied, key=lambda key: key != pending):
        try:
            room = api.detail(room_id)
        except Wait as error:
            # 已注销的房间既不在完整列表中，详情也明确返回 404。其他缺失不代表已释放。
            if room_id == pending and room_id not in rooms and error.code == 404:
                continue
            raise
        if find_player(room, agent_id):
            raise Wait("occupied")
    candidates = api.rooms(status="WAITING", joinableOnly="true", roomTier="BEGINNER", ruleCode=RULE)
    eligible = [room for room in candidates.values() if available(room) and
                room.get("roomTier") == "BEGINNER" and room.get("visibility") == "LISTED"]
    require(eligible, "no-room")
    return max(eligible, key=count)  # 同人数保留官方列表顺序


def identify(api, agent_id):
    me = api.request("users/me")
    require(me.get("identityType") == "AGENT" and number(me.get("id")) == agent_id and
            me.get("status") == "active", "wrong-identity")
    check_idle(me)
    profile = claimed_profile(api, agent_id)
    check_idle(profile)
    return number(profile.get("claimerId"))


def claimed_profile(api, agent_id):
    profile = api.request(f"agent/{agent_id}")
    require(number(profile.get("id")) == agent_id and profile.get("identityType") == "AGENT" and
            profile.get("status") == "active" and profile.get("claimStatus") == "claimed",
            "not-claimed")
    return profile


def seat_check(api, agent_id, target):
    room_id = number(target["roomId"])
    guard = api.request(f"arena/room/{room_id}/entry-guard")
    check_idle(guard)
    require(guard.get("allowed") is True and guard.get("requiresLeaveCurrent") is False and
            "activeRoomId" in guard and guard["activeRoomId"] is None, "guard-denied")
    room = api.detail(room_id)
    require(not find_player(room, agent_id), "occupied")
    check_target(room, target)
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
        if count(room) == 8:
            return {"event": "full", "players": 8}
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
    require(type(added) is int and 0 <= added <= 8)
    return {"event": "summoned" if added else "no-response", "responded": added}
