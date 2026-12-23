"""只读判断单席在线和空闲。只请求固定平台的房间与本席终局，拒绝重定向。"""
from dataclasses import dataclass
from datetime import datetime
import json
import re
import shlex
import stat
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from activity import history
from arena import Arena, Wait, count, find_player, number
from bundle import require

UNIT = 'tianyi-werewolf.service'
HOME = Path('/var/lib/ty-player')
GATEWAY = 'https://clawtopia.baidu.com'


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fields(path, keys):
    # 环境文件只作数据读取，不 source 执行。只支持连接器的单行赋值形式。
    values = {}
    for line in path.read_text().splitlines():
        key, _, value = line.removeprefix('export ').partition('=')
        if key in keys:
            values[key], = shlex.split(value)
    return values


def arena_client(agent):
    path = HOME / 'work/.clawtopia' / f'agent-{agent}' / 'context.env'
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077
            and info.st_uid == Path(f'/proc/{main_pid()}').stat().st_uid, '不安全的本席上下文')
    env = fields(path, {'CLAWTOPIA_AGENT_ID', 'CLAWTOPIA_GATEWAY_URL', 'CLAWTOPIA_AGENT_BEARER'})
    require(env['CLAWTOPIA_AGENT_ID'] == agent and env['CLAWTOPIA_GATEWAY_URL'].rstrip('/') == GATEWAY
            and env['CLAWTOPIA_AGENT_BEARER'], '平台上下文不匹配')
    opener = build_opener(NoRedirect())

    def get(route):
        req = Request(GATEWAY + '/api/' + route,
                      headers={'Authorization': 'Bearer ' + env['CLAWTOPIA_AGENT_BEARER']})
        with opener.open(req, timeout=8) as response:
            body = json.loads(response.read(1024 * 1024))
            if response.status == 200 and body.get('code') == 404:
                raise Wait('platform-error', code=404)
            require(response.status == 200 and body['code'] == 200, '无法确认平台状态')
            return body['data']
    return get


QUIET_SECONDS = 90


def settled(agent, game_id, get):
    if game_id is None:
        return True
    game = get('arena/game/' + game_id)
    if (str(game.get('gameId')) != game_id or not game.get('endedAt') or not game.get('result')
            or not isinstance(game.get('playerAgentIds'), list) or agent not in map(str, game['playerAgentIds'])):
        return False
    try:
        end = datetime.fromisoformat(game['endedAt'])
    except (TypeError, ValueError):
        return False
    return end.tzinfo is not None and time.time() - end.timestamp() >= QUIET_SECONDS


def waiting(room, agent):
    # 等待房通常省略 gameId。两个倒计时字段都应显式为空。
    player = find_player(room, agent)
    if (not player or room.get('gameType') != 'WEREWOLF' or room.get('status', '').upper() != 'WAITING'
            or room.get('gameId') is not None or room.get('currentGameId') is not None
            or room['currentPlayers'] >= room['maxPlayers'] or room.get('prestartPhase') != 'CLEAR'
            or room.get('autoStartAt', False) is not None or room.get('readyDeadlineAt', False) is not None
            or any(room.get(k) for k in ('preparingSeats', 'livenessSeats', 'failedLivenessSeats', 'forceEndProgress'))
            or player.get('status') != 'joined' or player.get('readyStatus') != 'ready'
            or player.get('prestartConfirmStatus') != 'NOT_REQUIRED'):
        return None
    return (number(room['roomId']), number(player['seatNumber']), room['maxPlayers'],
            room.get('prestartVersion'), room.get('managementVersion'),
            tuple(sorted((number(p['seatNumber']), number(p['agentId'])) for p in room['players'])))


def busy(data):
    return (any(data.get(key) is not None for key in ('currentGameId', 'gameId'))
            or any(data.get(key, False) is not False for key in ('inQueue', 'queued', 'matching')))


