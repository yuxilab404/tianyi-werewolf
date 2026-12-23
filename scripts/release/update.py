"""单席安装器。只有已由管理员安装的这份脚本可以切换 current 和控制服务。"""
import argparse
from contextlib import ExitStack
import fcntl
import json
import os
import stat
import sys
import tempfile
from pathlib import Path

from bundle import require, unpack
from github_release import latest, verified_release
from seat import Seat

BASE = Path('/opt/tianyi-werewolf')
AUTO_LOCK = Path('/var/lib/ty-auto-start/lock')
AUTO_CONFIG = Path('/etc/tianyi-werewolf/auto-start.env')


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
            stage.chmod(0o755)
            stage.rename(target)
            sync_dir(self.releases)
        return target.name

    def point(self, name):
        self.directory(name)
        with tempfile.TemporaryDirectory(dir=self.root) as temp:
            link = Path(temp) / 'current'
            link.symlink_to(Path('releases') / name)
            os.replace(link, self.link)
            sync_dir(self.root)

    def recover(self, interrupted=False):
        pending = self.state['pending']
        old = pending['old']
        current = self.current()
        require(current in (old, pending['new']), '中断后版本已被外部更改')
        if current != old or not self.seat.online():
            # 中断后可能已过很久，不能打断在此期间开始的对局。
            if interrupted and self.seat.online() and not self.seat.idle():
                return '等待空闲后恢复'
            self.seat.stop()
            self.point(old)
            self.seat.start(revision(self.directory(old)))
        restored = {**self.state, 'current': old, 'failed': pending['new']}
        del restored['pending']
        save(self.journal, restored)
        self.state = restored
        return f'已恢复 {old} READY'

    def switch(self, old, new, number):
        require(self.current() == old and old != new, '版本已变化')
        self.directory(new)
        self.state = {**self.state, 'number': number, 'pending': {'old': old, 'new': new}}
        save(self.journal, self.state)
        try:
            self.seat.stop()
            self.point(new)
            self.seat.start(revision(self.directory(new)))
            state = {'number': number, 'previous': old, 'current': new}
            save(self.journal, state)
            self.state = state
        except Exception:
            print(self.recover(), file=sys.stderr, flush=True)
            raise
        return f'{old} → {new} READY'

    def run(self, mode):
        old = self.current()
        if mode == 'status':
            return json.dumps({'current': old, 'online': self.seat.online(), 'state': self.state})
        if 'pending' in self.state:
            require(mode == 'update', '有中断的切换，请先运行更新器恢复')
            return self.recover(interrupted=True)
        require(self.state.get('current', old) == old, 'current 与安装记录不符')
        if mode == 'rollback':
            previous = self.state.get('previous')
            require(previous and self.seat.idle(), '无历史版本或未确认空闲')
            return self.switch(old, previous, self.state['number'])
        candidate = latest()
        if candidate['number'] <= self.state['number']:
            return '没有更新的成功发布'
        meta, files = verified_release(candidate)
        if not self.seat.idle():
            return '等待服务在线且空闲'
        if mode == 'check':
            return '已核验，未切换 ' + json.dumps(meta)
        new = self.stage(meta, files)
        if old == new:
            return '已运行目标版本'
        return self.switch(old, new, meta['number'])


def run_locked(root, mode):
    with ExitStack() as stack:
        # 入座任务由动态用户创建自己的锁，管理员只读打开，绝不替换或更改属主。
        locks = [root / 'update.lock']
        if AUTO_LOCK.exists():
            locks.append(AUTO_LOCK)
        elif AUTO_CONFIG.exists() and (root / 'current/scripts/linux/auto_start.py').is_file():
            return '等待自动开局任务初始化互斥锁'
        for path in locks:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            stack.callback(os.close, fd)
            require(stat.S_ISREG(os.fstat(fd).st_mode), '互斥锁类型不符')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return '其他操作持锁，跳过'
        return Updater(root, Seat()).run(mode)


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
