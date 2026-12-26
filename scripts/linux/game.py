"""Drive one synthetic game through the official connector, one action at a time."""
import asyncio
from collections import defaultdict
from contextlib import closing
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import sqlite3
import statistics
import time


SESSION_KEY = 'clawtopia:90001:arena:70001'
PREP_SESSION = 'clawtopia:90001:arena-prep:00000000-0000-4000-8000-000000000001'
PREP = ('clawtopia 狼人杀游戏即将开始，下面是回复能力检测，模拟开桌。'
        '\n\n本条消息请严格只回复：OK。\n\n除 OK 之外，不要回复其他内容。')
AGENT_ID = '90001'
CHAT_ID = '70001'
ACTION_TIMEOUT = 15
TWELVE_RULE = 'WEREWOLF_12P_STANDARD'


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
    def __init__(self, reconnect=False, prep_wait=0, twelve=False):
        self.twelve = twelve
        self.prep_wait = prep_wait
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
        self.registrations = 0
        self.registration_identity = None
        self.referee_submissions = 0
        self.dsh_launches = None
        self.replay = dict(sent=0, acks=0, replies=0, referee_submissions=0,
                           referee_accepted=0, completed=False) if reconnect else None

    @staticmethod
    def frame(sequence, task):
        session = PREP_SESSION if task['kind'] == 'READY' else SESSION_KEY
        return dict(type='message', msg_id=f'g{sequence}', server_seq=sequence + 1,
                    session_key=session, chat_id=CHAT_ID, user_id='0', chat_type='system',
                    content=task['prompt'], reply_ctx=f'route-{sequence * 17 + 3}')

    async def register(self, ws):
        frame = json.loads(await asyncio.wait_for(ws.recv(), ACTION_TIMEOUT))
        require(frame['type'] == 'register', 'missing register')
        require(str(frame.get('metadata', {}).get('skill_released_at_ms')) == '1700000000000',
                'connector did not report installed skill')
        identity = tuple(frame.get(key) for key in ('platform', 'client', 'project', 'transport'))
        if self.registration_identity is None:
            self.registration_identity = identity
        else:
            require(identity == self.registration_identity, 'connector changed registration identity')
        await ws.send(json.dumps(dict(type='register_ack', ok=True)))
        self.registrations += 1

    @staticmethod
    def local_snapshot(env):
        state = Path(env['TIANYI_STATE_DIR']) / 'decisions.sqlite'
        with closing(sqlite3.connect(state.as_uri() + '?mode=ro', uri=True)) as db:
            rows = db.execute('SELECT session, kind, data FROM decisions ORDER BY id').fetchall()
        log = (Path(env['HOME']) / 'stderr').read_text().splitlines()
        return rows, log.count('tianyi:local-stream'), sum(line.startswith('tianyi:rejected ') for line in log)

    async def replay_after_reconnect(self, ws, sequence, task, env, reconnect):
        report = self.replay
        before, streams, rejected = self.local_snapshot(env)
        fingerprint = hashlib.sha256(task['prompt'].replace('\r\n', '\n').strip().encode()).hexdigest()
        matched = lambda rows: sum(json.loads(row[2]).get('fingerprint') == fingerprint for row in rows)
        report.update(kind=task['kind'], rows_before=len(before), matching_rows_before=matched(before))
        require(report['matching_rows_before'] == 1, 'replay original decision was not persisted exactly once')
        accepted, submissions = self.accepted, self.referee_submissions
        report['original_accepted'] = accepted
        started = time.monotonic()
        ws = await reconnect(ws)
        await self.register(ws)
        report['register_ms'] = round((time.monotonic() - started) * 1000, 1)
        # Fresh delivery identifiers but the same body and seat session: exercise provider deduplication,
        # even if the connector suppresses an already-seen message ID itself.
        frame = self.frame(sequence, task)
        typing_stopped = False
        try:
            async with asyncio.timeout(ACTION_TIMEOUT):
                await ws.send(json.dumps(frame))
                report['sent'] += 1
                while not (report['acks'] and typing_stopped):
                    msg = json.loads(await ws.recv())
                    if msg['type'] == 'delivery_ack':
                        report['acks'] += 1
                        require(report['acks'] == 1 and msg['msg_id'] == frame['msg_id'] and
                                msg['server_seq'] == frame['server_seq'], 'replay delivery ack mismatch')
                    elif msg['type'] == 'reply':
                        report['replies'] += 1
                        raise ProbeError('unexpected reply to replay')
                    elif msg['type'] == 'typing_stop' and msg.get('reply_ctx') == frame['reply_ctx']:
                        typing_stopped = True
        except TimeoutError as error:
            self.timeouts += 1
            raise ProbeError(f'replay timed out (acks={report["acks"]}, idle={typing_stopped})') from error
        # Observe the completed request's quiet period, including late replies.
        try:
            async with asyncio.timeout(0.4):
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg['type'] == 'reply':
                        report['replies'] += 1
                        raise ProbeError('late reply to replay')
                    if msg['type'] == 'delivery_ack':
                        report['acks'] += 1
                        raise ProbeError('late delivery ack to replay')
                raise ProbeError('unexpected disconnect after replay')
        except TimeoutError:
            pass
        after, after_streams, after_rejected = self.local_snapshot(env)
        report.update(rows_after=len(after), matching_rows_after=matched(after),
                      local_streams=after_streams - streams, rejections=after_rejected - rejected,
                      referee_submissions=self.referee_submissions - submissions,
                      referee_accepted=self.accepted - accepted)
        require(report['local_streams'] == 1 and report['rejections'] == 0, 'replay did not reach provider cleanly')
        require(after == before, 'replay changed persisted decisions')
        require(report['referee_submissions'] == 0 and report['referee_accepted'] == 0,
                'replay reached referee')
        report['completed'] = True
        return ws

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
        frame = self.frame(sequence, task)
        key, route, session = frame['msg_id'], frame['reply_ctx'], frame['session_key']
        ack = replied = typing_stopped = False
        action = None
        start = time.monotonic()
        if self.first_task_at is None:
            self.first_task_at = start
        timeout = ACTION_TIMEOUT if deadline is None else (deadline - time.time() * 1000) / 1000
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

    async def exchange(self, ws, repository, env, reconnect=None):
        await self.register(ws)
        self.register_ms = round((time.monotonic() - self.connector_started_at) * 1000, 1)
        _, idle = await self.receive(ws, 0, dict(prompt=PREP, kind='READY', deadlineMs=None))
        await self.wait_idle(ws, 0, idle)
        self.ready = True
        # 只模拟准备完毕到正式开局间的等待。裁判尚未启动，不延长任何任务或重连时限。
        if self.prep_wait:
            await asyncio.sleep(self.prep_wait)
        villager = not self.twelve and env.get('TIANYI_TEST_VILLAGER') == '1'
        scenario = ['--villager'] if villager else []
        if self.twelve:
            scenario = ['--twelve']
        table = await asyncio.create_subprocess_exec(
            'node', 'scripts/table.mjs', *scenario, cwd=repository, env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=2**20)
        try:
            message = await self.read_table(table)
            require(message['type'] == 'task', 'table did not send first task')
            sequence = 1
            while message['type'] == 'task':
                task = message
                action, typing_stopped = await self.receive(ws, sequence, task)
                if self.twelve and sequence == 1:
                    require(task['kind'] == action.get('actionType') == 'CONFIRM_GAME_BRIEF' and
                            action.get('actionData') == dict(ruleCode=TWELVE_RULE, selfSeat=12),
                            'twelve-seat opening mismatch')
                table.stdin.write((json.dumps(action, ensure_ascii=False, allow_nan=False) + '\n').encode())
                await asyncio.wait_for(table.stdin.drain(), ACTION_TIMEOUT)
                self.referee_submissions += 1
                message = await self.read_table(table)
                # A new task or terminal result is the independent acceptance of the last action.
                if message['type'] == 'task':
                    self.accepted += 1
                    await self.wait_idle(ws, sequence, typing_stopped)
                    sequence += 1
                    if self.replay is not None and self.accepted == 1:
                        require(task['kind'] == 'CONFIRM_GAME_BRIEF', 'missing replay opening task')
                        require(reconnect is not None, 'reconnect handler missing')
                        ws = await self.replay_after_reconnect(ws, sequence, task, env, reconnect)
                        sequence += 1
            summary = message.get('summary')
            require(isinstance(summary, dict) and 'winner' in summary and
                    type(summary.get('accepted')) is int and summary['accepted'] == self.replies and
                    summary['accepted'] == self.accepted + 1, 'table acceptance count mismatch')
            if self.twelve:
                require(summary.get('ruleCode') == TWELVE_RULE and summary.get('maxPlayers') == 12
                        and summary.get('seats') == 12 and summary.get('selfSeat') == 12
                        and summary.get('role') == 'GUARD' and summary.get('reviews') == 2
                        and len(self.timings['POSTGAME_REVIEW_SPEAK']) == 2,
                        'twelve-seat game or review mismatch')
            elif villager:
                require(summary.get('seats') == 8 and summary.get('role') == 'VILLAGER',
                        'eight-seat villager game mismatch')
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
        require(self.referee_submissions == self.accepted, 'referee submission count mismatch')
        if self.replay is not None:
            require(self.replay['completed'] and self.registrations == 2, 'reconnect scenario incomplete')
            rows, _, _ = self.local_snapshot(env)
            require(len(rows) == self.accepted and len({row[0] for row in rows}) == 1,
                    'game persisted decision or session count mismatch')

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
        if self.replay is not None:
            report.update(prep_wait_s=self.prep_wait, registrations=self.registrations, dsh_launches=self.dsh_launches,
                          referee_submissions=self.referee_submissions, replay=self.replay,
                          wire_sent=self.sent + self.replay['sent'],
                          wire_acks=self.acks + self.replay['acks'],
                          wire_replies=self.replies + self.replay['replies'])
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