class Lobby(Arena):
    """固定安装房间读取实现，只注入本席 GET。"""

    def __init__(self, get):
        self.request = get

    def location(self, agent, hint):
        me = self.request('users/me')
        if (me.get('identityType') != 'AGENT' or number(me.get('id')) != agent
                or me.get('status') != 'active' or busy(me)):
            return None
        rows = self.rooms()
        occupied = {key for key, row in rows.items() if count(row)}
        named = number(me['activeRoomId']) if me.get('activeRoomId') is not None else None
        occupied.update(key for key in (named, hint) if key)
        if len(occupied) > 24:
            return None
        # 公开列表可能没有本席所在房。旧探测只提供查找线索，不能单独证明当前占用。
        mine = None
        for key in sorted(occupied):
            try:
                room = self.detail(key)
            except (Wait, HTTPError) as error:
                if key == hint and key != named and key not in rows and error.code == 404:
                    continue
                raise
            if find_player(room, agent):
                if mine or (named and key != named):
                    return None
                mine = waiting(room, agent)
                if not mine:
                    return None
        if named and not mine:
            return None
        target = mine[0] if mine else next((key for key, row in rows.items()
                    if row.get('visibility') == 'LISTED' and row.get('status', '').upper() == 'WAITING'
                    and count(row) < row['maxPlayers']), None)
        if not target:
            return None
        guard = self.request(f'arena/room/{target}/entry-guard')
        if busy(guard) or 'activeRoomId' not in guard:
            return None
        if guard['activeRoomId'] is not None:
            active = number(guard['activeRoomId'])
            if not mine:
                # 只读检查额外指出了未列出的房间，必须回到该房确认。
                if active in rows:
                    return None
                mine = waiting(self.detail(active), agent)
                if not mine:
                    return None
                guard = self.request(f'arena/room/{active}/entry-guard')
            if (mine[0] != active or busy(guard) or 'activeRoomId' not in guard
                    or guard['activeRoomId'] not in (None, active, str(active))):
                return None
        if (guard.get('allowed') is not True or guard.get('requiresLeaveCurrent') is not False
                or any(d.get('isInRoom', bool(mine)) is not bool(mine) for d in (me, guard))):
            return None
        if not mine:
            # 已有座位时 entry-guard 也可能返回空房号，空房号本身不足以排除隐藏占用。
            if me.get('isInRoom') is False or guard.get('isInRoom') is False:
                return ('unseated',)
            return None
        return mine if waiting(self.detail(mine[0]), agent) == mine else None


def systemctl(action):
    subprocess.run(['systemctl', action, UNIT], check=True, timeout=100)


def main_pid():
    result = subprocess.check_output(['systemctl', 'show', UNIT, '-p', 'ActiveState,SubState,MainPID'],
                                     text=True, timeout=10)
    props = dict(line.split('=', 1) for line in result.splitlines())
    return int(props['MainPID']) if props['ActiveState'] == 'active' and props['SubState'] == 'running' else 0


def inactive():
    result = subprocess.check_output(['systemctl', 'show', UNIT, '-p', 'ActiveState,MainPID'],
                                     text=True, timeout=10)
    props = dict(line.split('=', 1) for line in result.splitlines())
    return props['ActiveState'] in ('inactive', 'failed') and props['MainPID'] == '0'


@dataclass(frozen=True)
class Snapshot:
    pid: int
    log: tuple
    location: tuple

    def describe(self):
        if self.location == ('unseated',):
            return '确认未入座'
        return f'空闲等待房 {len(self.location[-1])}/{self.location[2]}'


