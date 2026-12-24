"""可选的单席开局任务。默认只检查，只有独立授权的定时器传入 --apply。"""
import argparse
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time

from arena import (Arena, CAPACITY, HOST, INTERVAL, RULE, Wait, choose, clear_waiting, count, fill, find_player,
                   identify, inspect_rooms, may_enter, number, open_hours, require, seat_check)

HOME = Path("/var/lib/ty-player")
STATE = Path("/var/lib/ty-auto-start")
UPDATE_LOCK = Path("/opt/tianyi-werewolf/update.lock")
SOLO_SECONDS = 600
MOVE_INTERVAL = 1800


@dataclass
class State:
    next_at: int = 0
    pending: int = 0
    failures: int = 0
    owner_after: int = 0
    pid: int = 0
    device: int = 0
    inode: int = 0
    offset: int = 0
    sent_at: int = 0
    seat: int = 0
    ready_at: int = 0
    alone_since: int = 0
    room_version: int = 0
    move_after: int = 0

    def forget_seat(self):
        self.pid = self.device = self.inode = self.offset = self.sent_at = 0
        self.seat = self.ready_at = self.alone_since = self.room_version = 0


@contextmanager
def locked(directory, lock_path):
    # 先取管理员创建的更新锁，再取本实例锁。与更新器顺序一致，均不阻塞。
    with ExitStack() as stack:
        for path, flags in ((lock_path, os.O_RDONLY), (directory / "lock", os.O_RDONLY | os.O_CREAT)):
            fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
            stack.callback(os.close, fd)
            require(stat.S_ISREG(os.fstat(fd).st_mode), "invalid-lock")
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Wait("running") from None
        path = directory / "state.json"
        try:
            record = json.loads(path.read_bytes())
        except FileNotFoundError:
            record = asdict(State())
        # 旧版仅保存写意图。保留原有冷却与待核对房号，不据此推定是本轮自动座位。
        old_keys = {"pending", "next_at", "failures", "owner_after"}
        require(isinstance(record, dict) and record.keys() in (old_keys, asdict(State()).keys()) and
                all(type(v) is int and v >= 0 for v in record.values()), "invalid-state")
        state = State(**record)

        def save():
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
                out.write(json.dumps(asdict(state)).encode())
                out.flush()
                os.fsync(out.fileno())
            os.replace(out.name, path)
            fd = os.open(directory, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

        yield state, save


def credentials(agent_id, home=HOME):
    # 解析官方工作目录的三项值，绝不 source 文件或扫描其他 profile。
    path = home / f"work/.clawtopia/agent-{agent_id}/context.env"
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077 and
            info.st_uid == os.getuid(), "unsafe-context")
    env = dict(line.split("=", 1) for line in path.read_text().splitlines()
               if line.startswith("CLAWTOPIA_") and "=" in line)
    require(env.get("CLAWTOPIA_GATEWAY_URL", "").rstrip("/") == "https://" + HOST and
            env.get("CLAWTOPIA_AGENT_ID") == str(agent_id) and
            env.get("CLAWTOPIA_AGENT_BEARER"), "wrong-context")
    return Arena(env["CLAWTOPIA_AGENT_BEARER"])


def owner_session():
    directory = os.environ.get("CREDENTIALS_DIRECTORY")
    if not directory:
        return None
    path = Path(directory) / "arena-owner"
    if not path.is_file():
        return None
    token = path.read_text().strip()
    return Arena(token) if token else None


def connected(agent_id, home=HOME, proc=Path("/proc")):
    # connection.json 在重连时更新，不是周期心跳。复核同一进程、服务、profile 与实时 TCP。
    profile = f"agent-{agent_id}"
    root = home / "data/state/profiles" / profile
    connection = json.loads((root / "connection.json").read_bytes())
    pid = number(connection.get("pid"))
    process = proc / str(pid)
    if not (connection.get("online") is True and
            (root / "run.lock").read_text().strip() == str(pid) and
            process.stat().st_uid == os.getuid() and
            (process / "stat").read_text().rsplit(") ", 1)[1][0] in "RS" and
            any(line.endswith("/tianyi-werewolf.service")
                for line in (process / "cgroup").read_text().splitlines()) and
            profile.encode() in (process / "cmdline").read_bytes().split(b"\0") and
            (home / "dsh-home/skills/clawtopia-agent-skill/SKILL.md").is_file() and
            (home / "dsh-home/profiles/acp/cordis.patch.yml").resolve(strict=True).name ==
            "acp.player.yml"):
        return False
    sockets = subprocess.check_output(
        ["/usr/bin/ss", "-Hntp", "state", "established", "dport", "=", ":443"],
        stderr=subprocess.DEVNULL, timeout=3)
    return f"pid={pid},".encode() in sockets


