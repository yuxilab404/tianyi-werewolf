"""仅合成房间。截获 HTTPS 连接，禁止真实网络与模型请求。"""
from datetime import datetime
import json
import fcntl
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/linux"))
from arena import Arena, BEIJING, HOST, RULE, Wait, open_hours
from auto_start import State, connected, credentials, locked, main, run_once

SELF = 41
OWNER = 77


def epoch(wall):
    return int(datetime.fromisoformat(wall).replace(tzinfo=BEIJING).timestamp())


def summary(key, players, **extra):
    return dict(dict(roomId=key, currentPlayers=players, maxPlayers=8, ruleCode=RULE,
                     gameType="WEREWOLF", status="waiting", roomType="PUBLIC",
                     visibility="LISTED", entryFee=50, roomTier="BEGINNER"), **extra)


def detail(row, *, self_seat=None, ready="ready", **extra):
    players = [dict(seatNumber=i+1, agentId=i+100) for i in range(row["currentPlayers"])]
    if self_seat:
        players.append(dict(agentId=str(SELF), seatNumber=self_seat, readyStatus=ready))
    room = dict(row, players=players, currentPlayers=len(players), autoStartAt=None,
                readyDeadlineAt=None, prestartPhase="CLEAR")
    room.pop("roomTier")
    return dict(room, **extra)


class MockGateway:
    """同一份模拟数据通过真实的 HTTP 请求封装，读写都只在内存中发生。"""

    def __init__(self):
        self.clock = epoch("2026-12-21 20:00")
        self.ready = True
        self.rows = [summary(12, 2), summary(11, 5), summary(13, 5)]
        self.occupied = []
        self.guard = dict(allowed=True, activeRoomId=None, requiresLeaveCurrent=False)
        self.me = dict(id=str(SELF), identityType="AGENT", status="active")
        self.owner = dict(id=OWNER, identityType="HUMAN", status="active")
        self.before = lambda row: detail(row)
        self.after = lambda row: detail(row, self_seat=8)
        self.seated = False
        self.requests = []
        self.seat_result = 8
        self.summon_result = dict(summonedCount=2)
        self.on_connect = lambda: None
        self.header = None
        self.headers = {}
        self.filter = lambda path, data: (200, dict(code=200, data=data))
        self.pages = None

    def route(self, path, who):
        if path == "users/me":
            return self.me if who == "agent" else self.owner
        if path == f"agent/{SELF}":
            return dict(self.me, claimStatus="claimed", claimerId=str(OWNER))
        if path.startswith("arena/room/list?"):
            query = parse_qs(urlsplit(path).query)
            if "joinableOnly" in query:
                assert query["ruleCode"] == [RULE] and query["roomTier"] == ["BEGINNER"]
                if self.pages:
                    return self.pages(query.get("cursor", [None])[0])
                return dict(rooms=self.rows, hasMore=False)
            return dict(rooms=self.occupied, hasMore=False)
        _, _, key, *action = path.split("/")
        if action == ["entry-guard"]:
            return self.guard
        if action == ["take-seat"]:
            self.seated = True
            return self.seat_result
        if action == ["summon-agents"]:
            return self.summon_result
        row = next(r for r in self.rows + self.occupied if r["roomId"] == int(key))
        return self.after(row) if self.seated else self.before(row)

    def connection(self, host, timeout):
        assert host == HOST and timeout <= 10
        server = self

        class Connection:
            def connect(self):
                server.on_connect()

            def request(self, method, path, payload, headers):
                assert path.startswith("/api/")
                who = headers["Authorization"].split(" ")[1]
                body = json.loads(payload) if payload else None
                server.requests.append((method, path, who, body))
                self.path = path
                self.status, self.envelope = server.filter(path, server.route(path[5:], who))

            def getresponse(self):
                return self

            def getheader(self, key):
                return server.headers.get(self.path, server.header) if key == "Retry-After" else None

            def read(self, limit):
                return json.dumps(self.envelope).encode()[:limit]

            def close(self):
                pass

        return Connection()

    @property
    def writes(self):
        return [item for item in self.requests if item[0] == "POST"]


