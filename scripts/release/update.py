"""单席安装器。只有已由管理员安装的这份脚本可以切换 current 和控制服务。"""
import argparse
import fcntl
import json
import os
import stat
import sys
import tempfile
from pathlib import Path

from bundle import REQUIRED, digest, require, unpack
from github_release import latest, verified_release
from seat import Seat

BASE = Path('/opt/tianyi-werewolf')


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(path, value):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as out:
        json.dump(value, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)
    sync_dir(path.parent)


def revision(directory):
    marker = directory / 'REVISION'
    return marker.read_text().strip() if marker.exists() else 'legacy'


class Updater:
    def __init__(self, root, seat):
        self.root = root
        self.seat = seat
        self.link = root / 'current'
        self.releases = root / 'releases'
        self.journal = root / 'update-state.json'
        self.state = json.loads(self.journal.read_text()) if self.journal.exists() else {'number': 0}

    def directory(self, name):
        path = self.releases / name
        require(path.resolve(strict=True).parent == self.releases and not path.is_symlink()
                and (path / 'plugin/adapters/dsh/index.mjs').is_file(), '无效的版本目录')
        return path

    def current(self):
        path = self.link.resolve(strict=True)
        require(self.link.is_symlink() and path == self.directory(path.name), 'current 不在版本目录内')
        return path.name

    def stage(self, meta, files):
        target = self.releases / ('main-' + meta['sha'])
        modules = self.root / 'runtimes/host/node_modules'
        require(modules.is_dir(), '缺少本地宿主')
        if target.exists():
            self.directory(target.name)
            require(json.loads((target / 'release.json').read_text()) == meta
                    and (target / 'node_modules').readlink() == modules
                    and all((target / name).read_bytes() == data for name, data in files.items()),
                    '同一提交已有不同内容')
            return target.name
        with tempfile.TemporaryDirectory(dir=self.releases) as temp:
            stage = Path(temp)
            unpack(files, stage)
            (stage / 'node_modules').symlink_to(modules)
            save(stage / 'release.json', meta)
            save(stage / 'files.json', {name: digest(data) for name, data in files.items()})
            stage.chmod(0o755)
            stage.rename(target)
            sync_dir(self.releases)
        return target.name

    def prepare(self, candidate):
        """备好的版本按验收时的清单重核全部文件，不重复下载。"""
        target = self.releases / ('main-' + candidate['sha'])
        manifest = target / 'files.json'
        if not manifest.exists():
            return self.stage(*verified_release(candidate))
        self.directory(target.name)
        meta = json.loads((target / 'release.json').read_text())
        files = json.loads(manifest.read_text())
        require(all(meta.get(key) == value for key, value in candidate.items())
                and (target / 'node_modules').readlink() == self.root / 'runtimes/host/node_modules'
                and REQUIRED <= files.keys()
                and all(not (target / name).is_symlink() and digest((target / name).read_bytes()) == expected
                        for name, expected in files.items()), '备好的版本与验收内容不符')
        return target.name

    def point(self, name):
        self.directory(name)
        with tempfile.TemporaryDirectory(dir=self.root) as temp:
            link = Path(temp) / 'current'
            link.symlink_to(Path('releases') / name)
            os.replace(link, self.link)
            sync_dir(self.root)

    def record(self, state):
        save(self.journal, state)
        self.state = state

    def recover(self):
        pending = self.state['pending']
        old = pending['old']
        current = self.current()
        require(current in (old, pending['new']), '中断后版本已被外部更改')
        original = {key: value for key, value in self.state.items() if key != 'pending'}
        prior = revision(self.directory(old))
        if current == old:
            if not self.seat.resume(prior):
                return '等待原版重新在线'
            # 中断发生在换链接之前。下次仍可重试同一份发布。
            if 'number' in pending and not pending.get('restoring'):
                self.record(original)
                return '保留原版，等待重试'
        else:
            version = revision(self.directory(current))
            if not self.seat.retire(version, pending.get('log'), self.state.get('checked')):
                return '等待空闲后恢复'
            self.record({**original, 'pending': {**pending, 'restoring': True}})
            self.point(old)
            self.seat.start(prior)
        self.record({**original, 'number': pending.get('number', original['number']),
                     'current': old, 'failed': pending['new']})
        return f'已恢复 {old} READY'

    def switch(self, old, new, number, proof):
        require(self.current() == old and old != new, '版本已变化')
        target = revision(self.directory(new))
        prior = revision(self.directory(old))
        if self.seat.idle(self.state.get('checked')) != proof:
            return '状态变化，推迟切换'
        original = self.state
        pending = {'old': old, 'new': new, 'number': number, 'log': proof.log}
        self.record({**original, 'pending': pending})
        try:
            if not self.seat.stop(proof, prior):
                self.record(original)
                return '状态变化，推迟切换'
            self.point(new)
            self.seat.start(target)
            self.record({'number': number, 'previous': old, 'current': new, 'checked': proof.log})
        except Exception:
            print(self.recover(), file=sys.stderr, flush=True)
            raise
        return f'{old} → {new} READY，{proof.describe()}'

    def run(self, mode):
        old = self.current()
        if mode == 'status':
            return json.dumps({'current': old, 'online': self.seat.online(), 'state': self.state})
        if 'pending' in self.state:
            require(mode == 'update', '有中断的切换，请先运行更新器恢复')
            return self.recover()
        require(self.state.get('current', old) == old, 'current 与安装记录不符')
        if mode == 'rollback':
            previous = self.state.get('previous')
            proof = self.seat.idle(self.state.get('checked')) if previous else None
            require(proof, '无历史版本或未确认空闲')
            return self.switch(old, previous, self.state['number'], proof)
        candidate = latest()
        if candidate['number'] <= self.state['number']:
            return '没有更新的成功发布'
        if mode == 'check':
            meta, _ = verified_release(candidate)
            proof = self.seat.idle(self.state.get('checked'))
            return f'已核验，未切换，{proof.describe() if proof else self.seat.reason} ' + json.dumps(meta)
        # 忙的时候先把新版备好，空闲后直接换，不再受下载影响。
        new = self.prepare(candidate)
        if old == new:
            return '已运行目标版本'
        proof = self.seat.idle(self.state.get('checked'))
        if not proof:
            return '新版已备好，等待空闲，' + self.seat.reason
        return self.switch(old, new, candidate['number'], proof)


def run_locked(root, mode, seat_factory=None):
    # 管理员预建、入房任务共用同一个 inode。只读打开，绝不替换或跟随链接。
    fd = os.open(root / 'update.lock', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as lock:
        require(stat.S_ISREG(os.fstat(fd).st_mode), '互斥锁类型不符')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return '其他操作持锁，跳过'
        return Updater(root, (seat_factory or Seat)()).run(mode)


if __name__ == '__main__':
    os.umask(0o022)
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['update', 'check', 'status', 'rollback'])
    try:
        print(run_locked(BASE, parser.parse_args().mode))
    except Exception as exc:
        # 不回显远端响应、运行配置或平台错误正文。
        print('更新未完成', type(exc).__name__, str(exc) if type(exc) is ValueError else '', file=sys.stderr)
        sys.exit(1)
