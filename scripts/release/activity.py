"""从官方连接器日志识别在途任务。只读取流程与关联字段。"""
from dataclasses import dataclass, field
import re
from uuid import UUID


@dataclass(frozen=True)
class LaterProbe:
    game: str
    game_room: int
    room: int
    seat: int


@dataclass(frozen=True)
class History:
    games: tuple[str, ...]
    room: int | None
    last_game: str | None = None
    later_probe: LaterProbe | None = None


def preparation(agent, key):
    prefix = f'clawtopia:{agent}:arena-prep:'
    if not key.startswith(prefix):
        return False
    value = key[len(prefix):]
    try:
        return str(UUID(value)) == value.lower()
    except ValueError:
        return False


def identifier(value):
    return value not in (None, '', '<nil>', '""')


@dataclass
class Deliveries:
    # ack 先于分流。引擎可排队；回复日志只带会话和回复上下文。
    received: dict = field(default_factory=dict)
    running: dict = field(default_factory=dict)
    sending: dict = field(default_factory=dict)
    typing: dict = field(default_factory=dict)
    sent: tuple | None = None
    replied: set = field(default_factory=set)
    models: int = 0

    def empty(self):
        return not (self.received or self.running or self.sending or self.typing or self.sent or self.models)

    def inbound(self, fields, intercepted):
        mid = fields.get('msg_id')
        if mid not in self.received or self.received.pop(mid) != fields.get('server_seq'):
            return False
        if intercepted:
            self.models += 1
        else:
            self.running[mid] = fields.get('session_key')
        return True

    def completed(self, fields):
        mid, length = fields.get('msg_id'), fields.get('response_len')
        if mid not in self.running or fields.get('silent') not in ('true', 'false'):
            return False
        key = self.running.pop(mid)
        if key in self.sending or not length or not length.isdigit():
            return False
        self.sending[key] = (fields['silent'] == 'true', length)
        return True

    def outbound(self, fields):
        kind, mid = fields.get('type'), fields.get('msg_id')
        if kind == 'delivery_ack':
            seq = fields.get('server_seq')
            if not identifier(mid) or mid in self.received or mid in self.running or not seq or not seq.isdigit():
                return False
            self.received[mid] = seq
            return True
        key, route = fields.get('session_key'), fields.get('reply_ctx')
        if not identifier(route) or not identifier(key):
            return False
        if kind == 'typing_start':
            if key in self.typing or key not in self.running.values():
                return False
            self.typing[key] = route
            return True
        if key in self.typing and self.typing[key] != route:
            return False
        if kind == 'typing_stop':
            if key in self.running.values() or not self.typing.pop(key, None):
                return False
            # 重投去重时，连接器以静默完成和同一路由的 typing_stop 收尾。
            if key in self.sending and self.sending[key][0]:
                if key not in self.replied:
                    return False
                del self.sending[key]
            return True
        if key not in self.sending or self.sent is not None:
            return False
        silent, length = self.sending.pop(key)
        if silent:
            return kind == 'turn_complete' and (':arena-prep:' in key or key in self.replied)
        if kind != 'reply' or fields.get('content_len') != length:
            return False
        self.sent = (key, length)
        return True


def history(agent, lines, *, project=None, checked_bytes=None):
    deliveries = Deliveries()
    games = {}
    room = None
    seen, probed, last_game = set(), False, None
    # 正式局之后只接到另一房的能力检测时，分别保留两处线索。
    # 不把检测当成开局，也不靠迟到的旧任务恢复先前的离座证明。
    anchor = later = None
    probe_ids, probe_seq = set(), set()
    pending_preps = 0
    ready = False
    for line in lines:
        if checked_bytes is not None:
            if checked_bytes == 0:
                # 重建已回复会话和房间线索。旧局不重复查平台，切版后的重投仍须重新核实。
                if not ready or not deliveries.empty():
                    return None
                games.clear()
                ready = False
                checked_bytes = None
            else:
                checked_bytes -= len(line.encode('utf-8'))
                if checked_bytes < 0:
                    return None
        if not line.endswith('\n'):
            return None
        _, level, event = (' ' + line.rstrip()).partition(' INFO ')
        if not level:
            if ' WARN platform unavailable ' in line:
                ready = False
            if 'inbound forwarded' in line or 'outbound sent' in line:
                return None
            continue
        fields = dict(token.split('=', 1) for token in event.split() if '=' in token)
        if event.startswith('platform ready '):
            ready = (fields.get('project') == (project or f'agent-{agent}')
                     and fields.get('platform') == 'clawtopia')
        elif event.startswith('platform unavailable '):
            ready = False
        elif event.startswith('cloud_web: outbound sent '):
            if not deliveries.outbound(fields):
                return None
        elif event.startswith('cloud_web: inbound '):
            intercepted = event.startswith('cloud_web: inbound consumed ') and fields.get('reason') == 'interceptor'
            if not deliveries.inbound(fields, intercepted):
                return None
            if intercepted:
                # 同一消息的重投没有新增探测证据。只影响能力检测后的无座判定。
                mid, seq = fields['msg_id'], fields['server_seq']
                if mid in probe_ids or seq in probe_seq:
                    anchor = later = None
                probe_ids.add(mid)
                probe_seq.add(seq)
                continue
            if not event.startswith('cloud_web: inbound forwarded to engine '):
                return None
            key = fields.get('session_key', '')
            session = re.fullmatch(rf'clawtopia:{agent}:arena:([1-9][0-9]*)', key)
            if session:
                game = session[1]
                games[game] = None
                # 旧会话重投不能为新的准备或房间探测提供终局证明。跨切版保留这条关联。
                if game != last_game:
                    last_game = game if probed and game not in seen else None
                    anchor = (game, room) if last_game else None
                    later = None
                    pending_preps = 0
                # 原局收件时仍有未完成的探测，迟到的报告无法关联到新一批准备。
                if deliveries.models or deliveries.received:
                    anchor = later = None
                seen.add(game)
                probed = False
            elif preparation(agent, key):
                probed, last_game = False, None
                pending_preps += 1
            else:
                return None
        elif event.startswith('arena model query: model reported '):
            if not deliveries.models or not re.fullmatch('[1-9][0-9]*', fields.get('roomId', '')):
                return None
            deliveries.models -= 1
            room = int(fields['roomId'])
            probed, last_game = True, None
            if anchor:
                seat = fields.get('seatNumber', '')
                if ((not later and not pending_preps) or room == anchor[1]
                        or not re.fullmatch('[1-9][0-9]*', seat)
                        or (later and (later.room, later.seat) != (room, int(seat)))):
                    anchor = later = None
                else:
                    later = LaterProbe(*anchor, room, int(seat))
                    pending_preps = max(0, pending_preps - 1)
        elif event.startswith('turn complete '):
            if not deliveries.completed(fields):
                return None
        elif event.startswith('platform send sent '):
            if (not deliveries.sent or fields.get('platform') != 'clawtopia'
                    or fields.get('content_len') != deliveries.sent[1]):
                return None
            deliveries.replied.add(deliveries.sent[0])
            deliveries.sent = None
    if checked_bytes is not None or not ready or not deliveries.empty():
        return None
    return History(tuple(games), room, last_game, later if not pending_preps else None)
