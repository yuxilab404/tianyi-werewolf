"""全部使用离线样例和临时目录，不需要平台账号、GitHub 令牌或 systemd 权限。"""
import copy
import fcntl
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import bundle
import github_release as github
with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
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
        asset = dict(id=73, url=f'{github.API}/releases/assets/73', name=name,
                     browser_download_url=f'{github.WEB}/releases/download/{TARGET}/{name}',
                     digest='sha256:' + HASH, size=len(DATA), state='uploaded')
        release = dict(tag_name=TARGET, draft=False, prerelease=False, published_at='2026-01-01',
                       author=dict(login='github-actions[bot]'), assets=[asset])
        inputs = [dict(jobs=jobs), dict(object=dict(sha=SHA, type='commit')), release]
        with patch.object(github, 'api', side_effect=inputs), patch.object(github, 'urlopen') as fetch:
            response = fetch.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = DATA
            self.assertEqual(github.verified_release(CANDIDATE), (META, FILES))
            fetch.assert_called_once()
            request = fetch.call_args.args[0]
            self.assertEqual(request.full_url, asset['url'])
            self.assertEqual(request.get_header('Accept'), 'application/octet-stream')
            self.assertFalse(request.has_header('Authorization'))
        for change in (lambda a: a[0]['jobs'].pop(0), lambda a: a[0]['jobs'][1].update(conclusion='skipped'),
                       lambda a: a[0]['jobs'][2].update(head_sha='3' * 40),
                       lambda a: a[0]['jobs'][3].update(run_id=124),
                       lambda a: a[1]['object'].update(sha='3' * 40), lambda a: a[2].update(draft=True),
                       lambda a: a[2].update(prerelease=True),
                       lambda a: a[2]['assets'][0].update(id=True), lambda a: a[2]['assets'][0].update(id=0),
                       lambda a: a[2]['assets'][0].update(url='https://example.invalid'),
                       lambda a: a[2]['assets'][0].update(browser_download_url='https://example.invalid'),
                       lambda a: a[2]['assets'][0].update(digest='sha256:' + '3' * 64)):
            invalid = copy.deepcopy(inputs)
            change(invalid)
            with patch.object(github, 'api', side_effect=invalid), self.assertRaises(ValueError):
                github.verified_release(CANDIDATE)
        with patch.object(github, 'api', side_effect=inputs), patch.object(
                github, 'download', return_value=b'X' + DATA[1:]), self.assertRaises(ValueError):
            github.verified_release(CANDIDATE)


class InstallTest(unittest.TestCase):
    def test_upgrade_keeps_service_and_lock_and_backups(self):
        # 在临时目录运行真实安装流程，仅替换机器路径和 systemd 读数。
        here = Path(__file__).resolve().parent
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        units = root / 'units'
        drop = units / 'tianyi-werewolf.service.d'
        drop.mkdir(parents=True)
        shutil.copy(here / 'ready.conf', drop / '90-tianyi-ready.conf')
        for unit in ('tianyi-werewolf-update.timer', 'tianyi-werewolf-update.service'):
            shutil.copy(here / unit, units / unit)
        (root / 'baseline/plugin').mkdir(parents=True)
        (root / 'current').symlink_to('baseline')
        (root / 'agent.env').touch()
        old = root / 'updater'
        old.mkdir()
        shutil.copy(here / 'ready.mjs', old)
        (old / 'update.py').write_text('prior')
        lock = root / 'update.lock'
        lock.touch()
        inode = lock.stat().st_ino
        script = (here / 'install.sh').read_text().replace('/opt/tianyi-werewolf', str(root)).replace(
            '/etc/systemd/system', str(units)).replace('/etc/tianyi-werewolf', str(root))
        preamble = """id() { echo 0; }
systemctl() {
  case "$1" in
    is-active) return 0 ;;
    show) echo "$FAKE_UNIT" ;;
    *) exit 8 ;;
  esac
}
"""
        def run(status):
            return subprocess.run(['sh', '-s', '--', '--upgrade'], cwd=here, input=preamble + script,
                                  env=dict(os.environ, FAKE_UNIT=status), capture_output=True, text=True)
        self.assertNotEqual(run('active').returncode, 0)
        with lock.open('rb') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            self.assertNotEqual(run('inactive').returncode, 0)
        self.assertEqual((old / 'update.py').read_text(), 'prior')
        result = run('inactive')
        self.assertEqual(result.returncode, 0, result.stderr)
        backup, = root.glob('updater-backup.*')
        self.assertEqual((backup / 'update.py').read_text(), 'prior')
        self.assertEqual(lock.stat().st_ino, inode)
        self.assertEqual((old / 'arena.py').read_bytes(), (here.parent / 'linux/arena.py').read_bytes())
        for name in ('activity.py', 'seat.py', 'update.py'):
            self.assertEqual((old / name).read_bytes(), (here / name).read_bytes())
        probe = subprocess.run([sys.executable, '-EsB', str(old / 'update.py'), '--help'], capture_output=True)
        self.assertEqual(probe.returncode, 0, probe.stderr)