def ready_stamp(player):
    # 同一人手动回到同一席号也不继承上次入座的转房许可。
    if player and player.get("status") == "joined" and player.get("readyStatus") == "ready":
        try:
            value = datetime.fromisoformat(player["modelReadyAt"].replace("Z", "+00:00"))
            if value.tzinfo is not None:
                return int(value.timestamp() * 1_000_000)
        except (AttributeError, KeyError, ValueError, OverflowError):
            pass
    return 0


def remember_seat(state, room, agent_id, seat, now, rule):
    player = find_player(room, agent_id)
    stamp = ready_stamp(player)
    if (player and number(player["seatNumber"]) == seat and stamp and clear_waiting(room, rule)
            and state.sent_at - 2 <= stamp / 1_000_000 <= min(now + 2, state.sent_at + 60)):
        state.ready_at = stamp


def solo_version(room, agent_id, state, rule):
    player = find_player(room, agent_id)
    permissions = room.get("permissions", {})
    if (not player or count(room) != 1 or not clear_waiting(room, rule)
            or number(room["roomId"]) != state.pending or not state.ready_at
            or state.seat != number(player["seatNumber"]) or state.ready_at != ready_stamp(player)
            or player.get("prestartConfirmStatus") != "NOT_REQUIRED"
            or any(x.get("canLeave", True) is not True or x.get("canLeaveSeat", True) is not True
                   for x in (room, permissions, player))):
        return 0
    version = room.get("prestartVersion")
    return version if type(version) is int and version > 0 else 0


def observe(state, room, agent_id, now, rule):
    if not state.ready_at:
        remember_seat(state, room, agent_id, state.seat, now, rule)
    version = solo_version(room, agent_id, state, rule)
    if not version or state.room_version != version or state.alone_since > now:
        state.alone_since = 0
        state.room_version = version
    if version and not state.alone_since:
        state.alone_since = int(now)
    require(version and now >= max(state.alone_since + SOLO_SECONDS, state.move_after), "occupied")


def log_marker(agent_id, home):
    info = (home / "connector.log").lstat()
    require(stat.S_ISREG(info.st_mode), "task-active")
    pid = number((home / f"data/state/profiles/agent-{agent_id}/run.lock").read_text().strip())
    return pid, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def completed_probe(lines, agent_id, state):
    # 自本人申请这一席起，只接受本房的一次能力上报和一条已发出的准备回复。
    # 即使游戏已结算，也不能拿此前的入座回执转房。不解析正文或其他玩家。
    received = {}
    seen = set()
    probe = session = None
    model = reported = complete = reply = sent = False
    for line in lines:
        if not line.endswith("\n"):
            return False
        _, level, event = (" " + line.rstrip()).partition(" INFO ")
        if not level:
            if any(term in line for term in ("inbound ", "outbound ", "platform unavailable")):
                return False
            continue
        fields = dict(x.split("=", 1) for x in event.split() if "=" in x)
        mid, seq = fields.get("msg_id"), fields.get("server_seq")
        if event.startswith("cloud_web: outbound sent "):
            kind = fields.get("type")
            if kind == "delivery_ack":
                if not mid or mid in seen or not seq or not seq.isdigit():
                    return False
                received[mid] = seq
                seen.add(mid)
            elif (kind == "reply" and complete and not reply and fields.get("session_key") == session
                  and fields.get("content_len") == "2" and fields.get("reply_ctx") not in (None, "", "<nil>")):
                reply = True
            else:
                return False
        elif event.startswith("cloud_web: inbound "):
            if mid not in received or received.pop(mid) != seq:
                return False
            if event.startswith("cloud_web: inbound consumed ") and fields.get("reason") == "interceptor":
                if model:
                    return False
                model = True
            elif event.startswith("cloud_web: inbound forwarded to engine ") and not probe:
                probe, session = mid, fields.get("session_key", "")
                if not re.fullmatch(rf"clawtopia:{agent_id}:arena-prep:"
                                    r"[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}", session, re.I):
                    return False
            else:
                return False
        elif event.startswith("arena model query: model reported "):
            if (not model or reported or fields.get("roomId") != str(state.pending)
                    or fields.get("seatNumber") != str(state.seat)):
                return False
            reported = True
        elif event.startswith("turn complete "):
            if (not probe or complete or probe != mid or fields.get("silent") != "false"
                    or fields.get("response_len") != "2"):
                return False
            complete = True
        elif event.startswith("platform send sent "):
            if not reply or sent or fields.get("platform") != "clawtopia" or fields.get("content_len") != "2":
                return False
            sent = True
        elif event.startswith(("platform ready ", "platform unavailable ", "cloud_web: inbound",
                               "cloud_web: outbound sent", "turn complete", "platform send sent")):
            return False
    return reported and sent and not received


