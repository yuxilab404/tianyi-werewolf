"""全部使用离线样例和临时目录，不需要平台账号、GitHub 令牌或 systemd 权限。"""
import copy
import fcntl
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import bundle
import github_release as github
import seat
import update

SHA = '1' * 40
CANDIDATE = dict(sha=SHA, number=15, run=123)
FILES = {name: b'example' for name in bundle.REQUIRED}
FILES['REVISION'] = (SHA + '\n').encode()


def archive(extra=None):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode='w') as tar:
        for name, data in FILES.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            tar.addfile(entry, io.BytesIO(data))
        if extra:
            tar.addfile(extra)
    return output.getvalue()


DATA = archive()
HASH = bundle.digest(DATA)
META = dict(CANDIDATE, digest=HASH)
TARGET = 'main-' + SHA


class PackageTest(unittest.TestCase):
    def test_reproducible_allowlist(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = Path(__file__).resolve().parents[2]
            for part in ('core', 'adapters/dsh', 'scripts/linux'):
                shutil.copytree(source / part, root / part)
            shutil.copy(source / 'scripts/pack.mjs', root / 'scripts')
            launchers = {'arena.py', 'auto_start.py', 'tianyi-auto-start.service', 'tianyi-auto-start.timer'}
            for file in launchers:
                (root / 'scripts/linux' / file).write_text('synthetic launcher')
            first = bundle.build(root, SHA)
            self.assertTrue({'scripts/linux/' + file for file in launchers} <= bundle.read_bundle(first, SHA).keys())
            (root / 'scripts/linux/arena.py').unlink()
            with self.assertRaises(ValueError):
                bundle.build(root, SHA)
            (root / 'scripts/linux/arena.py').write_text('synthetic launcher')
            for path in ('core/weights.json', 'adapters/dsh/.env', 'scripts/linux/private.py', 'decisions.sqlite'):
                (root / path).write_text('private-test-value')
            self.assertEqual(first, bundle.build(root, SHA))
            self.assertNotIn(b'private-test-value', first)
            self.assertIn('plugin/adapters/dsh/local-model.mjs', bundle.read_bundle(first, SHA))

    def test_reject_unsafe_archive(self):
        for path in ('../escape', 'plugin/../../escape', '/etc/hosts', 'REVISION', 'core/model.json'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                bundle.read_bundle(archive(tarfile.TarInfo(path)), SHA)
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE):
            entry = tarfile.TarInfo('plugin/core/unsafe.mjs')
            entry.type = kind
            entry.linkname = 'REVISION'
            with self.assertRaises(ValueError):
                bundle.read_bundle(archive(entry), SHA)
        with self.assertRaises(ValueError):
            bundle.read_bundle(DATA, '2' * 40)

    def test_require_successful_main_push(self):
        repo = dict(full_name=github.REPO)
        run = dict(repository=repo, head_repository=repo, head_sha=SHA, head_branch='main', event='push',
                   run_number=15, id=123, status='completed', conclusion='success', path=github.WORKFLOW)
        with patch.object(github, 'api', return_value=dict(workflow_runs=[dict(run, run_number=14), run])):
            self.assertEqual(github.latest(), CANDIDATE)
        for change in (dict(event='pull_request'), dict(event='workflow_dispatch'), dict(head_branch='other'),
                       dict(path='unrelated.yml'), dict(head_repository=dict(full_name='test/fork')),
                       dict(conclusion='failure'), dict(status='queued'), dict(head_sha=SHA[:7])):
            with self.subTest(change=change), patch.object(
                    github, 'api', return_value=dict(workflow_runs=[dict(run, **change)])), self.assertRaises(ValueError):
                github.latest()

    def test_bind_release_to_job_digest_and_tag(self):
        jobs = [dict(name=name, head_sha=SHA, run_id=123, status='completed', conclusion='success')
                for name in ('test', 'linux-probe', 'secrets', 'release-' + HASH)]
        name = f'tianyi-{SHA}-{HASH}.tar'
        asset = dict(name=name, browser_download_url=f'{github.WEB}/releases/download/{TARGET}/{name}',
                     digest='sha256:' + HASH, size=len(DATA), state='uploaded')
        release = dict(tag_name=TARGET, draft=False, prerelease=False, published_at='2026-01-01',
                       author=dict(login='github-actions[bot]'), assets=[asset])
        inputs = [dict(jobs=jobs), dict(object=dict(sha=SHA, type='commit')), release]
        with patch.object(github, 'api', side_effect=inputs), patch.object(github, 'download', return_value=DATA):
            self.assertEqual(github.verified_release(CANDIDATE), (META, FILES))
        for change in (lambda a: a[0]['jobs'].pop(0), lambda a: a[0]['jobs'][1].update(conclusion='skipped'),
                       lambda a: a[0]['jobs'][2].update(head_sha='3' * 40),
                       lambda a: a[0]['jobs'][3].update(run_id=124),
                       lambda a: a[1]['object'].update(sha='3' * 40), lambda a: a[2].update(draft=True),
                       lambda a: a[2].update(prerelease=True),
                       lambda a: a[2]['assets'][0].update(browser_download_url='https://example.invalid'),
                       lambda a: a[2]['assets'][0].update(digest='sha256:' + '3' * 64)):
            invalid = copy.deepcopy(inputs)
            change(invalid)
            with patch.object(github, 'api', side_effect=invalid), self.assertRaises(ValueError):
                github.verified_release(CANDIDATE)
        with patch.object(github, 'api', side_effect=inputs), patch.object(
                github, 'download', return_value=b'X' + DATA[1:]), self.assertRaises(ValueError):
            github.verified_release(CANDIDATE)


class SeatTest(unittest.TestCase):
    def test_last_task_must_be_settled_for_this_agent(self):
        log = 'INFO inbound forwarded to engine session_key=clawtopia:42:arena:123 chat_id=123'
        game = dict(gameId=123, endedAt='2026-01-01', playerAgentIds=[41, 42])
        for variant in (dict(endedAt=None), dict(gameId=456), dict(playerAgentIds=[41])):
            self.assertFalse(seat.finished('42', log, lambda _: dict(game, **variant)))
        self.assertTrue(seat.finished('42', log, lambda _: game))
        for session in ('arena-prep:456', 'arena:other', 'other:123'):
            self.assertFalse(seat.finished('42', log + '\n' + log.replace('arena:123', session), lambda _: game))

    def test_platform_guard_includes_hidden_seats_and_queue(self):
        identity = dict(identityType='AGENT', id=42, status='active')
        guard = dict(activeRoomId=None, allowed=True, requiresLeaveCurrent=False)
        def get(route):
            if route == 'users/me':
                return identity
            if route.startswith('arena/room/list?'):
                return dict(rooms=[dict(roomId=12, status='waiting', visibility='LISTED')])
            self.assertEqual(route, 'arena/room/12/entry-guard')
            return guard
        self.assertTrue(seat.unseated('42', get))
        self.assertFalse(seat.unseated('43', get))
        identity['inQueue'] = True
        self.assertFalse(seat.unseated('42', get))
        identity['inQueue'] = False
        for change in (dict(activeRoomId=78), dict(requiresLeaveCurrent=True), dict(allowed=False)):
            previous = guard.copy()
            guard.update(change)
            self.assertFalse(seat.unseated('42', get))
            guard = previous
        del guard['activeRoomId']
        self.assertFalse(seat.unseated('42', get))

    def test_stale_connection_and_log_are_not_ready(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(seat, 'main_pid', return_value=77):
            player = seat.Seat.__new__(seat.Seat)
            player.agent, player.profile = '42', Path(temp)
            (player.profile / 'run.lock').write_text('77\n')
            path = player.profile / 'connection.json'
            path.write_text(json.dumps(dict(pid=66, online=True)))
            self.assertFalse(player.online())
            path.write_text(json.dumps(dict(pid=77, online=True)))
            self.assertTrue(player.online())
            player.log = player.profile / 'connector.log'
            ready = f'tianyi:checked {SHA} READY\nINFO platform ready project=agent-42 platform=clawtopia\n'
            player.log.write_text(ready)
            with patch.object(seat, 'systemctl'), patch.object(seat.time, 'monotonic', side_effect=[0, 1, 55]), \
                    patch.object(seat.time, 'sleep'), self.assertRaises(TimeoutError):
                player.start(SHA)
            with patch.object(seat, 'systemctl', side_effect=lambda _: player.log.write_text(ready * 2)):
                player.start(SHA)

    def test_idle_rechecks_after_network(self):
        with tempfile.TemporaryDirectory() as temp:
            player = seat.Seat.__new__(seat.Seat)
            player.agent, player.log = '42', Path(temp) / 'connector.log'
            player.online = lambda: True
            player.log.write_text('connected')
            self.assertFalse(player.idle())
            os.utime(player.log, (1, 1))
            def get(_):
                player.log.write_text('inbound forwarded to engine')
                if _ == 'users/me':
                    return dict(identityType='AGENT', id=42, status='active')
                if _.endswith('entry-guard'):
                    return dict(activeRoomId=None, allowed=True, requiresLeaveCurrent=False)
                return dict(rooms=[dict(roomId=12, status='waiting', visibility='LISTED')])
            with patch.object(seat, 'arena_client', return_value=get):
                self.assertFalse(player.idle())


class FakeSeat:
    def __init__(self):
        self.events = []
        self.running = True
        self.busy = False
        self.reject = None

    def idle(self):
        return self.running and not self.busy

    def online(self):
        return self.running

    def stop(self):
        self.running = False
        self.events.append('stop')

    def start(self, revision):
        if self.running:
            raise AssertionError('重复启动')
        self.events.append('start:' + revision)
        if revision == self.reject:
            raise TimeoutError()
        self.running = True


class SwitchTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / 'runtimes/host/node_modules').mkdir(parents=True)
        (self.root / 'update.lock').touch()
        old = self.root / 'releases/baseline'
        (old / 'plugin/adapters/dsh').mkdir(parents=True)
        (old / 'plugin/adapters/dsh/index.mjs').touch()
        (self.root / 'current').symlink_to('releases/baseline')
        self.player = FakeSeat()
        self.worker = update.Updater(self.root, self.player)
        self.latest = self.enterContext(patch.object(update, 'latest', return_value=CANDIDATE))
        self.verified = self.enterContext(patch.object(update, 'verified_release', return_value=(META, FILES)))

    def test_switch_once_and_manual_rollback(self):
        private = self.root / 'private'
        private.write_text('private state fixture')
        self.worker.run('check')
        self.assertEqual(self.player.events, [])
        self.worker.run('update')
        self.assertEqual(self.worker.current(), TARGET)
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA])
        self.worker.run('update')
        self.latest.return_value = dict(CANDIDATE, number=14)
        self.worker.run('update')
        self.assertEqual(len(self.player.events), 2)
        self.worker.run('rollback')
        self.worker.run('update')
        self.assertEqual(self.player.events[-2:], ['stop', 'start:legacy'])
        self.assertEqual(self.worker.current(), 'baseline')
        self.assertEqual(private.read_text(), 'private state fixture')
        self.assertTrue((self.root / 'releases' / TARGET / 'bin/dsh').stat().st_mode & 0o111)

    def test_failed_readiness_restores_and_quarantines(self):
        self.player.reject = SHA
        with self.assertRaises(TimeoutError):
            self.worker.run('update')
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA, 'stop', 'start:legacy'])
        self.assertEqual(self.worker.current(), 'baseline')
        resumed = update.Updater(self.root, self.player)
        self.assertEqual(resumed.state['failed'], TARGET)
        resumed.run('update')
        self.assertEqual(len(self.player.events), 4)

    def test_interrupted_switch_waits_then_recovers(self):
        self.worker.stage(META, FILES)
        self.worker.point(TARGET)
        update.save(self.worker.journal, dict(number=15, pending=dict(old='baseline', new=TARGET)))
        self.player.busy = True
        update.Updater(self.root, self.player).run('update')
        self.assertEqual(self.player.events, [])
        self.player.busy = False
        update.Updater(self.root, self.player).run('update')
        self.assertEqual(self.worker.current(), 'baseline')
        self.assertEqual(self.player.events, ['stop', 'start:legacy'])

    def test_lock_busy_offline_and_validation_errors_leave_current_alone(self):
        with (self.root / 'update.lock').open('rb') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertIn('持锁', update.run_locked(self.root, 'update'))
            self.latest.assert_not_called()
        self.player.busy = True
        self.worker.run('update')
        self.player.busy = False
        self.player.running = False
        self.worker.run('update')
        self.player.running = True
        self.verified.side_effect = ValueError()
        with self.assertRaises(ValueError):
            self.worker.run('update')
        self.assertEqual(self.player.events, [])
        self.assertEqual(self.worker.current(), 'baseline')

    def test_never_replace_or_follow_a_lock_link(self):
        lock = self.root / 'update.lock'
        lock.unlink()
        lock.symlink_to('current/plugin/adapters/dsh/index.mjs')
        with self.assertRaises(OSError):
            update.run_locked(self.root, 'update')
        self.latest.assert_not_called()

    def test_actual_seating_entry_uses_same_exclusive_lock(self):
        with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
            from auto_start import locked, UPDATE_LOCK
        self.assertEqual(UPDATE_LOCK, update.BASE / 'update.lock')
        with locked(self.root, self.root / 'update.lock'):
            self.assertIn('持锁', update.run_locked(self.root, 'update'))
        self.latest.assert_not_called()
