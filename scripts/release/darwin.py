"""单用户 launchd 适配。安装到独立、固定的 updater 目录，不从 current 导入控制代码。"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from seat import Seat, arena_client, require
from update import run_locked

ROOT = Path(__file__).resolve().parent.parent
HOME = ROOT / 'player'
DOMAIN = f'gui/{os.getuid()}'
CTL = '/bin/launchctl'


def label(agent):
    require(re.fullmatch('[1-9][0-9]*', agent), '非法实例编号')
    return 'local.tianyi.player.' + agent


def job_pid(name):
    # list 单个服务，未加载时用完整服务列表区分不存在和 launchd 查询失败。
    result = subprocess.check_output([CTL, 'list'], text=True, timeout=5)
    rows = [line.split() for line in result.splitlines() if line.split()[-1:] == [name]]
    if not rows:
        require(result.startswith('PID') and len(result.splitlines()) > 1, '无法确定服务状态')
        return None
    row, = rows
    return 0 if row[0] == '-' else int(row[0])


def established(pid):
    result = subprocess.run(['/usr/sbin/lsof', '-nP', '-a', '-p', str(pid), '-iTCP:443',
                             '-sTCP:ESTABLISHED', '-Fn'], capture_output=True, timeout=5)
    return result.returncode == 0 and any(line.endswith(b':443') for line in result.stdout.splitlines())


class DarwinSeat(Seat):
    def __init__(self, agent):
        self.agent = agent
        self.name = label(agent)
        self.log = HOME / 'connector.log'
        self.profile = HOME / 'data/state/profiles' / ('agent-' + agent)
        self.plist = Path.home() / 'Library/LaunchAgents' / (self.name + '.plist')

    def client(self):
        return arena_client(self.agent, HOME, os.getuid())

    def connection(self):
        pid = self.check_pid(job_pid(self.name))
        return pid if pid and established(pid) else 0

    def stopped(self):
        if job_pid(self.name) is not None:
            return False
        try:
            pid = int((self.profile / 'run.lock').read_text())
            require(pid > 1, '锁文件异常')
            os.kill(pid, 0)
        except (FileNotFoundError, ProcessLookupError):
            return True
        return False

    def control(self, action):
        if action == 'start':
            require(self.stopped(), '原进程尚未退出')
            subprocess.run([CTL, 'bootstrap', DOMAIN, self.plist], check=True, timeout=30)
        else:
            require(action == 'stop', '未知指令')
            if job_pid(self.name) is not None:
                subprocess.run([CTL, 'bootout', DOMAIN + '/' + self.name], check=True, timeout=60)
            until = time.monotonic() + 30
            while not self.stopped() and time.monotonic() < until:
                time.sleep(.25)


def seating(player, apply):
    # 开局脚本与配套 arena 固定在自己的路径，独立于更新器版本。
    import auto_start as auto
    agent = int(player.agent)
    auto.HOME = HOME
    os.environ['TIANYI_ARENA_RULE_CODE'] = 'WEREWOLF_12P_STANDARD'
    if not auto.open_hours(time.time()):
        return {'event': 'closed-hours'}

    def ready():
        folder = HOME / 'dsh-home'
        return (player.online() and (folder / 'skills/clawtopia-agent-skill/SKILL.md').is_file()
                and (folder / 'profiles/acp/cordis.patch.yml').resolve(strict=True)
                == (ROOT / 'current/plugin/acp.player.yml').resolve(strict=True))

    with auto.locked(ROOT / 'auto-state', ROOT / 'update.lock') as (state, save):
        with player.log.open('rb') as events:
            def check(who, current):
                return auto.task_guard(who, current, HOME, events.fileno())
            return auto.run_once(agent, auto.credentials(agent, HOME), None, state, save, ready,
                                 apply=apply, transfer=True, check_tasks=check)


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('agent')
    parser.add_argument('mode', choices=['status', 'update', 'rollback', 'check', 'preview', 'seat'])
    args = parser.parse_args()
    try:
        require(sys.platform == 'darwin' and ROOT.stat().st_uid == os.getuid()
                and not ROOT.stat().st_mode & 0o077, '需本用户的私有安装目录')
        player = DarwinSeat(args.agent)
        if args.mode in ('seat', 'preview'):
            print(json.dumps(seating(player, args.mode == 'seat')))
        else:
            print(run_locked(ROOT, args.mode, lambda: player))
    except Exception as exc:
        print('单席操作失败', type(exc).__name__, file=sys.stderr)
        sys.exit(1)