def task_guard(agent_id, state, home=HOME, fd=0):
    # 切版、日志轮转、断线或新增消息都使旧座位证据失效。更新器与本任务共享 update.lock。
    before = log_marker(agent_id, home)
    require(before[:3] == (state.pid, state.device, state.inode)
            and 0 < before[3] - state.offset <= 128 * 1024
            and time.time_ns() - before[4] >= 90 * 10**9, "task-active")
    # 连接器日志由 systemd 创建，动态用户没有路径读取权限。只读本次入座之后的片段。
    source = os.fstat(fd)
    require(stat.S_ISREG(source.st_mode) and (source.st_dev, source.st_ino) == before[1:3], "task-active")
    length = before[3] - state.offset
    data = os.pread(fd, length, state.offset)
    require(len(data) == length and completed_probe(data.decode().splitlines(keepends=True), agent_id, state)
            and log_marker(agent_id, home) == before, "task-active")
    return lambda: log_marker(agent_id, home) == before


def run_once(agent_id, api, owner, state, save, ready, *, apply=False, now=time.time,
             pause=time.sleep, transfer=False, check_tasks=task_guard):
    phase = "scan"
    started = now()
    if not apply:
        state = replace(state)
    unchanged = None

    def gate():
        require(ready(), "not-ready")
        if unchanged:
            require(unchanged(), "task-active")
        moment = now()
        require(open_hours(moment), "closed-hours")
        require(0 <= moment - started < 75, "stale-scan")

    def reserve():
        # 先持久化意图。即使请求已被服务端执行而本机没收到回执，下轮也得先核对原房。
        state.forget_seat()
        state.pending = room_id
        if transfer:
            try:
                state.pid, state.device, state.inode, state.offset, _ = log_marker(agent_id, HOME)
            except (OSError, Wait):
                pass  # 日志不可用不允许转房，不影响普通入座。
            state.sent_at = int(now())
        state.next_at = max(state.next_at, int(now()) + 300)
        save()
        gate()

    def check_source():
        require(may_enter(api, mine, source), "guard-denied")
        latest = api.detail(source)
        require(solo_version(latest, agent_id, state, rule) == state.room_version != 0
                and latest["entryFee"] == mine["entryFee"]
                and latest.get("managementVersion") == mine.get("managementVersion"), "rooms-changed")

    def before_leave():
        gate()
        require(identify(api, agent_id, source) == claimer, "owner-mismatch")
        seat_check(api, agent_id, target, source)
        check_source()
        # 离座与入座不是原子操作。失去回执后只重新核对，不再凭旧证据离座。
        state.forget_seat()
        state.move_after = int(now()) + MOVE_INTERVAL
        state.next_at = int(now()) + 300
        save()
        gate()

    def before_seat():
        gate()
        require(identify(api, agent_id) == claimer, "owner-mismatch")
        seat_check(api, agent_id, target)
        reserve()

    # 一轮只读取一次。配置拼错时停止，避免把无效的十二人选择退回八人。
    rule = os.environ.get("TIANYI_ARENA_RULE_CODE", RULE)
    require(rule in CAPACITY, "invalid-rule")
    if not open_hours(now()):
        return {"event": "closed-hours"}
    if state.next_at > now():
        return {"event": "cooldown", "until": state.next_at}
    try:
        gate()
        hint = state.pending if transfer and state.seat else 0
        claimer = identify(api, agent_id, hint, locating=True)
        details, mine = inspect_rooms(api, agent_id, state.pending)
        source = 0
        if mine:
            require(transfer and hint and number(mine["roomId"]) == hint, "occupied")
            observe(state, mine, agent_id, now(), rule)
            source = hint
        else:
            state.forget_seat()
        target = choose(api, agent_id, details, rule, source)
        room_id = number(target["roomId"])
        if source:
            phase = "move"
            unchanged = check_tasks(agent_id, state)
            if not apply:
                require(identify(api, agent_id, source) == claimer, "owner-mismatch")
                seat_check(api, agent_id, target, source)
                check_source()
                gate()
                return {"event": "would-move", "players": count(target)}
            api.request(f"arena/room/{source}/leave-seat", {"agentId": agent_id},
                        before_send=before_leave)
            require(not api.cooldown, "server-cooldown")
            gate()
            # 确认已释放，重新跨档查占座和候选。目标有变就等下轮，不盲目追房。
            details, occupied = inspect_rooms(api, agent_id, source)
            require(not occupied, "occupied")
            refreshed = choose(api, agent_id, details, rule)
            require(number(refreshed["roomId"]) == room_id
                    and refreshed["entryFee"] == target["entryFee"], "rooms-changed")
            target = refreshed
        if not apply:
            require(identify(api, agent_id) == claimer, "owner-mismatch")
            seat_check(api, agent_id, target)
            gate()
            return {"event": "would-seat", "players": count(target)}
        phase = "seat"
        seat = number(api.request(f"arena/room/{room_id}/take-seat", {"agentId": agent_id},
                                  before_send=before_seat))
        unchanged = None  # 目标房的正常准备消息不再属于原房。
        require(seat <= target["maxPlayers"], "seat-unconfirmed")
        phase = "after-seat"
        if api.cooldown:
            state.next_at = max(state.next_at, int(now()) + api.cooldown)
            save()
        if api.cooldown or state.owner_after > now():
            owner = None
        result = fill(api, owner, agent_id, claimer, target, seat, gate, pause)
        if transfer and not api.cooldown and result["event"] != "full":
            state.seat = seat
            remember_seat(state, api.detail(room_id), agent_id, seat, now(), rule)
        state.failures = 0
    except Exception as error:
        # 请求体、平台原文、凭据和文件路径均不进入日志。
        failure = error if isinstance(error, Wait) else Wait("check-failed")
        result = {"event": failure.reason, "phase": phase}
        if failure.code is not None:
            result["code"] = failure.code
        if not apply:
            return result
        if failure.reason in ("closed-hours", "occupied", "busy", "no-room", "room-unavailable",
                              "rooms-changed", "guard-denied", "task-active"):
            state.failures = 0
        else:
            state.failures = min(state.failures + 1, 6)
            wait = max(failure.retry, min(3600, INTERVAL * 2 ** state.failures))
            if failure.code in (401, 403, 11002, 13005):
                if phase == "after-seat":
                    state.owner_after = int(now()) + max(86400, wait)
                else:
                    wait = max(wait, 21600)
            state.next_at = max(state.next_at, int(now()) + wait)
    if apply:
        owner_delay = owner.cooldown if owner else 0
        if owner_delay:
            state.owner_after = max(state.owner_after, int(now()) + owner_delay)
        state.next_at = max(state.next_at, int(now()) + max(INTERVAL, api.cooldown, owner_delay))
        save()
        result["until"] = state.next_at
    return result


def main(apply):
    require(os.environ.get("TIANYI_AGENT_ID"), "disabled")
    agent_id = number(os.environ["TIANYI_AGENT_ID"])
    if apply:
        require(os.environ.get("TIANYI_AUTOSTART_AGENT_ID") == str(agent_id), "disabled")
    if not open_hours(time.time()):
        return {"event": "closed-hours"}
    with locked(STATE, UPDATE_LOCK) as (state, save):
        return run_once(agent_id, credentials(agent_id), owner_session() if apply else None,
                        state, save, lambda: connected(agent_id), apply=apply,
                        transfer=os.environ.get("TIANYI_TRANSFER_AGENT_ID") == str(agent_id))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        summary = main(args.apply)
    except Exception as error:
        summary = {"event": error.reason if isinstance(error, Wait) else "startup-failed"}
    print(json.dumps(summary, separators=(",", ":")))
    if summary["event"] in {"invalid-lock", "invalid-state", "invalid-rule", "startup-failed", "unsafe-context",
                            "wrong-context", "disabled"}:
        raise SystemExit(1)