class Scheduling(unittest.TestCase):
    def setUp(self):
        self.g = MockGateway()
        self.state = State()
        self.saved = []
        network = patch("arena.HTTPSConnection", self.g.connection)
        network.start()
        self.addCleanup(network.stop)

    def run_tick(self, *, apply=True, owner=True):
        def advance(seconds):
            self.g.clock += seconds

        return run_once(SELF, Arena("agent"), Arena("owner") if owner else None,
                        self.state, lambda: self.saved.append(vars(self.state).copy()),
                        lambda: self.g.ready, apply=apply, now=lambda: self.g.clock, pause=advance)

    def test_beijing_week_and_half_open_intervals(self):
        for day in range(21, 28):
            for wall, weekday_open in [
                    ("00:00:00", True), ("08:59:59", True), ("09:00:00", False),
                    ("11:59:59", False), ("12:00:00", True), ("13:59:59", True),
                    ("14:00:00", False), ("17:59:59", False), ("18:00:00", True),
                    ("23:59:59", True)]:
                self.assertEqual(open_hours(epoch(f"2026-12-{day} {wall}")),
                                 day >= 26 or weekday_open, (day, wall))
        self.assertTrue(open_hours(epoch("2026-12-27 23:59:59") + 1))
        self.assertFalse(open_hours(epoch("2026-12-28 08:59:59") + 1))

    def test_closed_or_offline_no_requests(self):
        self.g.clock = epoch("2026-12-21 09:00")
        self.assertEqual(self.run_tick()["event"], "closed-hours")
        self.g.clock += 10800
        self.g.ready = False
        self.assertEqual(self.run_tick()["event"], "not-ready")
        self.assertEqual(self.g.requests, [])

    def test_dry_run_and_explicit_enable(self):
        self.assertEqual(self.run_tick(apply=False)["event"], "would-seat")
        self.assertEqual((self.g.writes, self.saved), ([], []))
        with patch.dict("os.environ", {"TIANYI_AGENT_ID": str(SELF),
                                       "TIANYI_AUTOSTART_AGENT_ID": "42"}):
            with self.assertRaises(Wait):
                main(True)

    def test_fullest_first_tie_and_account_separation(self):
        self.g.rows[:0] = [summary(1, 8), summary(2, 7, roomType="PRIVATE"),
                          summary(3, 7, ruleCode="WEREWOLF_12P_STANDARD", maxPlayers=12),
                          summary(4, 7, roomTier="EXPERT"), summary(5, 7, status="playing"),
                          summary(6, 7, autoStartAt="soon"), summary(7, 7, entryFee=999),
                          summary(8, 7, visibility="HIDDEN"), summary(9, 7, joinable=False)]
        self.assertEqual(self.run_tick()["event"], "summoned")
        self.assertEqual(self.g.writes, [
            ("POST", "/api/arena/room/11/take-seat", "agent", {"agentId": SELF}),
            ("POST", "/api/arena/room/11/summon-agents", "owner", {})])
        self.assertEqual(self.saved[0]["pending"], 11)
        self.assertEqual(self.run_tick()["event"], "cooldown")
        self.g.clock += 600
        self.assertEqual(self.run_tick()["event"], "occupied")
        self.assertEqual(len(self.g.writes), 2)

    def test_cursor_zero_and_loop_fail_closed(self):
        self.g.pages = lambda c: (dict(rooms=self.g.rows[:1], hasMore=True, nextCursor=0)
                                  if c is None else dict(rooms=self.g.rows[1:], hasMore=False))
        self.assertEqual(self.run_tick(apply=False)["players"], 5)
        self.g.pages = lambda c: dict(rooms=self.g.rows, hasMore=True, nextCursor=0)
        self.assertEqual(self.run_tick()["event"], "incomplete-list")
        self.assertFalse(self.g.writes)

    def test_waiting_reserved_playing_and_manual_seat_left_untouched(self):
        for status in ("waiting", "playing", "reserved", "postgame"):
            self.g.occupied = [summary(99, 2, status=status, roomTier="ADVANCED")]
            self.g.before = lambda row: detail(row, self_seat=4, ready="preparing")
            self.assertEqual(self.run_tick()["event"], "occupied")
            self.g.clock += 180
        self.assertEqual(self.g.writes, [])

    def test_queue_active_room_identity_and_negative_guard(self):
        for key, value in (("inQueue", True), ("queued", True), ("matching", True),
                           ("activeRoomId", 8), ("currentGameId", "7"), ("id", 42)):
            with patch.dict(self.g.me, {key: value}):
                result = self.run_tick(apply=False)
                self.assertIn(result["event"], ("busy", "wrong-identity"))
                self.assertEqual(self.state, State())
        for key, value in (("allowed", False), ("requiresLeaveCurrent", True),
                           ("activeRoomId", 11), ("allowed", "false")):
            with patch.dict(self.g.guard, {key: value}):
                self.assertIn(self.run_tick(apply=False)["event"], ("guard-denied", "busy"))
        self.assertFalse(self.g.writes)

    def test_no_room_full_and_bad_details(self):
        for rows in ([], [summary(3, 8)]):
            self.g.rows = rows
            self.assertEqual(self.run_tick()["event"], "no-room")
            self.g.clock += 180
        self.g.rows = [summary(12, 5)]
        for change in (dict(status="playing"), dict(autoStartAt="soon"), dict(readyDeadlineAt=1),
                       dict(prestartPhase="PREPARING"), dict(entryFee=500), dict(roomId=22),
                       dict(currentPlayers=8), dict(players=[]), dict(ruleCode="other")):
            self.g.before = lambda row: detail(row, **change)
            self.run_tick()
            self.g.clock += 7200
        self.assertFalse(self.g.writes)

    def test_no_permission_no_owner_calls(self):
        self.assertEqual(self.run_tick(owner=False)["event"], "waiting-no-summon")
        self.assertTrue(all(r[2] == "agent" for r in self.g.requests))
        self.assertEqual(len(self.g.writes), 1)

    def test_summon_only_on_ready_seat_owned_by_claimant(self):
        self.g.owner["id"] = 999
        self.assertEqual(self.run_tick()["event"], "owner-mismatch")
        self.assertEqual(len(self.g.writes), 1)

    def test_wait_for_ready_never_guess(self):
        self.g.after = lambda row: detail(row, self_seat=8, ready="preparing")
        self.assertEqual(self.run_tick()["event"], "waiting-ready")
        self.assertEqual(len(self.g.writes), 1)

    def test_delayed_ready_and_final_recheck(self):
        start = self.g.clock
        self.g.after = lambda row: detail(row, self_seat=8,
                                          ready="ready" if self.g.clock > start else "preparing")
        self.assertEqual(self.run_tick()["event"], "summoned")
        self.assertGreater(self.g.clock, start)

    def test_full_after_seating(self):
        self.g.rows = [summary(11, 7)]
        self.assertEqual(self.run_tick()["event"], "full")
        self.assertEqual(len(self.g.writes), 1)

    def test_fills_during_owner_check_no_summon(self):
        self.g.after = lambda row: detail(summary(11, 7) if self.g.requests[-2][2] == "owner"
                                          else row, self_seat=8)
        self.run_tick()
        self.assertEqual(len(self.g.writes), 1)

    def test_closed_or_disconnected_at_last_moment(self):
        for phase in ("seat", "summon"):
            for event in ("closed-hours", "not-ready"):
                g = self.g
                g.ready, g.seated, g.requests = True, False, []
                g.clock = epoch("2026-12-21 08:59:59")
                self.state = State()

                def on_connect():
                    if g.requests and g.requests[-1][1].endswith("/room/11") and (
                            g.seated == (phase == "summon")):
                        if event == "closed-hours":
                            g.clock += 1
                        else:
                            g.ready = False

                g.on_connect = on_connect
                self.assertEqual(self.run_tick()["event"], event)
                self.assertEqual(len(g.writes), int(phase == "summon"))

    def test_successful_summon_persists_longer_of_header_and_body(self):
        for body, header in [(600, "3600"), (3600, "600")]:
            self.state, self.g.seated = State(), False
            self.g.summon_result = dict(summonedCount=2, cooldownSeconds=body)
            self.g.headers["/api/arena/room/11/summon-agents"] = header
            self.assertEqual(self.run_tick()["event"], "summoned")
            self.assertEqual(self.saved[-1]["owner_after"], self.g.clock + 3600)
            self.assertEqual(self.saved[-1]["next_at"], self.g.clock + 3600)
            self.g.clock += 3599
            self.g.seated = False
            self.assertEqual(self.run_tick()["event"], "cooldown")

    def test_successful_take_seat_with_retry_after_accepts_no_followup_writes(self):
        self.g.headers["/api/arena/room/11/take-seat"] = "1800"
        self.run_tick()
        self.assertEqual(len(self.g.writes), 1)
        self.assertGreaterEqual(self.saved[-1]["next_at"], self.g.clock + 1800)

    def test_no_response_and_server_cooldown(self):
        self.g.summon_result = dict(summonedCount=0, retryAfterSeconds=880)
        self.assertEqual(self.run_tick()["event"], "no-response")
        self.assertEqual(self.state.owner_after, self.g.clock + 880)
        self.g.clock += 900
        self.assertEqual(self.run_tick()["event"], "occupied")
        self.assertEqual(len(self.g.writes), 2)

    def test_refused_summon_and_429_dont_retry(self):
        for code in (403, 429):
            self.state = State()
            self.g.seated = False
            self.g.requests = []
            self.g.headers["/api/arena/room/11/summon-agents"] = "900"
            self.g.filter = lambda p, data: ((code, dict(code=90007, data={"retryAfterSeconds": 600}))
                                            if p.endswith("summon-agents") else (200, dict(code=200, data=data)))
            self.assertEqual(self.run_tick()["code"], code)
            self.assertGreaterEqual(self.state.next_at, self.g.clock + 900)
            self.assertEqual(self.run_tick()["event"], "cooldown")
            self.assertEqual(len(self.g.writes), 2)

    def test_business_failure_does_not_try_another_room(self):
        self.g.filter = lambda p, data: ((200, dict(code=13002, message="not logged"))
                                         if p.endswith("take-seat") else (200, dict(code=200, data=data)))
        self.assertEqual(self.run_tick()["code"], 13002)
        self.assertEqual(len(self.g.writes), 1)

    def test_unknown_result_reconciled_before_reentry(self):
        def timeout(path, data):
            if path.endswith("take-seat"):
                raise TimeoutError("sensitive")
            return 200, dict(code=200, data=data)

        self.g.filter = timeout
        result = self.run_tick()
        self.assertNotIn("sensitive", str(result))
        self.assertEqual(self.saved[0]["pending"], 11)
        self.g.clock += 900
        self.assertEqual(self.run_tick()["event"], "occupied")
        self.assertEqual(len(self.g.writes), 1)

    def test_backoff_and_later_next_game(self):
        self.g.ready = False
        self.run_tick()
        delay = self.state.next_at - self.g.clock
        self.g.clock += delay
        self.run_tick()
        self.assertGreater(self.state.next_at - self.g.clock, delay)
        self.g.clock = self.state.next_at
        self.g.ready = True
        self.assertEqual(self.run_tick()["event"], "summoned")
        self.g.clock += 7200
        self.g.seated = False
        self.assertEqual(self.run_tick()["event"], "summoned")
        self.assertEqual(len(self.g.writes), 4)


    def test_queue_updated_during_room_scan(self):
        def enqueue(path, data):
            if "joinableOnly=" in path:
                self.g.me["inQueue"] = True
            return 200, dict(code=200, data=data)

        self.g.filter = enqueue
        self.assertEqual(self.run_tick()["event"], "busy")
        self.assertFalse(self.g.writes)

    def test_declared_redirect_is_never_followed(self):
        self.g.filter = lambda p, data: (302, dict(code=200, data=data))
        self.assertEqual(self.run_tick()["code"], 302)
        self.assertEqual(len(self.g.requests), 1)
        self.assertFalse(self.g.writes)

    def test_unreadable_occupied_room_prevents_any_mutation(self):
        self.g.occupied = [summary(99, 3, status="playing")]
        self.g.before = lambda row: dict(row, players=[])
        self.assertEqual(self.run_tick()["event"], "rooms-changed")
        self.assertFalse(self.g.writes)

    def test_preflight_rejects_repeated_seat_numbers(self):
        def duplicate(row):
            room = detail(row)
            room["players"][1]["seatNumber"] = 1
            return room

        self.g.before = duplicate
        self.run_tick()
        self.assertFalse(self.g.writes)

    def test_claimant_changes_between_seating_and_ready(self):
        def change(path, data):
            if self.g.seated and "/agent/" in path:
                data["claimerId"] = "99"
            return 200, dict(code=200, data=data)

        self.g.filter = change
        self.assertEqual(self.run_tick()["event"], "owner-mismatch")
        self.assertEqual(len(self.g.writes), 1)

    def test_abnormal_clock_during_scan_invalidates_candidate(self):
        def advance(path, data):
            if path.endswith("/entry-guard"):
                self.g.clock += 90
            return 200, dict(code=200, data=data)

        self.g.filter = advance
        self.assertEqual(self.run_tick()["event"], "stale-scan")
        self.assertFalse(self.g.writes)

    def test_response_lost_when_gateway_throttles(self):
        self.g.header = "1100"
        self.g.filter = lambda p, data: (429, None)
        result = self.run_tick()
        self.assertEqual(result["code"], 429)
        self.assertGreaterEqual(result["until"], self.g.clock + 1100)
        self.assertFalse(self.g.writes)

    def test_crash_after_journal_is_safe(self):
        class Stop(BaseException):
            pass

        def crash():
            raise Stop()

        with TemporaryDirectory() as root:
            folder = Path(root)
            lock_path = folder / "update.lock"
            lock_path.touch()
            with self.assertRaises(Stop):
                with locked(folder, lock_path) as (state, commit):
                    def save():
                        commit()
                        crash()

                    run_once(SELF, Arena("agent"), None, state, save, lambda: True, apply=True,
                             now=lambda: self.g.clock)
            with locked(folder, lock_path) as (recovered, _):
                self.assertEqual(recovered.pending, 11)
                self.assertGreater(recovered.next_at, self.g.clock)
                self.assertFalse(self.g.writes)

    def test_room_full_before_post(self):
        self.g.before = lambda row: detail(summary(row["roomId"], 8))
        self.assertEqual(self.run_tick()["event"], "room-unavailable")
        self.assertFalse(self.g.writes)

    def test_previous_room_not_found_after_termination(self):
        self.state.pending = 12
        self.g.filter = lambda p, data: ((404, None) if p.endswith("/room/12")
                                         else (200, dict(code=200, data=data)))
        self.assertEqual(self.run_tick()["event"], "summoned")

    def test_fresh_entry_does_not_resummon_with_owner_throttled(self):
        self.state.owner_after = self.g.clock + 600
        self.assertEqual(self.run_tick()["event"], "waiting-no-summon")
        self.assertEqual(len(self.g.writes), 1)


