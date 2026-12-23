"""Drive one synthetic game through the official connector, one action at a time."""
import asyncio
from collections import defaultdict
import json
import math
import os
import signal
import statistics
import time


SESSION_KEY = 'clawtopia:90001:arena:70001'
PREP_SESSION = 'clawtopia:90001:arena-prep:00000000-0000-4000-8000-000000000001'
PREP = ('clawtopia 狼人杀游戏即将开始，下面是回复能力检测，模拟开桌。'
        '\n\n本条消息请严格只回复：OK。\n\n除 OK 之外，不要回复其他内容。')
AGENT_ID = '90001'
CHAT_ID = '70001'
ACTION_TIMEOUT = 15


class ProbeError(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise ProbeError(message)


async def stop_process(proc):
    async def discard_stdout():
        while await proc.stdout.read(64 * 1024):
            pass

    # A failed table may have left a pipe full; consume it without storing the contents.
    drainer = asyncio.create_task(discard_stdout()) if proc.stdout is not None else None
    try:
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            await asyncio.wait_for(proc.wait(), 4)
    finally:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await proc.wait()
        if drainer is not None:
            await drainer


class GameProbe:
    def __init__(self):
        self.started_at = time.monotonic()
        self.first_task_at = None
        self.completed_at = None
        self.connector_started_at = None
        self.register_ms = None
        self.cold_ms = None
        self.sent = 0
        self.acks = 0
        self.replies = 0
        self.accepted = 0
        self.timeouts = 0
        self.without_deadline = 0
        self.timings = defaultdict(list)
        self.local_streams = 0
        self.rss_samples = []
        self.system_samples = []
        self.summary = None
        self.ready = False

    async def read_table(self, table):
        try:
            raw = await asyncio.wait_for(table.stdout.readline(), ACTION_TIMEOUT)
        except TimeoutError as error:
            raise ProbeError('table output timed out') from error
        require(raw, 'table closed output before result')
        message = json.loads(raw)
        require(isinstance(message, dict), 'invalid table record')
        require(message.get('type') in ('task', 'result'), 'unexpected table record type')
        return message

    async def receive(self, ws, sequence, task):
        prompt, kind = task.get('prompt'), task.get('kind')
        deadline = task.get('deadlineMs')
        require(isinstance(prompt, str) and prompt, 'invalid task prompt')
        require(isinstance(kind, str) and kind, 'invalid task kind')
        require('deadlineMs' in task and (deadline is None or
                (type(deadline) in (int, float) and math.isfinite(deadline))), 'invalid deadline')
        if deadline is None and kind != 'READY':
            self.without_deadline += 1
        timings = self.timings[kind]
        key = f'g{sequence}'
        route = f'route-{sequence * 17 + 3}'
        ack = replied = typing_stopped = False
        action = None
        start = time.monotonic()
        if self.first_task_at is None:
            self.first_task_at = start
        timeout = ACTION_TIMEOUT if deadline is None else (deadline - time.time() * 1000) / 1000
        session = PREP_SESSION if kind == 'READY' else SESSION_KEY
        frame = dict(type='message', msg_id=key, server_seq=sequence + 1,
                     session_key=session, chat_id=CHAT_ID, user_id='0',
                     chat_type='system', content=prompt, reply_ctx=route)
        try:
            async with asyncio.timeout(timeout):
                if timeout <= 0:
                    raise TimeoutError('task deadline elapsed')
                await ws.send(json.dumps(frame))
                if kind != 'READY':
                    self.sent += 1
                while not replied:
                    raw = await ws.recv()
                    received_at = time.monotonic()
                    received_epoch_ms = time.time() * 1000
                    msg = json.loads(raw)
                    if msg['type'] == 'delivery_ack':
                        require(not ack and msg['msg_id'] == key and msg['server_seq'] == sequence + 1,
                                'unexpected or duplicate delivery ack')
                        ack = True
                        if kind != 'READY':
                            self.acks += 1
                    elif msg['type'] == 'reply':
                        require(ack and msg['reply_ctx'] == route and msg['session_key'] == session,
                                'unexpected reply or missing delivery ack')
                        if kind != 'READY':
                            self.replies += 1
                        duration = round((received_at - start) * 1000, 1)
                        timings.append(duration)
                        if self.cold_ms is None:
                            self.cold_ms = duration
                        if deadline is not None and received_epoch_ms > deadline:
                            raise TimeoutError('reply past task deadline')
                        if kind == 'READY':
                            require(msg['content'] == 'OK', 'unexpected preparation response')
                            return None, typing_stopped
                        action = json.loads(msg['content'])
                        require(isinstance(action, dict), 'reply is not a JSON action object')
                        replied = True
                    elif msg['type'] == 'typing_stop' and msg.get('reply_ctx') == route:
                        typing_stopped = True
        except TimeoutError as error:
            self.timeouts += 1
            raise ProbeError(f'task {sequence}: timeout (ack={ack}, reply={replied})') from error
        return action, typing_stopped

    async def wait_idle(self, ws, sequence, typing_stopped):
        # The action deadline applies to the reply, not to the connector's busy flag.
        try:
            async with asyncio.timeout(ACTION_TIMEOUT):
                while not typing_stopped:
                    msg = json.loads(await ws.recv())
                    require(msg['type'] not in ('reply', 'delivery_ack'), 'duplicate reply or ack')
                    if msg['type'] == 'typing_stop' and msg.get('reply_ctx') == f'route-{sequence * 17 + 3}':
                        typing_stopped = True
        except TimeoutError as error:
            self.timeouts += 1
            raise ProbeError(f'task {sequence}: typing_stop timed out') from error
        await asyncio.sleep(0.05)

    async def exchange(self, ws, repository, env):
        frame = json.loads(await asyncio.wait_for(ws.recv(), ACTION_TIMEOUT))
        require(frame['type'] == 'register', 'missing register')
        require(str(frame.get('metadata', {}).get('skill_released_at_ms')) == '1700000000000',
                'connector did not report installed skill')
        self.register_ms = round((time.monotonic() - self.connector_started_at) * 1000, 1)
        await ws.send(json.dumps(dict(type='register_ack', ok=True)))
        _, idle = await self.receive(ws, 0, dict(prompt=PREP, kind='READY', deadlineMs=None))
        await self.wait_idle(ws, 0, idle)
        self.ready = True
        table = await asyncio.create_subprocess_exec(
            'node', 'scripts/table.mjs', cwd=repository, env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=2**20)
        try:
            message = await self.read_table(table)
            require(message['type'] == 'task', 'table did not send first task')
            while message['type'] == 'task':
                sequence = self.sent + 1
                action, typing_stopped = await self.receive(ws, sequence, message)
                table.stdin.write((json.dumps(action, ensure_ascii=False, allow_nan=False) + '\n').encode())
                await asyncio.wait_for(table.stdin.drain(), ACTION_TIMEOUT)
                message = await self.read_table(table)
                # A new task or terminal result is the independent acceptance of the last action.
                if message['type'] == 'task':
                    self.accepted += 1
                    await self.wait_idle(ws, sequence, typing_stopped)
            summary = message.get('summary')
            require(isinstance(summary, dict) and 'winner' in summary and
                    type(summary.get('accepted')) is int and summary['accepted'] == self.replies and
                    summary['accepted'] == self.accepted + 1, 'table acceptance count mismatch')
            self.accepted = summary['accepted']
            self.summary = summary
            self.completed_at = time.monotonic()
            await self.wait_idle(ws, sequence, typing_stopped)
            table.stdin.close()
            require(not await asyncio.wait_for(table.stdout.read(1), ACTION_TIMEOUT),
                    'extra table output after result')
            require(await asyncio.wait_for(table.wait(), ACTION_TIMEOUT) == 0,
                    'table exited with error')
        finally:
            await stop_process(table)
        # Include any late duplicate acknowledgements or replies in the verdict.
        try:
            async with asyncio.timeout(0.4):
                async for raw in ws:
                    require(json.loads(raw)['type'] not in ('reply', 'delivery_ack'),
                            'duplicate reply or ack after result')
                raise ProbeError('unexpected disconnect')
        except TimeoutError:
            pass
        require(self.sent == self.acks == self.replies == self.accepted, 'incomplete task exchange')

    def report(self, error=None):
        mib = 2**20
        timings = {}
        for kind, values in self.timings.items():
            ordered = sorted(values)
            timings[kind] = dict(count=len(ordered),
                                 p50_ms=statistics.median(ordered) if ordered else None,
                                 p95_ms=ordered[math.ceil(0.95 * len(ordered)) - 1] if ordered else None,
                                 max_ms=ordered[-1] if ordered else None)
        report = dict(game=True, ok=error is None, prepared=self.ready, result=self.summary,
                      sent=self.sent, acks=self.acks, replies=self.replies,
                      accepted=self.accepted, unconfirmed=self.sent - self.accepted,
                      unconfirmed_replies=self.replies - self.accepted,
                      timeouts=self.timeouts, without_deadline=self.without_deadline,
                      local_streams=self.local_streams, register_ms=self.register_ms,
                      cold_ms=self.cold_ms, duration_ms=round((time.monotonic() - self.started_at) * 1000, 1),
                      timings=timings)
        if self.first_task_at is not None:
            report['game_duration_ms'] = round(((self.completed_at or time.monotonic()) - self.first_task_at) * 1000, 1)
        if self.rss_samples:
            report['peak_MiB'] = dict(zip(['connector', 'children', 'combined'],
                                          [round(max(c) / mib, 1) for c in zip(*self.rss_samples)]))
        if self.system_samples:
            available, used_swap, swap_in, swap_out, total, swap_total = zip(*self.system_samples)
            report['system_MiB'] = dict(total=round(total[0] / mib, 1),
                                        min_available=round(min(available) / mib, 1),
                                        swap_total=round(swap_total[0] / mib, 1),
                                        peak_swap_used=round(max(used_swap) / mib, 1),
                                        swap_in=round((swap_in[-1] - swap_in[0]) / mib, 3),
                                        swap_out=round((swap_out[-1] - swap_out[0]) / mib, 3))
        if error is not None:
            # Do not print prompts, responses, connector/provider logs or exception data from input.
            report['error'] = str(error) if isinstance(error, ProbeError) else type(error).__name__
        return report