class SeatTest(unittest.TestCase):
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


class FakeSeat(seat.Seat):
    def __init__(self):
        self.events = []
        self.running = True
        self.busy = False
        self.reject = None
        self.reason = '合成占用'

    def idle(self, checked=None):
        if self.running and not self.busy:
            return seat.Snapshot(101, (1, 2, 3, 4))
        return None

    def unregistered(self, anchor):
        return not self.running and not self.busy and bool(anchor)

    def online(self):
        return self.running

    def stop(self, proof, version):
        if self.running and (not proof or self.busy):
            return False
        self.running = False
        self.events.append('stop')
        return True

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
        self.root = Path(directory.name).resolve()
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
        self.assertIn('没有进行中的对局和任务', self.worker.run('check'))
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
        with patch.object(seat, 'inactive', return_value=True), patch.object(seat, 'systemctl') as control, \
                self.assertRaises(TimeoutError):
            self.worker.run('update')
        control.assert_called_once_with('stop')
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA, 'start:legacy'])
        self.assertEqual(self.worker.current(), 'baseline')
        resumed = update.Updater(self.root, self.player)
        self.assertEqual(resumed.state['failed'], TARGET)
        resumed.run('update')
        self.assertEqual(len(self.player.events), 3)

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
        self.verified.side_effect = ValueError()
        with self.assertRaises(ValueError):
            self.worker.run('update')
        self.verified.side_effect = None
        self.player.busy = True
        self.worker.run('update')
        self.player.busy = False
        self.player.running = False
        self.worker.run('update')
        self.assertEqual(self.player.events, [])
        self.assertEqual(self.worker.current(), 'baseline')

    def test_countdown_after_staging_does_not_consume_release(self):
        for changed in (None, 'changed'):
            with self.subTest(changed=changed), patch.object(self.player, 'idle', side_effect=['ready', changed]):
                self.assertIn('推迟', self.worker.run('update'))
            self.assertEqual(self.worker.current(), 'baseline')
            self.assertFalse(self.worker.journal.exists())
        with patch.object(self.player, 'idle', side_effect=['ready', TimeoutError()]), self.assertRaises(TimeoutError):
            self.worker.run('update')
        self.assertEqual(self.player.events, [])
        self.assertEqual(update.Updater(self.root, self.player).state, {'number': 0})
        self.worker.run('update')
        self.assertEqual(self.worker.current(), TARGET)
        with patch.object(self.player, 'idle', side_effect=['ready', None]):
            self.assertIn('推迟', self.worker.run('rollback'))
        self.assertEqual(self.worker.current(), TARGET)
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA])

    def test_interruption_before_stop_does_not_burn_sequence(self):
        with patch.object(self.player, 'idle', side_effect=[self.player.idle(), KeyboardInterrupt()]), \
                self.assertRaises(KeyboardInterrupt):
            self.worker.run('update')
        self.assertFalse(self.worker.journal.exists())
        with patch.object(self.player, 'stop', side_effect=KeyboardInterrupt()), self.assertRaises(KeyboardInterrupt):
            self.worker.run('update')
        retry = update.Updater(self.root, self.player)
        self.assertIn('等待重试', retry.run('update'))
        self.assertEqual(retry.state, {'number': 0})
        self.assertIn('READY', retry.run('update'))
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA])

    def test_interrupted_offline_candidate_with_work_rejoins_before_recovery(self):
        self.worker.stage(META, FILES)
        self.worker.point(TARGET)
        pending = dict(old='baseline', new=TARGET, number=15, log=[1, 2, 3, 4])
        update.save(self.worker.journal, dict(number=0, pending=pending))
        self.player.running = False
        self.player.busy = True
        self.player.unregistered = lambda _: False
        with patch.object(seat, 'inactive', return_value=True):
            worker = update.Updater(self.root, self.player)
            self.assertIn('等待', worker.run('update'))
        self.assertEqual(self.player.events, ['start:' + SHA])
        self.assertEqual(worker.current(), TARGET)
        self.assertIn('等待', worker.run('update'))
        self.player.busy = False
        self.assertIn('READY', worker.run('update'))
        self.assertEqual(worker.current(), 'baseline')
        self.assertEqual(worker.state['number'], 15)

    def test_new_work_after_registration_defers_automatic_recovery(self):
        start = self.player.start
        def interrupted(version):
            start(version)
            self.player.busy = True
            raise TimeoutError()
        with patch.object(self.player, 'start', side_effect=interrupted), self.assertRaises(TimeoutError):
            self.worker.run('update')
        self.assertEqual(self.player.events, ['stop', 'start:' + SHA])
        self.assertEqual(self.worker.current(), TARGET)
        self.assertIn('pending', self.worker.state)
        self.assertIn('等待', self.worker.run('update'))
        self.player.busy = False
        self.worker.run('update')
        self.assertEqual(self.worker.current(), 'baseline')

    def test_auto_start_skips_while_updater_holds_lock(self):
        with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
            from auto_start import locked, Wait
        def check_lock():
            with self.assertRaises(Wait) as caught:
                with locked(self.root, self.root / 'update.lock'):
                    self.fail('入座不应取得更新锁')
            self.assertEqual(caught.exception.reason, 'running')
            return CANDIDATE
        self.latest.side_effect = check_lock
        with patch.object(update, 'Seat', return_value=self.player):
            self.assertIn('READY', update.run_locked(self.root, 'update'))
        self.latest.assert_called_once()

    def test_busy_stages_once_then_switches_without_another_download(self):
        self.player.busy = True
        for _ in range(2):
            self.assertIn('已备好', self.worker.run('update'))
        self.verified.assert_called_once_with(CANDIDATE)
        self.assertEqual((self.worker.current(), self.player.events), ('baseline', []))
        self.assertFalse(self.worker.journal.exists())
        self.player.busy = False
        self.verified.side_effect = AssertionError('不应再次下载')
        self.assertIn('READY', self.worker.run('update'))
        self.assertEqual(self.worker.current(), TARGET)
        self.verified.assert_called_once()

    def test_check_never_stages_and_foreign_directory_is_rejected(self):
        self.player.busy = True
        self.assertIn('未切换', self.worker.run('check'))
        target = self.root / 'releases' / TARGET
        self.assertFalse(target.exists())
        self.worker.run('update')
        (target / 'release.json').write_text(json.dumps(dict(META, sha='0' * 40)))
        self.player.busy = False
        with self.assertRaises(ValueError):
            self.worker.run('update')
        self.assertEqual(self.player.events, [])

    def test_staged_files_are_reverified_before_reuse(self):
        self.player.busy = True
        self.worker.run('update')
        self.player.busy = False
        target = self.root / 'releases' / TARGET
        engine = target / 'plugin/core/engine.mjs'
        modules = target / 'node_modules'
        original, link = engine.read_bytes(), modules.readlink()

        def relink():
            modules.unlink()
            modules.symlink_to(self.root)

        for change in (lambda: engine.write_bytes(b'changed'), engine.unlink,
                       lambda: (engine.unlink(), engine.symlink_to(target / 'REVISION')), relink):
            with self.subTest(change=change), self.assertRaises((ValueError, OSError)):
                change()
                self.worker.run('update')
            for path in (engine, modules):
                path.unlink(missing_ok=True)
            engine.write_bytes(original)
            modules.symlink_to(link)
            self.assertEqual(self.worker.current(), 'baseline')
        self.assertEqual(self.player.events, [])
        self.verified.assert_called_once()
        # 旧更新器留下的目录没有清单，仍须下载后逐个比对。
        (target / 'files.json').unlink()
        self.assertIn('READY', self.worker.run('update'))
        self.assertEqual(self.verified.call_count, 2)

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
