"""合成的单席日志、对局状态及关停竞态。Windows 可独立执行本文件。"""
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
from urllib.error import HTTPError

from activity import history
with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
    import seat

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
    return dict(dict(roomId=12, status='waiting', currentPlayers=1, maxPlayers=8, gameId=None,
                     players=[dict(agentId=42, seatNumber=1)]), **overrides)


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
    """只有没打完的对局和在途任务算忙，坐在房间里不算。"""

    def setUp(self):
        self.room = room()
        self.game = dict(RESULT)
        self.requests = []
        self.player = seat.Seat.__new__(seat.Seat)
        self.player.agent = '42'
        self.player.connection = lambda: 77
        self.player.log = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'connector.log'
        self.write_log(READY + task(PREP) + MODEL)
        self.client = self.enterContext(patch.object(seat, 'arena_client', return_value=self.get))

    def write_log(self, data):
        self.player.log.write_text(data, encoding='utf-8')
        os.utime(self.player.log, (1, 1))

    def get(self, path):
        self.requests.append(path)
        if path == 'arena/game/123':
            return self.game
        self.assertEqual(path, 'arena/room/12')
        if isinstance(self.room, Exception):
            raise self.room
        return self.room

    def test_sitting_in_a_room_is_not_a_game(self):
        full = [dict(agentId=41 + i, seatNumber=i) for i in range(1, 9)]
        for change in (dict(), dict(currentPlayers=8, players=full), dict(prestartPhase='READY', autoStartAt=1),
                       dict(readyDeadlineAt=1), dict(preparingSeats=[1]), dict(players=[], currentPlayers=0)):
            with self.subTest(change=change):
                self.room = room(**change)
                proof = self.player.idle()
                self.assertIsNotNone(proof)
                self.assertEqual(proof, self.player.idle())
        self.assertEqual(proof.describe(), '没有进行中的对局和任务')

    def test_restart_probe_without_room_report_does_not_block(self):
        # 换版重启后平台补发能力检测，之后没有房间报告，也没有新对局。
        self.write_log(READY + task(PREP) + MODEL + task(GAME))
        mark = self.player.marker()
        with self.player.log.open('a', encoding='utf-8') as stream:
            stream.write(READY + task(PREP[:-1] + '2', 'again'))
        os.utime(self.player.log, (1, 1))
        self.assertIsNotNone(self.player.idle(mark))
        self.assertNotIn('arena/game/123', self.requests)

    def test_started_room_blocks_before_first_game_task(self):
        for change in (dict(status='playing'), dict(status='PLAYING'), dict(gameId=456), dict(currentGameId=456)):
            with self.subTest(change=change):
                self.room = room(**change)
                self.assertIsNone(self.player.idle())
                self.assertIn('开局', self.player.reason)
        # 同一房间换了别人在打，与本席无关。
        self.room = room(status='playing', gameId=456, players=[dict(agentId=41, seatNumber=1)])
        self.assertIsNotNone(self.player.idle())

    def test_unconfirmed_roster_is_not_proof_of_idle(self):
        seats = [dict(agentId=100 + n, seatNumber=n) for n in range(1, 13)]
        present = [dict(agentId=42, seatNumber=1), *seats[1:]]
        for change in (dict(players=[]), dict(players=[], currentPlayers=0), dict(roomId=13),
                       dict(players=seats[:-1]),
                       dict(players=seats[:-1] + [dict(agentId=101, seatNumber=12)]),
                       dict(players=seats[:-1] + [dict(agentId=600, seatNumber=1)]),
                       dict(players=seats[:-1] + [dict(agentId=600, seatNumber=13)]),
                       dict(status='', players=present), dict(status='unknown', players=present)):
            with self.subTest(change=change):
                self.room = room(**({'maxPlayers': 12, 'currentPlayers': 12, 'status': 'playing',
                                    'players': seats} | change))
                self.assertIsNone(self.player.idle())
        self.room = room(maxPlayers=12, currentPlayers=12, status='waiting', players=present)
        self.assertIsNotNone(self.player.idle())
        self.room = room(maxPlayers=12, currentPlayers=12, status='playing', players=seats)
        self.assertIsNotNone(self.player.idle())

    def test_missing_room_is_not_a_game_but_other_errors_wait(self):
        for error in (seat.Wait('platform-error', code=404), HTTPError('', 404, '', None, None)):
            self.room = error
            self.assertIsNotNone(self.player.idle())
        for error in (seat.Wait('platform-error', code=503), HTTPError('', 503, '', None, None), TimeoutError()):
            self.room = error
            with self.subTest(error=error), self.assertRaises(type(error)):
                self.player.idle()
        self.write_log(READY)
        self.requests.clear()
        self.assertIsNotNone(self.player.idle())
        self.assertEqual(self.requests, [])

    def test_unfinished_game_blocks_until_settled(self):
        self.write_log(READY + task(PREP) + MODEL + task(GAME))
        self.assertIsNotNone(self.player.idle())
        for change in (dict(endedAt=None), dict(result=None), dict(gameId=456), dict(playerAgentIds=[41]),
                       dict(endedAt=datetime.now(timezone.utc).isoformat())):
            with self.subTest(change=change):
                self.game = dict(RESULT, **change)
                self.assertIsNone(self.player.idle())
                self.assertIn('结算', self.player.reason)
        # 切版后旧局重投，也要重新核实结算。
        mark = self.player.marker()
        with self.player.log.open('a', encoding='utf-8') as stream:
            stream.write(READY + task(GAME, 'replay', silent=True))
        os.utime(self.player.log, (1, 1))
        self.assertIsNone(self.player.idle(mark))
        self.game = dict(RESULT)
        self.assertIsNotNone(self.player.idle(mark))

    def test_in_flight_work_offline_or_recent_activity_blocks(self):
        for partial in (task(PREP), task(GAME), MODEL):
            lines = partial.splitlines(keepends=True)
            for n in range(1, len(lines)):
                with self.subTest(n=n, partial=partial):
                    self.write_log(READY + ''.join(lines[:n]))
                    self.assertIsNone(self.player.idle())
        self.write_log(READY)
        os.utime(self.player.log)
        self.assertIsNone(self.player.idle())
        self.write_log(READY)
        self.player.connection = lambda: 0
        self.assertIsNone(self.player.idle())

    def test_new_activity_during_check_blocks_and_stop_rechecks(self):
        proof = self.player.idle()

        def get(path):
            with self.player.log.open('a', encoding='utf-8') as stream:
                stream.write(task(PREP))
            return self.get(path)

        self.client.return_value = get
        self.assertIsNone(self.player.idle())
        with patch.object(seat, 'systemctl') as control:
            self.assertFalse(self.player.stop(proof, 'old'))
            control.assert_not_called()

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
        self.write_log(READY + task(GAME))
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

    def test_eliminated_before_settlement_and_pending_postgame(self):
        self.write_log(READY + task(GAME))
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
            if route == 'arena/room/12':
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
