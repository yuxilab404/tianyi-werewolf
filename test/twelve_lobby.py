"""与八人用例共用内存网关。仅回放合成的列表、详情和席位回执。"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

if sys.platform == "win32":
    # 本组只跑内存中的调度轮次，Linux 独占锁由 test_auto_start.py 单独覆盖。
    from types import ModuleType
    sys.modules["fcntl"] = ModuleType("fcntl")

import test_auto_start as fake
from test_auto_start import summary
from arena import Arena, RULE, Wait
from auto_start import State, run_once
with patch.object(sys, "path", [str(Path(__file__).resolve().parents[1] / "scripts/release"), *sys.path]):
    from seat import Lobby as UpdateLobby

TWELVE = "WEREWOLF_12P_STANDARD"
SETTING = "TIANYI_ARENA_RULE_CODE"


def twelve(key, players, **extra):
    return summary(key, players, ruleCode=TWELVE, maxPlayers=12) | extra


class Lobby(unittest.TestCase):
    def tick(self, gateway, rule=TWELVE, state=None):
        env = {} if rule is None else {SETTING: rule}
        with (patch.dict("os.environ", env, clear=True),
              patch.object(gateway, "expected_rule", rule if rule is not None else RULE),
              patch("arena.HTTPSConnection", gateway.connection)):
            return run_once(fake.SELF, Arena("agent"), Arena("owner"), state or State(),
                            lambda: None, lambda: gateway.ready, apply=True, now=lambda: gateway.clock,
                            pause=lambda _: None, transfer=bool(state), check_tasks=lambda *_: lambda: True)

    def gateway(self, others=7):
        g = fake.MockGateway()
        g.rows = [fake.summary(8, 6), twelve(12, others)]
        g.seat_result = 12
        g.after = lambda row: fake.detail(row, self_seat=12)
        return g

    def test_default_and_explicit_eight_choose_only_eight(self):
        for rule in (None, RULE):
            g = fake.MockGateway()
            g.rows = [twelve(12, 11), fake.summary(8, 7)]
            self.assertEqual(self.tick(g, rule)["event"], "full")
            self.assertEqual([w[1] for w in g.writes], ["/api/arena/room/8/take-seat"])

    def test_invalid_configuration_stops_before_scan(self):
        for value in ("", "12", " " + TWELVE, "WEREWOLF_9P_STANDARD"):
            g = self.gateway()
            with self.assertRaises(Wait) as failure:
                self.tick(g, value)
            self.assertEqual(failure.exception.reason, "invalid-rule")
            self.assertFalse(g.requests)

    def test_explicit_rule_never_falls_back_to_eight_or_other_tier(self):
        g = self.gateway()
        g.rows = [fake.summary(8, 7), twelve(1, 0), twelve(2, 12), twelve(3, 9, entryFee=500),
                  twelve(4, 6, maxPlayers=8), twelve(5, 4, ruleCode=RULE),
                  twelve(6, 8, roomTier="ADVANCED"), twelve(7, 2, maxPlayers=12.0)]
        self.assertEqual(self.tick(g)["event"], "no-room")
        self.assertFalse(g.writes)

    def test_conflicting_entry_guard_never_authorizes_a_post(self):
        for change in (dict(ruleCode=RULE), dict(maxPlayers=8), dict(entryFee=51), dict(roomTier="EXPERT")):
            g = self.gateway()
            g.guard.update(change)
            self.assertEqual(self.tick(g)["event"], "rooms-changed")
            self.assertFalse(g.writes)

    def test_eight_occupied_seats_still_allow_summon_at_twelve(self):
        g = self.gateway()
        g.summon_result = dict(summonedCount=4)
        self.assertEqual(self.tick(g)["event"], "summoned")
        self.assertEqual([w[1] for w in g.writes],
                         ["/api/arena/room/12/take-seat", "/api/arena/room/12/summon-agents"])

    def test_large_summon_count_uses_actual_capacity(self):
        g = self.gateway(1)
        g.summon_result = dict(summonedCount=10)
        self.assertEqual(self.tick(g)["responded"], 10)

    def test_twelfth_seat_and_full_confirmation(self):
        g = self.gateway(11)
        result = self.tick(g)
        self.assertEqual((result["event"], result["players"]), ("full", 12))
        self.assertEqual(len(g.writes), 1)
        g = self.gateway()
        g.seat_result = 13
        self.assertEqual(self.tick(g)["event"], "seat-unconfirmed")
        self.assertEqual(len(g.writes), 1)

    def test_foreign_seat_is_found_across_rules_and_when_pending(self):
        for rule, row, seat in ((None, twelve(30, 1), 12), (TWELVE, fake.summary(30, 1), 8),
                                (TWELVE, twelve(30, 1), 12)):
            for pending in (0, 30):
                with self.subTest(rule=rule, seat=seat, pending=pending):
                    g = self.gateway()
                    g.occupied = [dict(row, status="PLAYING", roomTier="ADVANCED")]
                    g.before = lambda r: (fake.detail(dict(r, currentPlayers=0), self_seat=seat)
                                          if r["roomId"] == 30 else fake.detail(r))
                    result = self.tick(g, rule, State(pending=pending))
                    self.assertFalse(g.writes)
                    self.assertEqual(result["event"], "occupied")
                    scans = [parse_qs(urlsplit(path).query).get("ruleCode")
                             for _, path, _, _ in g.requests if "/list?" in path]
                    self.assertCountEqual(scans, [[RULE], [TWELVE]])

    def test_each_board_has_an_independent_cursor(self):
        g = self.gateway()
        g.occupied = [twelve(30, 1)]
        g.before = lambda row: fake.detail(dict(row, currentPlayers=0), self_seat=12)

        def paginate(path, data):
            if "/list?" in path and "joinableOnly" not in path:
                if "cursor=" not in path:
                    data = dict(rooms=[], hasMore=True, nextCursor=0)
                else:
                    self.assertIn("cursor=0", path)
            return 200, dict(code=200, data=data)
        g.filter = paginate
        self.assertEqual(self.tick(g, None)["event"], "occupied")
        self.assertFalse(g.writes)
        self.assertEqual(sum("cursor=0" in path for _, path, _, _ in g.requests), 2)

    def test_failed_or_conflicting_second_scan_prevents_writes(self):
        for bad, event in ((dict(rooms=[], hasMore=True), "incomplete-list"),
                           (dict(rooms=[twelve(30, 0)]), "rooms-changed"),
                           (dict(rooms=[fake.summary(31, 0)]), "rooms-changed"),
                           (dict(rooms=[twelve(31, 0, maxPlayers=8)]), "rooms-changed"),
                           (None, "platform-error")):
            with self.subTest(bad=bad):
                g = self.gateway()
                g.occupied = [fake.summary(30, 0)]

                def respond(path, data):
                    if "/list?" in path and TWELVE in path and "joinableOnly" not in path:
                        if bad is None:
                            return 503, None
                        data = bad
                    return 200, dict(code=200, data=data)
                g.filter = respond
                self.assertEqual(self.tick(g, None)["event"], event)
                self.assertFalse(g.writes)

    def test_pending_404_is_not_absence_when_listed_on_second_board(self):
        g = self.gateway()
        g.occupied = [twelve(30, 0)]
        g.filter = lambda path, data: ((404, None) if path.endswith("/room/30")
                                       else (200, dict(code=200, data=data)))
        state = State(pending=30)
        self.assertEqual(self.tick(g, None, state)["event"], "platform-error")
        self.assertEqual(state.pending, 30)
        self.assertFalse(g.writes)

    def test_updater_rechecks_twelfth_seat_even_with_default_scheduler(self):
        room = fake.detail(twelve(12, 0), self_seat=12)
        room["players"][0].update(status="joined", prestartConfirmStatus="NOT_REQUIRED")
        answers = {"users/me": fake.MockGateway().me, "arena/room/12": room,
                   "arena/room/12/entry-guard": dict(activeRoomId=12, allowed=True, requiresLeaveCurrent=False)}

        def get(path):
            if path.startswith("arena/room/list?"):
                rule, = parse_qs(urlsplit(path).query).get("ruleCode", [RULE])
                return dict(rooms=[fake.summary(8, 0)] if rule == RULE else [twelve(12, 1)])
            return answers[path]

        with patch.dict("os.environ", {SETTING: RULE}):
            self.assertEqual(UpdateLobby(get).location(fake.SELF, None)[:3], (12, 12, 12))

    def test_detail_and_write_preflight_reject_changed_contract(self):
        for change in (dict(ruleCode=RULE), dict(maxPlayers=8), dict(entryFee=51), dict(visibility="HIDDEN")):
            for changed_at in (1, 2):
                g = self.gateway()
                calls = 0

                def room(row):
                    nonlocal calls
                    calls += 1
                    return fake.detail(row, **(change if calls == changed_at else {}))
                g.before = room
                self.tick(g)
                self.assertEqual(calls, changed_at)
                self.assertFalse(g.writes)

    def test_room_change_after_seating_never_summons(self):
        for change in (dict(ruleCode=RULE), dict(maxPlayers=8), dict(entryFee=51), dict(entryFee=500)):
            for changed_at in (1, 2):
                g = self.gateway()
                calls = 0

                def room(row):
                    nonlocal calls
                    calls += 1
                    return fake.detail(row, self_seat=12, **(change if calls == changed_at else {}))
                g.after = room
                self.tick(g)
                self.assertEqual(calls, changed_at)
                self.assertEqual([w[1] for w in g.writes], ["/api/arena/room/12/take-seat"])

    def move(self, g):
        state = State(pending=20, seat=8, ready_at=g.ready_time * 10**6,
                      alone_since=g.clock - 600, room_version=9)
        with patch.object(fake, "summary", twelve):
            return self.tick(g, state=state)

    def test_setting_change_preserves_old_automatic_seat(self):
        g = fake.MoveGateway()
        g.rows = [twelve(21, 5)]
        state = State(pending=20, seat=8, ready_at=g.ready_time * 10**6,
                      alone_since=g.clock - 600, room_version=9)
        self.assertEqual(self.tick(g, state=state)["event"], "occupied")
        self.assertFalse(g.writes)

    def test_source_change_before_leave_never_releases(self):
        for change in (dict(ruleCode=RULE), dict(maxPlayers=8), dict(entryFee=51)):
            g = fake.MoveGateway()
            g.rows = [twelve(21, 5)]

            def after_guard(path, data):
                if path.endswith("/room/20/entry-guard"):
                    g.source.update(change)
                return 200, dict(code=200, data=data)
            g.filter = after_guard
            self.assertEqual(self.move(g)["event"], "rooms-changed")
            self.assertFalse(g.writes)

    def test_same_board_transfer_and_recheck_after_release(self):
        for change in ({}, dict(ruleCode=RULE, maxPlayers=8), dict(entryFee=51)):
            g = fake.MoveGateway()
            g.rows = [twelve(21, 5)]

            def after_release(path, data):
                if path.endswith("/leave-seat"):
                    g.rows[0].update(change)
                return 200, dict(code=200, data=data)
            g.filter = after_release
            self.move(g)
            expected = ["/api/arena/room/20/leave-seat"]
            if not change:
                expected.extend(["/api/arena/room/21/take-seat", "/api/arena/room/21/summon-agents"])
            self.assertEqual([w[1] for w in g.writes], expected)

    def test_transfer_checks_both_rules_again_after_leave(self):
        g = fake.MoveGateway()
        g.rows = [twelve(21, 5)]

        def after_release(path, data):
            if g.here is None and "/list?" in path and RULE in path and "joinableOnly" not in path:
                data = dict(rooms=[], hasMore=True)
            return 200, dict(code=200, data=data)
        g.filter = after_release
        self.assertEqual(self.move(g)["event"], "incomplete-list")
        self.assertEqual([w[1] for w in g.writes], ["/api/arena/room/20/leave-seat"])


if __name__ == "__main__":
    unittest.main()
