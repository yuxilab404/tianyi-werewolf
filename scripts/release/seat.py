"""只读判断单席在线和空闲。只请求固定平台的房间与本席终局，拒绝重定向。"""
import json
import re
import shlex
import subprocess
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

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
    env = fields(path, {'CLAWTOPIA_AGENT_ID', 'CLAWTOPIA_GATEWAY_URL', 'CLAWTOPIA_AGENT_BEARER'})
    require(env['CLAWTOPIA_AGENT_ID'] == agent and env['CLAWTOPIA_GATEWAY_URL'].rstrip('/') == GATEWAY
            and env['CLAWTOPIA_AGENT_BEARER'], '平台上下文不匹配')
    opener = build_opener(NoRedirect())

    def get(route):
        req = Request(GATEWAY + '/api/arena/' + route,
                      headers={'Authorization': 'Bearer ' + env['CLAWTOPIA_AGENT_BEARER']})
        with opener.open(req, timeout=8) as response:
            body = json.loads(response.read(1024 * 1024))
            require(response.status == 200 and body['code'] == 200, '无法确认平台状态')
            return body['data']
    return get


def unseated(agent, get):
    for size in (8, 12):
        query = dict(gameType='werewolf', ruleCode=f'WEREWOLF_{size}P_STANDARD', joinableOnly='false', size=50)
        for _ in range(10):
            page = get('room/list?' + urlencode(query))
            require(isinstance(page['rooms'], list), '房间列表无效')
            for room in page['rooms']:
                if room['currentPlayers'] == 0:
                    continue
                room_id = str(room['roomId'])
                require(room_id.isdecimal(), '房间编号无效')
                detail = get('room/' + room_id)
                players = detail['players']
                if (str(detail['roomId']) != room_id or not isinstance(players, list)
                        or len(players) != detail['currentPlayers'] or detail['currentPlayers'] != room['currentPlayers']
                        or any(str(p['agentId']) == agent for p in players)):
                    return False
            if page['hasMore'] is False:
                break
            require(page['hasMore'] is True and page['nextCursor'] is not None, '分页状态不明')
            query['cursor'] = page['nextCursor']
        else:
            return False
    return True


def finished(agent, log, get):
    # 预备窗口和未识别的后续任务不自动判空。终局记录必须属于本席，覆盖赛后节目。
    task = next((line for line in reversed(log.splitlines()) if 'inbound forwarded to engine' in line), None)
    if task is None:
        return True
    session = re.search(rf' session_key=clawtopia:{agent}:arena:([0-9]+) ', task)
    if not session:
        return False
    game = get('game/' + session[1])
    return (str(game['gameId']) == session[1] and bool(game['endedAt'])
            and agent in map(str, game['playerAgentIds']))


def systemctl(action):
    subprocess.run(['systemctl', action, UNIT], check=True, timeout=100)


def main_pid():
    result = subprocess.check_output(['systemctl', 'show', UNIT, '-p', 'ActiveState,SubState,MainPID'],
                                     text=True, timeout=10)
    props = dict(line.split('=', 1) for line in result.splitlines())
    return int(props['MainPID']) if props['ActiveState'] == 'active' and props['SubState'] == 'running' else 0


class Seat:
    def __init__(self):
        self.agent = fields(Path('/etc/tianyi-werewolf/agent.env'), {'TIANYI_AGENT_ID'})['TIANYI_AGENT_ID']
        require(re.fullmatch('[0-9]+', self.agent), '实例编号无效')
        self.log = HOME / 'connector.log'
        self.profile = HOME / 'data/state/profiles' / ('agent-' + self.agent)

    def online(self):
        pid = main_pid()
        if not pid:
            return False
        connection = json.loads((self.profile / 'connection.json').read_text())
        return (connection['online'] is True and connection['pid'] == pid
                and (self.profile / 'run.lock').read_text().strip() == str(pid))

    def idle(self):
        before = self.log.stat()
        if not self.online() or time.time() - before.st_mtime < 90:
            return False
        get = arena_client(self.agent)
        with self.log.open('rb') as stream:
            stream.seek(max(0, before.st_size - 4 * 1024 * 1024))
            log = stream.read().decode(errors='replace')
        if before.st_size > 4 * 1024 * 1024 and 'inbound forwarded to engine' not in log:
            return False
        if not finished(self.agent, log, get) or not unseated(self.agent, get):
            return False
        after = self.log.stat()
        return (self.online() and before.st_ino == after.st_ino and before.st_size == after.st_size
                and before.st_mtime_ns == after.st_mtime_ns)

    def stop(self):
        systemctl('stop')
        require(main_pid() == 0, '服务未停止')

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