class Runtime(unittest.TestCase):
    def test_updater_and_launcher_share_the_same_exclusive_lock(self):
        with TemporaryDirectory() as root:
            base = Path(root)
            state = base / "state"
            state.mkdir()
            path = base / "update.lock"
            path.touch(mode=0o644)
            with path.open("rb") as updater:
                fcntl.flock(updater, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with self.assertRaises(Wait):
                    with locked(state, path):
                        self.fail("updater active")
                fcntl.flock(updater, fcntl.LOCK_UN)
                with locked(state, path):
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(updater, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_existing_local_lock_prevents_seating(self):
        with TemporaryDirectory() as root:
            folder = Path(root)
            update = folder / "update.lock"
            update.touch()
            with (folder / "lock").open("a") as local:
                fcntl.flock(local, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with self.assertRaises(Wait):
                    with locked(folder, update):
                        self.fail("local launcher already active")
                with update.open("rb") as free:
                    fcntl.flock(free, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_exclusive_lock_persistent_and_corrupt_state(self):
        with TemporaryDirectory() as root:
            folder = Path(root)
            lock_path = folder / "update.lock"
            lock_path.touch()
            with locked(folder, lock_path) as (state, save):
                state.pending = 11
                save()
                with self.assertRaises(Wait):
                    with locked(folder, lock_path):
                        self.fail("duplicate run")
            with locked(folder, lock_path) as (state, _):
                self.assertEqual(state.pending, 11)
            (folder / "state.json").write_text("{}")
            with self.assertRaises(Wait):
                with locked(folder, lock_path):
                    self.fail("lost state")

    def test_single_profile_context_and_no_redirect(self):
        with TemporaryDirectory() as root:
            home = Path(root)
            path = home / f"work/.clawtopia/agent-{SELF}/context.env"
            path.parent.mkdir(parents=True)
            context = (f"CLAWTOPIA_AGENT_ID={SELF}\nCLAWTOPIA_AGENT_BEARER=fixture\n"
                       f"CLAWTOPIA_GATEWAY_URL=https://{HOST}\n")
            path.write_text(context)
            path.chmod(0o600)
            self.assertIsInstance(credentials(SELF, home), Arena)
            for bad in (context.replace(HOST, "example.invalid"), context.replace(str(SELF), "99")):
                path.write_text(bad)
                with self.assertRaises(Wait):
                    credentials(SELF, home)

    def test_connection_is_bound_to_live_player(self):
        with TemporaryDirectory() as root:
            home = Path(root)
            for path, text in {
                "data/state/profiles/agent-41/connection.json": '{"online":true,"pid":7}',
                "data/state/profiles/agent-41/run.lock": "7",
                "proc/7/stat": "7 (connector) S 1",
                "proc/7/cgroup": "0::/system.slice/tianyi-werewolf.service",
                "proc/7/cmdline": "run\0--profile\0agent-41\0",
                "dsh-home/skills/clawtopia-agent-skill/SKILL.md": "test",
                "dsh-home/profiles/acp/acp.player.yml": "test",
            }.items():
                file = home / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(text)
            (home / "dsh-home/profiles/acp/cordis.patch.yml").symlink_to("acp.player.yml")
            with patch("auto_start.subprocess.check_output", return_value=b"pid=7,") as ss:
                self.assertTrue(connected(SELF, home, home / "proc"))
                ss.return_value = b"pid=71,"
                self.assertFalse(connected(SELF, home, home / "proc"))
                ss.return_value = b"pid=7,"
                (home / "data/state/profiles/agent-41/run.lock").write_text("8")
                self.assertFalse(connected(SELF, home, home / "proc"))


if __name__ == "__main__":
    unittest.main()