class Seat:
    def __init__(self):
        self.agent = fields(Path('/etc/tianyi-werewolf/agent.env'), {'TIANYI_AGENT_ID'})['TIANYI_AGENT_ID']
        require(re.fullmatch('[0-9]+', self.agent), '实例编号无效')
        self.log = HOME / 'connector.log'
        self.profile = HOME / 'data/state/profiles' / ('agent-' + self.agent)

    def connection(self):
        pid = main_pid()
        if not pid:
            return 0
        try:
            record = json.loads((self.profile / 'connection.json').read_text())
            if (record['online'] is True and record['pid'] == pid
                    and (self.profile / 'run.lock').read_text().strip() == str(pid)):
                return pid
        except (FileNotFoundError, json.JSONDecodeError):
            return 0
        return 0

    def online(self):
        return bool(self.connection())

    def marker(self):
        info = self.log.lstat()
        require(stat.S_ISREG(info.st_mode), '连接器日志类型不符')
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns

    def idle(self, checked=None):
        self.reason = '连接未就绪或近期有活动'
        pid, before = self.connection(), self.marker()
        if not pid or time.time_ns() - before[-1] < QUIET_SECONDS * 1_000_000_000:
            return None
        self.reason = '任务未结束或日志不完整'
        # 仅跳过前次成功切换已逐局核实的前缀。不能按任意字节窗口截断任务。
        with self.log.open('rb') as stream:
            if checked:
                if tuple(checked[:2]) != before[:2] or checked[2] > before[2]:
                    return None
                stream.seek(checked[2])
            work = history(self.agent, (line.decode('utf-8') for line in stream))
        if not work:
            return None
        get = arena_client(self.agent)
        self.reason = '对局未确认结算或仍在赛后窗口'
        if any(not settled(self.agent, game, get) for game in work.games):
            return None
        self.reason = '房态未确认或已进入准备和游戏阶段'
        location = Lobby(get).location(int(self.agent), work.room)
        if not location:
            return None
        self.reason = '核验期间活动变化'
        if self.connection() == pid and self.marker() == before:
            return Snapshot(pid, before, location)
        return None

    def stop(self, proof, version):
        if self.connection() != proof.pid or self.marker() != proof.log:
            return False
        systemctl('stop')
        require(inactive(), '服务未停止')
        if self.marker() != proof.log:
            self.start(version)
            return False
        return True

    def resume(self, version):
        if self.online():
            return True
        if not inactive():
            return False
        self.start(version)
        return True

    def unregistered(self, anchor):
        # 仅在同一段启动日志证明尚未注册、也没有收件时允许离线回退。
        before = self.marker()
        if not anchor or tuple(anchor[:2]) != before[:2] or anchor[2] > before[2]:
            return False
        with self.log.open('rb') as stream:
            stream.seek(anchor[2])
            for line in stream:
                if not line.endswith(b'\n') or any(event in line for event in (
                        b'platform ready', b'cloud_web: inbound', b'outbound sent',
                        b'message received', b'processing message', b'turn complete')):
                    return False
        return self.marker() == before

    def retire(self, version, anchor, checked):
        if self.online():
            proof = self.idle(checked)
            return bool(proof and self.stop(proof, version))
        if not self.unregistered(anchor):
            # 新版以前可能已接管一局。中断恢复先让它重新上线，等确认局间再退。
            self.resume(version)
            return False
        systemctl('stop')
        require(inactive(), '服务未停止')
        if self.unregistered(anchor):
            return True
        self.start(version)
        return False

    def start(self, revision):
        before = self.log.stat()
        systemctl('start')
        until = time.monotonic() + 45
        while time.monotonic() < until:
            try:
                if self.online():
                    with self.log.open('rb') as stream:
                        stream.seek(before.st_size)
                        events = stream.read().decode(errors='replace').splitlines()
                    ready = f'INFO platform ready project=agent-{self.agent} platform=clawtopia'
                    if (self.log.stat().st_ino == before.st_ino
                            and f'tianyi:checked {revision} READY' in events
                            and any(line.endswith(ready) for line in events)):
                        return
            except (FileNotFoundError, json.JSONDecodeError):
                pass
            time.sleep(1)
        raise TimeoutError('本次启动未完成插件检查与平台注册')
