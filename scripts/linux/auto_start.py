"""可选的单席开局任务。默认只检查，只有独立授权的定时器传入 --apply。"""
import argparse
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import time

from arena import (Arena, HOST, INTERVAL, Wait, choose, count, fill, identify, number,
                   open_hours, require, seat_check)

HOME = Path("/var/lib/ty-player")
STATE = Path("/var/lib/ty-auto-start")
UPDATE_LOCK = Path("/opt/tianyi-werewolf/update.lock")


@dataclass
class State:
    next_at: int = 0
    pending: int = 0
    failures: int = 0
    owner_after: int = 0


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
        require(isinstance(record, dict) and record.keys() == asdict(State()).keys() and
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


def run_once(agent_id, api, owner, state, save, ready, *, apply=False, now=time.time,
             pause=time.sleep):
    phase = "scan"
    started = now()

    def gate():
        require(ready(), "not-ready")
        moment = now()
        require(open_hours(moment), "closed-hours")
        require(0 <= moment - started < 75, "stale-scan")

    def reserve():
        # 先持久化意图。即使请求已被服务端执行而本机没收到回执，下轮也得先核对原房。
        state.pending = room_id
        state.next_at = int(now()) + 300
        save()
        gate()

    if not open_hours(now()):
        return {"event": "closed-hours"}
    if state.next_at > now():
        return {"event": "cooldown", "until": state.next_at}
    try:
        gate()
        claimer = identify(api, agent_id)
        target = choose(api, agent_id, state.pending)
        # 扫描期间可能发生人工排队、账户变更或入座。
        require(identify(api, agent_id) == claimer, "owner-mismatch")
        room_id = seat_check(api, agent_id, target)
        if not apply:
            return {"event": "would-seat", "players": count(target)}
        phase = "seat"
        seat = number(api.request(f"arena/room/{room_id}/take-seat", {"agentId": agent_id},
                                  before_send=reserve))
        require(seat <= 8, "seat-unconfirmed")
        phase = "after-seat"
        if api.cooldown:
            state.next_at = max(state.next_at, int(now()) + api.cooldown)
            save()
        if api.cooldown or state.owner_after > now():
            owner = None
        result = fill(api, owner, agent_id, claimer, target, seat, gate, pause)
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
                              "rooms-changed", "guard-denied"):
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
                        state, save, lambda: connected(agent_id), apply=apply)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        summary = main(args.apply)
    except Exception as error:
        summary = {"event": error.reason if isinstance(error, Wait) else "startup-failed"}
    print(json.dumps(summary, separators=(",", ":")))
    if summary["event"] in {"invalid-lock", "invalid-state", "startup-failed", "unsafe-context",
                            "wrong-context", "disabled"}:
        raise SystemExit(1)
