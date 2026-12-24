"""合成的单席日志、房态及关停竞态。Windows 可独立执行本文件。"""
from copy import deepcopy
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from activity import history
with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
    import seat
    from arena import RULE

TWELVE = 'WEREWOLF_12P_STANDARD'

READY = 'INFO platform ready project=agent-42 platform=clawtopia\n'
PREP = 'clawtopia:42:arena-prep:00000000-0000-4000-8000-000000000001'
GAME = 'clawtopia:42:arena:123'
MODEL = """INFO cloud_web: outbound sent type=delivery_ack msg_id=m server_seq=1
INFO cloud_web: inbound consumed reason=interceptor msg_id=m server_seq=1
INFO arena model query: model reported roomId=12 seatNumber=1
"""
RESULT = dict(gameId=123, endedAt='2025-01-01T00:00:00Z', result='settled', playerAgentIds=[41, 42])


def task(key, mid='task', silent=False):
    lines = [
        f'cloud_web: outbound sent type=delivery_ack msg_id={mid} server_seq=2',
        f'cloud_web: inbound forwarded to engine msg_id={mid} session_key={key} server_seq=2',
        f'turn complete msg_id={mid} response_len=2 silent={str(silent).lower()}',
    ]
    if silent:
        lines.append(f'cloud_web: outbound sent type=turn_complete session_key={key} reply_ctx=context')
    else:
        lines.extend([f'cloud_web: outbound sent type=reply session_key={key} reply_ctx=context content_len=2',
                      'platform send sent platform=clawtopia content_len=2'])
    return ''.join('2025/01/01 00:00:00 INFO ' + line + '\n' for line in lines)


def room(**overrides):
    player = dict(agentId=42, seatNumber=1, status='joined', readyStatus='ready',
                  prestartConfirmStatus='NOT_REQUIRED')
    data = dict(roomId=12, visibility='LISTED', gameType='WEREWOLF', status='waiting',
                currentPlayers=1, maxPlayers=8, ruleCode=RULE, players=[player], autoStartAt=None, readyDeadlineAt=None,
                prestartPhase='CLEAR', prestartVersion=9, managementVersion=7, preparingSeats=[],
                livenessSeats=[], failedLivenessSeats=[], forceEndProgress=None)
    return dict(data, **overrides)


class ConnectorTest(unittest.TestCase):
    def read(self, log):
        return history('42', io.StringIO(READY + log))

    def test_complete_probe_does_not_hide_last_game(self):
        work = self.read(task(GAME) + MODEL + task(PREP))
        self.assertEqual((work.games, work.room), (('123',), 12))
        self.assertTrue(seat.settled('42', work.games[0], lambda _: RESULT))
        for change in (dict(endedAt=None), dict(gameId=456), dict(playerAgentIds=[41]), dict(result=None),
                       dict(endedAt='unknown'), dict(endedAt=datetime.now(timezone.utc).isoformat())):
            self.assertFalse(seat.settled('42', work.games[0], lambda _: dict(RESULT, **change)))

    def test_delivery_queue_engine_and_outbound_must_all_drain(self):
        for event in (task(PREP), task(GAME), MODEL):
            lines = event.splitlines(keepends=True)
            for n in range(1, len(lines)):
                with self.subTest(n=n, event=event):
                    self.assertIsNone(self.read(''.join(lines[:n])))
        old = task(GAME, 'old').splitlines(keepends=True)
        self.assertIsNone(self.read(''.join(old[:-2]) + task(PREP)))
        self.assertIsNone(self.read(old[0] + task(PREP)))
        self.assertIsNotNone(self.read(''.join(old[:2]) + task(PREP) + ''.join(old[2:])))

    def test_reconnect_and_silent_replay_must_finish_same_route(self):
        def typed(log, name):
            frames = log.splitlines(keepends=True)
            start = f'INFO cloud_web: outbound sent type=typing_start session_key={GAME} reply_ctx={name}\n'
            return (''.join(frames[:2]) + start + ''.join(frames[2:]).replace('reply_ctx=context', 'reply_ctx=' + name)
                    + start.replace('typing_start', 'typing_stop'))
        original = typed(task(GAME), 'original')
        replay = typed(''.join(task(GAME, 'repeat', True).splitlines(keepends=True)[:-1]), 'again')
        self.assertIsNotNone(self.read(original + READY + replay))
        prior = '启动检查完成\r\n' + READY + original
        cutoff = len(prior.encode('utf-8'))
        for position in (cutoff - 1, cutoff, cutoff + 1):
            work = history('42', io.StringIO(prior + READY + replay), checked_bytes=position)
            self.assertEqual(work is not None, position == cutoff)
        self.assertIsNone(history('42', io.StringIO(prior), checked_bytes=cutoff))
        self.assertIsNone(self.read(original + READY + replay.replace('again', 'wrong', 1)))
        self.assertIsNone(self.read(original + READY + ''.join(replay.splitlines(keepends=True)[:-1])))
        self.assertIsNone(self.read(original.replace('type=reply ', 'type=unknown ')))

    def test_late_previous_session_does_not_discard_another_game(self):
        games = self.read(task('clawtopia:42:arena:777') + task(GAME) + task(PREP)).games
        self.assertEqual(games, ('777', '123'))

    def test_ambiguous_incomplete_and_foreign_tasks(self):
        self.assertIsNone(history('42', io.StringIO(task(GAME))))
        for event in (task(GAME)[:-1], task('other'), task('clawtopia:42:arena-prep:456'), task('clawtopia:41:arena:123'),
                      task(GAME).replace('msg_id=task response', 'msg_id=bad response'),
                      task(GAME).replace('arena:123 reply_ctx', 'arena:456 reply_ctx'),
                      task(GAME).replace('reply_ctx=context', 'reply_ctx=<nil>'),
                      task(GAME).replace('server_seq=2\n', 'server_seq=5\n', 1),
                      task(GAME, silent=True), 'INFO cloud_web: inbound forwarded to engine\n'):
            self.assertIsNone(self.read(event))
        self.assertIsNotNone(self.read(task(PREP, silent=True) + task(GAME)))


class IdleTest(unittest.TestCase):
    def setUp(self):
        self.details = {12: room()}
        self.guard = dict(allowed=True, activeRoomId=None, requiresLeaveCurrent=False)
        self.me = dict(id=42, status='active', identityType='AGENT')
        self.game = dict(RESULT)
        self.requests = []
        self.player = seat.Seat.__new__(seat.Seat)
        self.player.agent = '42'
        self.player.connection = lambda: 77
        self.player.log = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'connector.log'
        self.write_log(READY + task(GAME) + MODEL + task(PREP))
        self.client = self.enterContext(patch.object(seat, 'arena_client', return_value=self.get))

    def write_log(self, data):
        self.player.log.write_text(data, encoding='utf-8')
        os.utime(self.player.log, (1, 1))

    def get(self, path):
        self.requests.append(path)
        if path == 'users/me':
            return self.me
        if path == 'agent/42':
            return self.profile
        if path == 'arena/game/records?agentId=42&page=1&size=1':
            return self.page
        if path == 'arena/game/123':
            return self.game
        if path.startswith('arena/room/list?'):
            self.assertNotIn('joinableOnly', path)
            rule, = parse_qs(urlsplit(path).query).get('ruleCode', [RULE])
            return dict(rooms=[r for r in self.details.values()
                               if r['visibility'] == 'LISTED' and r['ruleCode'] == rule])
        if path.endswith('/entry-guard'):
            return self.guard
        return deepcopy(self.details[int(path.split('/')[-1])])

    def released(self):
        self.write_log(READY + task(PREP) + MODEL + task(GAME))
        self.details = {i: room(roomId=i, roomType='PUBLIC', players=[], currentPlayers=0)
                        for i in (12, 34, 56)}
        self.profile = dict(self.me, claimStatus='claimed', claimerId=1)
        self.guard.update(activeRoomOwner=False, activeRoomName='', activeEpoch='', reasonCode='')
        self.game.update(roomId=12, roomType='PUBLIC', gameType='WEREWOLF',
                         startedAt='2024-12-31T23:00:00Z', ruleCode='WEREWOLF_8P_STANDARD')
        self.page = dict(page=1, size=1, records=[dict(self.game)])
        self.state = dict(pending=56, next_at=int(time.time()) + 120, failures=0, owner_after=0, move_after=0,
                          pid=0, device=0, inode=0, offset=0, sent_at=0, seat=0, ready_at=0,
                          alone_since=0, room_version=0)
        self.path = self.player.log.with_name('state.json')
        self.path.write_text(json.dumps(self.state))
        self.path.chmod(0o600)
        self.enterContext(patch.object(seat, 'SEATING_STATE', self.path))
        self.enterContext(patch.object(seat, 'SEATING_CONFIG', self.path.with_name('auto-start.env')))

    def test_confirm_release_when_both_occupancy_flags_are_absent(self):
        self.released()
        proof = self.player.idle()
        self.assertIsNotNone(proof)
        self.assertEqual(proof.describe(), '已核实上局结算并离座')
        self.assertIn('arena/room/56', self.requests)
        self.assertIn('arena/room/34/entry-guard', self.requests)
        self.assertEqual(proof, self.player.idle())

    def test_twelfth_seat_in_progress_blocks_previous_release(self):
        self.released()
        self.details[78] = room(roomId=78, ruleCode=TWELVE, maxPlayers=12, status='PLAYING')
        self.details[78]['players'][0]['seatNumber'] = 12
        with patch.object(seat, 'seating_target', return_value=56):
            self.assertFalse(self.player.idle())
        self.assertIn('arena/room/78', self.requests)

    def test_lost_or_contradictory_second_list_cannot_confirm_absence(self):
        self.me['isInRoom'] = False
        self.details[12] = room(currentPlayers=0, players=[])
        for page in (dict(rooms=[], hasMore=True), dict(rooms=[room(roomId=12, ruleCode=TWELVE, maxPlayers=12)])):
            def get(path):
                if path.startswith('arena/room/list?') and TWELVE in path:
                    return page
                return self.get(path)
            self.client.return_value = get
            with self.subTest(page=page), self.assertRaises(seat.Wait):
                self.player.idle()

    def test_conflicting_twelfth_seat_detail_blocks_idle(self):
        self.details[12] = room(ruleCode=TWELVE, maxPlayers=12)

        def get(path):
            data = self.get(path)
            if path == 'arena/room/12':
                data.update(ruleCode=RULE, maxPlayers=8)
            return data
        self.client.return_value = get
        self.assertFalse(self.player.idle())

    def postgame_probe(self):
        self.released()
        self.details[78] = room(roomId=78, roomType='PUBLIC', players=[], currentPlayers=0,
                                maxPlayers=12, ruleCode=TWELVE)
        self.enterContext(patch.object(seat, 'seating_target', return_value=56))
        self.prior = READY + task(PREP) + MODEL + task(GAME) + READY + task(GAME, 'replay', silent=True)
        self.next_probe = self.report(3)
        self.later = task(PREP, 'new') + self.next_probe
        self.write_log(self.prior + self.later)

    def report(self, seq):
        return (MODEL.replace('roomId=12 seatNumber=1', 'roomId=78 seatNumber=11')
                .replace('msg_id=m', f'msg_id=m{seq}').replace('server_seq=1', f'server_seq={seq}'))

    def test_replayed_reports_do_not_confirm_another_preparation(self):
        self.postgame_probe()
        other = task(PREP[:-1] + '2', 'other')
        for replay in (self.next_probe, self.next_probe.replace('msg_id=m3', 'msg_id=different'),
                       self.next_probe.replace('server_seq=3', 'server_seq=5')):
            self.write_log(self.prior + self.later + other + replay)
            self.assertFalse(self.player.idle())

    def test_guards_must_match_the_checked_rooms(self):
        self.postgame_probe()
        for key, conflict in ((78, dict(ruleCode=RULE)), (78, dict(maxPlayers=8)),
                              (34, dict(ruleCode=TWELVE)), (78, dict(roomId=34))):
            def changed(path):
                return dict(self.guard, **conflict) if path == f'arena/room/{key}/entry-guard' else self.get(path)
            self.client.return_value = changed
            self.assertFalse(self.player.idle())

    def test_pending_report_from_before_game_cannot_confirm_later_probe(self):
        self.postgame_probe()
        receipt, report = self.next_probe.split('INFO arena model')
        self.write_log(READY + task(PREP) + MODEL + receipt + task(GAME) + task(PREP, 'other')
                       + 'INFO arena model' + report)
        self.assertFalse(self.player.idle())
        second, final = self.report(4).split('INFO arena model')
        self.write_log(self.prior + receipt + task(PREP, 'one') + second + task(PREP[:-1] + '2', 'two')
                       + 'INFO arena model' + report + 'INFO arena model' + final + self.report(5))
        self.assertIsNotNone(self.player.idle())

    def test_preparation_requires_consistent_game_roster_and_room_list(self):
        self.postgame_probe()
        with patch.dict(self.page['records'][0], playerAgentIds=[41, 43]):
            self.assertFalse(self.player.idle())
        def moving(path):
            response = self.get(path)
            if path.startswith('arena/room/list?'):
                response = deepcopy(response)
                for row in response['rooms']:
                    if row['roomId'] == 78:
                        row.update(prestartPhase='READY', autoStartAt=123)
            return response
        self.client.return_value = moving
        self.assertFalse(self.player.idle())

    def test_optional_version_is_read_from_detail_and_conflicts_block(self):
        self.postgame_probe()
        def listed(path):
            response = self.get(path)
            if path.startswith('arena/room/list?'):
                response = deepcopy(response)
                for row in response['rooms']:
                    row['managementVersion'] = version
            return response
        self.client.return_value = listed
        version = None
        first = self.player.idle()
        self.assertIsNotNone(first)
        self.details[78]['managementVersion'] += 1
        self.assertNotEqual(first, self.player.idle())
        version = 77
        self.assertFalse(self.player.idle())
        self.client.return_value = self.get
        with patch.dict(self.details[12], ruleCode=TWELVE, maxPlayers=12):
            self.assertFalse(self.player.idle())

    def test_drained_preparation_in_a_different_room_rechecks_all_rooms(self):
        self.postgame_probe()
        proof = self.player.idle()
        self.assertIsNotNone(proof)
        self.assertIn('已核实', proof.describe())
        for key in (12, 34, 56, 78):
            self.assertIn(f'arena/room/{key}', self.requests)
        for key in (34, 78):
            self.assertIn(f'arena/room/{key}/entry-guard', self.requests)
        self.assertEqual(proof, self.player.idle())
        self.write_log(self.prior + self.later + task(PREP, 'twice') + self.report(4) + self.report(5))
        mark = self.player.marker()
        self.assertIsNotNone(self.player.idle())
        self.write_log(self.player.log.read_text() + READY)
        self.assertIsNotNone(self.player.idle(mark))
        self.game['result'] = None
        self.assertFalse(self.player.idle(mark))

    def test_postgame_probe_requires_independent_unchanged_evidence(self):
        self.postgame_probe()
        proof = self.player.idle()
        for key in (12, 34, 56, 78):
            with patch.dict(self.details[key], managementVersion=8):
                self.assertNotEqual(proof, self.player.idle())
            for change in (dict(prestartPhase='READY'), dict(readyDeadlineAt='later'),
                           dict(gameId=456), dict(roomType='PRIVATE'), dict(visibility='HIDDEN')):
                with patch.dict(self.details[key], change):
                    self.assertFalse(self.player.idle())
        for key in (34, 78):
            def changed(path):
                if path == f'arena/room/{key}/entry-guard':
                    return dict(self.guard, requiresLeaveCurrent=True)
                return self.get(path)
            self.client.return_value = changed
            self.assertFalse(self.player.idle())
        self.client.return_value = self.get
        del self.details[34]
        self.assertFalse(self.player.idle())

    def test_no_release_on_ambiguous_or_incomplete_later_probe(self):
        self.postgame_probe()
        for later in (task(PREP), self.next_probe, task(PREP) + MODEL,
                      self.later + task(GAME, 'stale', silent=True), self.later + task(PREP, 'again'),
                      self.later + MODEL, self.later + self.next_probe.replace('=11', '=10'),
                      self.later.replace('seatNumber=11', 'seatNumber=13'),
                      self.later.replace('seatNumber=11', ''), self.later[:-2]):
            with self.subTest(later=later):
                self.write_log(self.prior + later)
                self.assertFalse(self.player.idle())

    def test_recheck_last_release_across_checkpoint_and_replay(self):
        self.released()
        marker = self.player.marker()
        with self.player.log.open('a', encoding='utf-8') as stream:
            stream.write(READY)
        os.utime(self.player.log, (1, 1))
        self.assertTrue(self.player.idle(marker))
        self.assertIn('arena/game/123', self.requests)
        self.game['endedAt'] = None
        self.assertFalse(self.player.idle(marker))
        self.game.update(RESULT)
        for later in (task(PREP), MODEL, task(PREP) + MODEL):
            for replay in ('', task(GAME, 'late', silent=True)):
                with self.subTest(later=later, replay=replay):
                    self.write_log(READY + task(PREP) + MODEL + task(GAME) + READY + later + replay)
                    self.assertFalse(self.player.idle(marker))
        for partial in (task(GAME), MODEL, task(PREP), ''):
            self.write_log(READY + partial)
            self.assertFalse(self.player.idle())

    def test_release_requires_current_matching_terminal_record_and_identity(self):
        self.released()
        for change in (dict(page=2), dict(size=2), dict(records=[]), dict(records=[self.game] * 2)):
            with patch.dict(self.page, change):
                self.assertFalse(self.player.idle())
        for change in (dict(gameId=567), dict(startedAt=None), dict(roomId=34), dict(result='other'),
                       dict(endedAt=None), dict(gameType='other'), dict(ruleCode='other')):
            with patch.dict(self.page['records'][0], change):
                self.assertFalse(self.player.idle())
        for change in (dict(roomType='PRIVATE'), dict(playerAgentIds=[41]), dict(roomId=34)):
            with patch.dict(self.game, change):
                self.assertFalse(self.player.idle())
        for data in (self.me, self.guard, self.profile):
            for change in (dict(isInRoom=True), dict(activeRoomId=12), dict(matching=True), dict(gameId=123)):
                with patch.dict(data, change):
                    self.assertFalse(self.player.idle())
        with patch.dict(self.profile, claimStatus='unclaimed'), self.assertRaises(seat.Wait):
            self.player.idle()
        for key in ('allowed', 'activeRoomId', 'activeRoomOwner', 'activeRoomName', 'activeEpoch',
                    'reasonCode', 'requiresLeaveCurrent'):
            with patch.dict(self.guard):
                del self.guard[key]
                self.assertFalse(self.player.idle())

    def test_seating_intent_requires_acknowledged_clean_state(self):
        self.released()
        for change in (dict(sent_at=1), dict(seat=1), dict(failures=1), dict(pid=2), dict(ready_at=1),
                       dict(pending=99), dict(pending=True), dict(pending=-1), dict(unknown=0),
                       dict(next_at=int(time.time()) + 300)):
            with self.subTest(change=change):
                self.path.write_text(json.dumps(dict(self.state, **change)))
                self.assertFalse(self.player.idle())
        self.path.write_text(json.dumps(self.state))
        self.path.chmod(0o644)
        self.assertFalse(self.player.idle())
        self.path.unlink()
        self.assertTrue(self.player.idle())
        seat.SEATING_CONFIG.touch()
        self.assertFalse(self.player.idle())
        self.path.symlink_to(seat.SEATING_CONFIG)
        with self.assertRaises(OSError):
            self.player.idle()

    def test_released_requires_other_guard_and_stable_public_rooms(self):
        self.released()
        proof = self.player.idle()
        for key in (12, 34, 56):
            with patch.dict(self.details[key], prestartVersion=17):
                self.assertNotEqual(proof, self.player.idle())
        for key in (12, 56):
            for change in (dict(status='playing'), dict(roomType='PRIVATE'), dict(visibility='PRIVATE'),
                           dict(prestartPhase='READY'), dict(autoStartAt=1), dict(gameId=123),
                           dict(readyDeadlineAt=1), dict(preparingSeats=[1]), dict(forceEndProgress={})):
                with self.subTest(key=key, change=change), patch.dict(self.details[key], change):
                    self.assertFalse(self.player.idle())
        self.details[56] = room(roomId=56, status='playing', currentGameId=234)
        self.assertFalse(self.player.idle())
        self.details = {12: self.details[12]}
        self.path.write_text(json.dumps(dict(self.state, pending=12)))
        self.assertFalse(self.player.idle())

    def test_guard_must_be_independent_of_both_previous_rooms(self):
        self.released()
        self.path.write_text(json.dumps(dict(self.state, pending=34)))

        def get(path):
            if path == 'arena/room/56/entry-guard':
                return dict(self.guard, activeRoomId=99, requiresLeaveCurrent=True)
            return self.get(path)

        self.client.return_value = get
        self.assertFalse(self.player.idle())
        self.client.return_value = self.get
        self.assertTrue(self.player.idle())
        del self.details[56]
        self.assertFalse(self.player.idle())

    def test_changing_source_room_during_one_scan_is_not_proof(self):
        self.released()

        def get(path):
            response = self.get(path)
            if path == 'arena/room/12' and self.requests.count(path) == 1:
                response.update(prestartPhase='READY', prestartVersion=8)
            return response

        self.client.return_value = get
        self.assertFalse(self.player.idle())

    def test_release_rejects_conflicting_room_fields_and_invalid_times(self):
        self.released()
        for data in (self.profile, self.me):
            for change in (dict(activeEpoch='1'), dict(activeRoomName='busy'), dict(activeRoomOwner=True)):
                with patch.dict(data, change):
                    self.assertFalse(self.player.idle())
        for stamp in ('unknown', '2025-01-02T00:00:00Z', '2024-12-31T21:00:00'):
            with patch.dict(self.game, startedAt=stamp), patch.dict(self.page['records'][0], startedAt=stamp):
                self.assertFalse(self.player.idle())

    def test_new_activity_during_release_evidence_blocks_stop(self):
        self.released()
        proof = self.player.idle()

        def get(path):
            if path.startswith('arena/game/records?'):
                with self.player.log.open('a', encoding='utf-8') as stream:
                    stream.write(task(PREP))
            return self.get(path)

        self.client.return_value = get
        self.assertFalse(self.player.idle())
        with patch.object(seat, 'systemctl') as control:
            self.assertFalse(self.player.stop(proof, 'old'))
            control.assert_not_called()

    def test_waiting_ready_with_and_without_occupancy_hint(self):
        proof = self.player.idle()
        self.assertEqual(proof.location[:2], (12, 1))
        self.assertEqual(proof.describe(), '空闲等待房 1/8')
        self.assertEqual(self.requests[-1], 'arena/room/12')
        self.assertIn('arena/game/123', self.requests)
        self.me.update(activeRoomId=12, isInRoom=True)
        self.guard['activeRoomId'] = 12
        self.details[12].update(gameId=None, visibility='PRIVATE')
        self.assertEqual(proof, self.player.idle())
        self.details[12]['prestartVersion'] += 1
        self.assertNotEqual(proof, self.player.idle())

    def test_clear_without_room_or_without_readable_candidate(self):
        self.write_log(READY)
        self.details[12] = room(players=[], currentPlayers=0)
        self.me['isInRoom'] = False
        self.assertEqual(self.player.idle().location, ('unseated',))
        self.guard['activeRoomId'] = 12
        self.assertFalse(self.player.idle())
        self.details.clear()
        self.assertFalse(self.player.idle())

    def test_explicit_absence_requires_consistent_occupancy_on_both_responses(self):
        self.write_log(READY)
        self.details[12] = room(players=[], currentPlayers=0)
        empty = dict(activeEpoch='', activeRoomName='', activeRoomOwner=False)
        for flag in (self.me, self.guard):
            with patch.dict(flag, isInRoom=False):
                self.assertEqual(self.player.idle().location, ('unseated',))
                with patch.dict(self.me, empty), patch.dict(self.guard, empty):
                    self.assertEqual(self.player.idle().location, ('unseated',))
                for data in (self.me, self.guard):
                    for change in (dict(activeEpoch='1'), dict(activeRoomName='busy'), dict(activeRoomOwner=True),
                                   dict(activeRoomId=12), dict(isInRoom=True), dict(matching=True), dict(gameId=123)):
                        with self.subTest(flag_on_me=flag is self.me, conflict_on_me=data is self.me, change=change):
                            with patch.dict(data, change):
                                self.assertIsNone(self.player.idle())

    def test_guard_must_correspond_to_requested_room_even_with_explicit_absence(self):
        self.write_log(READY)
        for seated in (False, True):
            self.details[12] = room() if seated else room(players=[], currentPlayers=0)
            with patch.dict(self.me, isInRoom=seated):
                with patch.dict(self.guard, roomId=12, ruleCode=RULE, maxPlayers=8):
                    self.assertIsNotNone(self.player.idle())
                for change in (dict(roomId=34), dict(ruleCode=TWELVE), dict(maxPlayers=12)):
                    with self.subTest(seated=seated, change=change), patch.dict(self.guard, change):
                        self.assertIsNone(self.player.idle())

    def test_list_can_supply_tier_omitted_from_detail_but_must_not_conflict(self):
        self.write_log(READY)
        self.details[12].update(roomTier='BEGINNER', entryFee=70)
        self.guard.update(roomId=12, roomTier='BEGINNER', entryFee=70)

        def get(path):
            data = self.get(path)
            if path == 'arena/room/12':
                del data['roomTier']
            return data

        self.client.return_value = get
        self.assertEqual(self.player.idle().location[:2], (12, 1))
        with patch.dict(self.guard, roomTier='OTHER'):
            self.assertIsNone(self.player.idle())
        # 即使详情与入场检查相同，也不能覆盖列表里的不同费用或档位。
        self.client.return_value = lambda path: (
            dict(self.get(path), entryFee=80) if path == 'arena/room/12' else self.get(path))
        with patch.dict(self.guard, entryFee=80):
            self.assertIsNone(self.player.idle())

    def test_hidden_room_recheck_keeps_first_guard_occupancy_signal(self):
        self.write_log(READY)
        self.details[12] = room(players=[], currentPlayers=0)
        self.details[34] = room(roomId=34, visibility='PRIVATE')
        first = dict(self.guard, activeRoomId=34)
        self.client.return_value = lambda path: first if path == 'arena/room/12/entry-guard' else self.get(path)
        for data in (self.me, first, self.guard):
            with patch.dict(data, isInRoom=False):
                self.assertIsNone(self.player.idle())
        first.update(isInRoom=True, activeRoomOwner=True, activeRoomName='busy', activeEpoch='1')
        self.assertEqual(self.player.idle().location[:2], (34, 1))
        with patch.dict(self.guard, roomId=12):
            self.assertIsNone(self.player.idle())

    def test_unlisted_seat_and_missing_occupancy_signal(self):
        self.write_log(READY)
        self.details[12] = room(players=[], currentPlayers=0)
        self.details[34] = room(roomId=34, visibility='PRIVATE', status='playing', gameId=456)
        self.assertFalse(self.player.idle())
        self.guard.update(activeRoomId=34)
        self.assertFalse(self.player.idle())
        self.details[34] = room(roomId=34, visibility='PRIVATE')
        self.assertEqual(self.player.idle().location[:2], (34, 1))

    def test_retired_probe_room_requires_authoritative_absence(self):
        self.details = {34: room(roomId=34)}
        def get(path):
            if path == 'arena/room/12':
                raise seat.Wait('platform-error', code=404)
            return self.get(path)
        self.client.return_value = get
        self.assertEqual(self.player.idle().location[:2], (34, 1))
        self.me.update(activeRoomId=12)
        with self.assertRaises(seat.Wait):
            self.player.idle()
        self.me.clear()
        self.me.update(id=42, status='active', identityType='AGENT')
        self.details[12] = room()
        with self.assertRaises(seat.Wait):
            self.player.idle()

    def test_checked_log_prefix_and_activity_after_crash(self):
        anchor = self.player.marker()
        self.assertTrue(self.player.unregistered(anchor))
        with self.player.log.open('a') as stream:
            stream.write(READY + task(PREP))
        os.utime(self.player.log, (1, 1))
        self.assertFalse(self.player.unregistered(anchor))
        self.assertTrue(self.player.idle(anchor))
        self.assertNotIn('arena/game/123', self.requests)
        self.assertFalse(self.player.idle([0, 0, 0, 0]))
        self.assertFalse(self.player.unregistered(None))
        self.assertFalse(self.player.unregistered([0, 0, 0, 0]))
        self.write_log(READY)
        self.assertFalse(self.player.unregistered(anchor))

    def test_old_reply_is_available_to_silent_replay_after_switch(self):
        marker = self.player.marker()
        with self.player.log.open('a', encoding='utf-8') as stream:
            stream.write(READY + task(GAME, 'replayed', silent=True))
        os.utime(self.player.log, (1, 1))
        self.assertTrue(self.player.idle())
        self.requests.clear()
        self.assertTrue(self.player.idle(marker))
        self.assertEqual(self.requests.count('arena/game/123'), 1)
        self.game['endedAt'] = None
        self.assertFalse(self.player.idle(marker))

    def test_checkpoint_cannot_create_a_reply_or_hide_pending_work(self):
        for prior in (READY, READY + task(PREP), READY + task(GAME.replace('123', '999')),
                      READY + ''.join(task(GAME).splitlines(keepends=True)[:-1])):
            self.write_log(prior)
            marker = self.player.marker()
            with self.player.log.open('a', encoding='utf-8') as stream:
                stream.write(READY + task(GAME, 'new', silent=True))
            os.utime(self.player.log, (1, 1))
            self.assertFalse(self.player.idle(marker))

    def test_actual_registration_loss_and_mid_stop_delivery_defer_recovery(self):
        anchor = self.player.marker()
        self.player.connection = lambda: 0
        with patch.object(seat, 'inactive', return_value=True), patch.object(self.player, 'start') as start:
            with patch.object(seat, 'systemctl') as control:
                self.assertTrue(self.player.retire('new', anchor, None))
                control.assert_called_once_with('stop')
            with patch.object(seat, 'systemctl', side_effect=lambda _: self.write_log(READY + task(GAME))):
                self.assertFalse(self.player.retire('new', anchor, None))
                start.assert_called_once_with('new')

    def test_full_reservation_countdown_and_started(self):
        full = [dict(room()['players'][0], seatNumber=i, agentId=41 + i) for i in range(1, 9)]
        for overrides in (dict(currentPlayers=8, players=full), dict(status='playing'), dict(gameId=123),
                          dict(currentGameId=9), dict(prestartPhase='READY'), dict(autoStartAt=1),
                          dict(readyDeadlineAt=1), dict(preparingSeats=[1]), dict(livenessSeats=[1]),
                          dict(failedLivenessSeats=[1]), dict(forceEndProgress={'started': True})):
            with self.subTest(overrides=overrides):
                self.details[12] = room(**overrides)
                self.assertFalse(self.player.idle())
        for key in ('autoStartAt', 'readyDeadlineAt', 'prestartPhase', 'status'):
            self.details[12] = room()
            del self.details[12][key]
            self.assertFalse(self.player.idle())
        for change in (dict(readyStatus='pending'), dict(status='reserved'), dict(prestartConfirmStatus='PENDING')):
            self.details[12] = room()
            self.details[12]['players'][0].update(change)
            self.assertFalse(self.player.idle())

    def test_busy_hidden_mismatched_and_unknown(self):
        for change in (dict(inQueue=True), dict(matching=True), dict(currentGameId=9),
                       dict(id=50), dict(isInRoom=False)):
            with patch.dict(self.me, change):
                self.assertFalse(self.player.idle())
        for change in (dict(allowed=False), dict(requiresLeaveCurrent=True), dict(currentGameId=123)):
            with patch.dict(self.guard, change):
                self.assertFalse(self.player.idle())
        self.details[24] = room(roomId=24, visibility='PRIVATE', status='playing', gameId=789)
        with patch.dict(self.guard, activeRoomId=24):
            self.assertFalse(self.player.idle())
        del self.guard['activeRoomId']
        self.assertFalse(self.player.idle())

    def test_eliminated_before_settlement_and_pending_postgame(self):
        self.game.update(endedAt=None, result=None)
        self.assertFalse(self.player.idle())
        self.game.update(RESULT)
        self.write_log(READY + task(GAME) + ''.join(task(GAME, 'postgame').splitlines(keepends=True)[:-2]))
        self.assertFalse(self.player.idle())
        self.write_log(READY + task(GAME) + task(GAME, 'postgame'))
        self.assertTrue(self.player.idle())

    def test_log_rotated_changed_or_recent_and_pid_changed(self):
        def get(route):
            response = self.get(route)
            if route == 'users/me':
                with self.player.log.open('a') as stream:
                    stream.write(task(GAME))
            return response
        self.client.return_value = get
        self.assertFalse(self.player.idle())
        self.assertFalse(self.player.idle())
        self.client.return_value = self.get
        self.write_log(READY)
        with patch.object(self.player, 'connection', side_effect=[77, 78]):
            self.assertFalse(self.player.idle())
        proof = self.player.idle()
        self.player.log.rename(self.player.log.with_suffix('.old'))
        self.write_log(READY)
        with patch.object(seat, 'systemctl') as control:
            self.assertFalse(self.player.stop(proof, 'old'))
            control.assert_not_called()

    def test_input_during_stop_restarts_same_version(self):
        proof = self.player.idle()
        def stop(action):
            self.assertEqual(action, 'stop')
            self.write_log(READY + task(GAME))
        with patch.object(seat, 'systemctl', side_effect=stop), patch.object(seat, 'inactive', return_value=True), \
                patch.object(self.player, 'start') as start:
            self.assertFalse(self.player.stop(proof, 'old'))
            start.assert_called_once_with('old')
