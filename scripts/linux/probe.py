"""Linux loopback test. No platform account, service installation or real game."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import platform
import shlex
import shutil
import signal
import resource
import statistics
import subprocess
import sys
import tempfile
import time

import psutil
from websockets.asyncio.server import serve

from game import ACTION_TIMEOUT, AGENT_ID, GameProbe, ProbeError, require, stop_process

HERE = Path(__file__).resolve().parent
REPOSITORY = HERE.parents[1]
CASES = [
    ('TY_TEST/SPEECH', dict(actionType='SPEECH', actionData={}, speech='天弈本地回环测试。')),
    ('TY_TEST/VOTE', dict(actionType='VOTE', actionData=dict(target=2))),
    ('TY_TEST/SKILL', dict(actionType='SKILL', actionData=dict(target=3))),
    ('unrelated', None),
]


def prepare(root, deps, game=False, semantic=False, pairs=False, bundle=None):
    require(platform.system() == 'Linux' and platform.machine() == 'x86_64', 'Linux x86_64 required')
    for name, version in [('@deepseek-ai/dsh', '0.3.0-rc.4'),
                          ('@deepseek-ai/dsh-llm', '0.3.0-rc.4'),
                          ('@clawtopia/clawtopia-connector', '0.1.8')]:
        require(json.loads((deps / name / 'package.json').read_text())['version'] == version, name)
    profile = root / 'dsh-home/profiles/acp'
    modules = profile / 'node_modules'
    modules.mkdir(parents=True)
    (modules / '@deepseek-ai').symlink_to(deps / '@deepseek-ai')
    pkg = modules / 'dsh-plugin-tianyi'
    pkg.mkdir()
    guard_file = HERE / 'guard.py'
    if bundle is not None:
        # 与正式安装共用解包器，回环中的插件和断网保护都来自待发布的同一份字节。
        sys.path.insert(0, str(REPOSITORY / 'scripts/release'))
        from bundle import read_bundle, unpack
        sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPOSITORY, text=True).strip()
        release = root / 'release'
        unpack(read_bundle(bundle.read_bytes(), sha), release)
        shutil.copytree(release / 'plugin', pkg, dirs_exist_ok=True)
        guard_file = release / 'scripts/linux/guard.py'
    else:
        output = subprocess.check_output(['node', 'scripts/pack.mjs', str(root)], cwd=REPOSITORY,
                                         text=True, timeout=60)
        lines = output.strip().splitlines()
        require(lines, 'missing package file name')
        tar = (root / lines[-1]).resolve()
        require(tar.parent == root.resolve() and tar.is_file(), 'package file missing in staging directory')
        subprocess.run(['tar', 'xzf', tar, '--strip-components=1', '-C', pkg], check=True, timeout=60)
    shutil.copy(pkg / ('acp.player.yml' if game else 'acp.patch.yml'), profile / 'cordis.patch.yml')
    (root / 'home').mkdir()
    (root / 'work').mkdir()
    (root / 'state').mkdir(mode=0o700)
    # A discovered skill adds a skill-catalog message after the actual user task.
    skill = root / 'dsh-home/skills/clawtopia-agent-skill'
    skill.mkdir(parents=True)
    (skill / 'SKILL.md').write_text('---\nname: clawtopia-agent-skill\nversion: 0.0.1\n'
                                    'description: Synthetic offline test only.\n'
                                    'SKILL_RELEASED_AT_MS: 1700000000000\n---\n')
    # No inherited HOME, model credentials, proxies or external plugin paths.
    env = dict(PATH=f"{root}:{Path(shutil.which('node')).parent}:/usr/bin:/bin",
               HOME=str(root / 'home'), DSH_HOME=str(root / 'dsh-home'),
               TIANYI_STATE_DIR=str(root / 'state'), TIANYI_AGENT_ID=AGENT_ID, LANG='C.UTF-8')
    if semantic:
        for name in ('TIANYI_SEMANTIC_FILE', 'TIANYI_SEMANTIC_SHA256'):
            require(os.environ.get(name), 'missing semantic model configuration')
            env[name] = os.environ[name]
    if pairs:
        for name in ('TIANYI_PAIR_FILE', 'TIANYI_PAIR_SHA256'):
            require(os.environ.get(name), 'missing pair model configuration')
            env[name] = os.environ[name]
    # Disable core dumps for the two intentional SIGSYS controls.
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    guard = [sys.executable, str(guard_file)]
    for family in ['AF_INET', 'AF_INET6']:
        result = subprocess.run([*guard, sys.executable, '-c',
                                 f'import socket; socket.socket(socket.{family})'], cwd=root, env=env, timeout=10)
        require(result.returncode == -signal.SIGSYS, 'socket kill control failed')
    wrapper = root / 'dsh'
    cmd = shlex.join([*guard, str(deps / '.bin/dsh')])
    wrapper.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/argv.$$"\n'
                       f'exec {cmd} "$@" 2>> "$HOME/stderr"\n')
    wrapper.chmod(0o700)
    return env


async def exchange(ws, timings, cycles, samples, checkpoints, burst):
    frame = json.loads(await ws.recv())
    require(frame['type'] == 'register', 'missing register')
    await ws.send(json.dumps(dict(type='register_ack', ok=True)))
    for i, (prompt, expected) in enumerate(CASES * cycles, 1):
        key = f'm{i}'
        start = time.monotonic()
        await ws.send(json.dumps(dict(type='message', msg_id=key, server_seq=i,
                                      session_key='demo', chat_id='demo', user_id='42',
                                      chat_type='private', content=prompt, reply_ctx=key)))
        ack = replied = False
        while True:
            try:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
            except TimeoutError as error:
                raise TimeoutError(f'{key}: ack={ack}, replied={replied}') from error
            if msg['type'] == 'delivery_ack':
                require(msg['msg_id'] == key and msg['server_seq'] == i, 'ack mismatch')
                ack = True
            if not burst and msg['type'] == 'typing_stop' and msg.get('reply_ctx') == key and replied:
                # The connector may still be clearing its busy flag at reply time.
                await asyncio.sleep(0.05)
                break
            if msg['type'] == 'reply':
                require(not replied, 'duplicate reply')
                replied = True
                require(ack and msg['reply_ctx'] == key and msg['session_key'] == 'demo',
                        'reply mismatch')
                actual = msg['content']
                require((actual == 'UNSUPPORTED' if expected is None else json.loads(actual) == expected),
                        f'unexpected reply for {key}')
                timings.append(round(1000 * (time.monotonic() - start), 1))
                if i % 20 == 0 and samples:
                    checkpoints.append(round(samples[-1][2] / 2**20, 1))
                if burst:
                    break
    # Include late extra replies in the test, without counting typing notifications.
    try:
        async with asyncio.timeout(0.4):
            async for raw in ws:
                require(json.loads(raw)['type'] != 'reply', 'duplicate reply')
            raise RuntimeError('unexpected disconnect')
    except TimeoutError:
        pass


def sample_system(samples):
    memory = psutil.virtual_memory()
    swap = psutil.swap_memory()
    samples.append((memory.available, swap.used, swap.sin, swap.sout, memory.total, swap.total))


async def sample(proc, samples, system_samples=None):
    try:
        parent = psutil.Process(proc.pid)
    except psutil.NoSuchProcess:
        return
    while proc.returncode is None:
        if system_samples is not None:
            sample_system(system_samples)
        try:
            children = parent.children(recursive=True)
            rss = [p.memory_info().rss for p in [parent, *children]]
            samples.append((rss[0], sum(rss[1:]), sum(rss)))
        except psutil.NoSuchProcess:
            pass
        await asyncio.sleep(0.02)


async def run(root, deps, env, cycles, burst, game=None):
    timings, samples, checkpoints = [], [], []
    if game is not None:
        samples = game.rss_samples
    done = asyncio.get_running_loop().create_future()
    connected = asyncio.Event()
    reconnect_waiter = None

    async def reconnect(ws):
        nonlocal reconnect_waiter
        require(reconnect_waiter is None, 'unexpected second reconnect attempt')
        reconnect_waiter = asyncio.get_running_loop().create_future()
        # Simulate transport loss, not a graceful WebSocket CLOSE exchange.
        ws.transport.abort()
        try:
            await asyncio.wait_for(ws.wait_closed(), ACTION_TIMEOUT)
            require(ws.close_code == 1006, 'expected abnormal gateway disconnect')
            return await asyncio.wait_for(reconnect_waiter, ACTION_TIMEOUT)
        except TimeoutError as error:
            raise ProbeError('connector did not reconnect') from error

    async def handle(ws):
        try:
            if game is None:
                await exchange(ws, timings, cycles, samples, checkpoints, burst)
            else:
                if connected.is_set():
                    require(reconnect_waiter is not None and not reconnect_waiter.done(),
                            'unexpected game connection')
                    reconnect_waiter.set_result(ws)
                    await ws.wait_closed()
                    return
                connected.set()
                await game.exchange(ws, REPOSITORY, env, reconnect if game.replay is not None else None)
            if not done.done():
                done.set_result(True)
            await ws.wait_closed()
        except Exception as error:
            if not done.done():
                done.set_exception(error)

    async with serve(handle, '127.0.0.1', 0) as server:
        port = server.sockets[0].getsockname()[1]
        config = root / 'data/config/profiles/demo/config.json'
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps(dict(configVersion=1, profileId='demo', agentId=AGENT_ID if game is not None else '123',
                          ownerUserId='987', runtime='deepseek', token='synthetic',
                          gatewayUrl=f'ws://127.0.0.1:{port}', workDir=str(root / 'work'))))
        config.chmod(0o600)
        cli = deps / '@clawtopia/clawtopia-connector/bin/binaries/linux-amd64/clawtopia'
        with (root / 'connector.log').open('w') as log:
            if game is not None:
                sample_system(game.system_samples)
                game.connector_started_at = time.monotonic()
            proc = await asyncio.create_subprocess_exec(
                cli, 'run', '--data-dir', root / 'data', '--profile', 'demo', env=env,
                cwd=root / 'work', stdout=log, stderr=log, start_new_session=True)
            monitor = asyncio.create_task(sample(proc, samples, game.system_samples if game is not None else None))
            exited = asyncio.create_task(proc.wait())
            try:
                if game is not None:
                    try:
                        await asyncio.wait_for(connected.wait(), ACTION_TIMEOUT)
                    except TimeoutError as error:
                        raise ProbeError('connector did not connect to gateway') from error
                completed, _ = await asyncio.wait((done, exited),
                                                  timeout=600 if game is not None else 30 + cycles * 2,
                                                  return_when=asyncio.FIRST_COMPLETED)
                if done in completed:
                    await done
                else:
                    require(exited not in completed, 'connector exited during exchange')
                    raise ProbeError('probe timed out during exchange')
                require(proc.returncode is None, 'connector exited early')
                launches = list((root / 'home').glob('argv.*'))
                if game is not None:
                    game.dsh_launches = len(launches)
                if game is not None and game.replay is not None:
                    # Re-registration may reuse the live DSH process or start another for the game session.
                    require(len(launches) >= 2, 'missing DSH session launch')
                else:
                    require(len(launches) == (2 if game is not None else 1), 'unexpected DSH launch count')
                for launch in launches:
                    args = launch.read_text().splitlines()
                    require(args[:2] == ['--profile', 'acp'] and args.count('--profile') == 1, 'unexpected profile')
                streams = (root / 'home/stderr').read_text().splitlines().count('tianyi:local-stream')
                require(any(s[1] for s in samples), 'missing DSH measurements')
                if game is None:
                    require(len(timings) == len(CASES) * cycles, 'missing replies')
                    require(streams == len(timings), 'local stream count mismatch')
                    print(json.dumps(dict(burst=burst, replies=len(timings), local_streams=streams,
                                          cold_ms=timings[0], warm_median_ms=statistics.median(timings[1:]),
                                          peak_MiB=dict(zip(['connector', 'children', 'combined'],
                                                            [round(max(c)/2**20, 1) for c in zip(*samples)])),
                                          rss_every_20_MiB=checkpoints,
                                          final_MiB=round(samples[-1][2]/2**20, 1))))
                else:
                    expected_streams = game.replies + 1 + (game.replay is not None)
                    require(streams == expected_streams, 'local stream count mismatch')
            finally:
                if not done.done():
                    done.cancel()
                try:
                    await stop_process(proc)
                finally:
                    await exited
                    await monitor
                    if game is not None:
                        log_path = root / 'home/stderr'
                        if log_path.exists():
                            game.local_streams = log_path.read_text().splitlines().count('tianyi:local-stream')
            if game is not None:
                require(game.local_streams == expected_streams, 'local stream count mismatch')
                # 包外更新器必须能识别官方连接器真实输出，包括断线重投的静默结束。
                sys.path.insert(0, str(REPOSITORY / 'scripts/release'))
                from activity import history
                from game import CHAT_ID
                with (root / 'connector.log').open() as events:
                    drained = history(AGENT_ID, events, project='demo')
                require(drained is not None and drained.games == (CHAT_ID,), 'connector tasks not drained')


def semantic_summary(game, env):
    rows, _, _ = game.local_snapshot(env)
    records = [json.loads(row[2]) for row in rows]
    version = records[0]['versions'].get('semanticVersion') if records else None
    require(version in {f"{kind}:{env['TIANYI_SEMANTIC_SHA256']}"
                        for kind in ('seat-cnn-v1', 'seat-ensemble-v1', 'seat-ensemble-v2', 'seat-ensemble-v3')}, 'unexpected semantic model')
    require(len(records) == game.accepted and all(
        r['versions'].get('semanticVersion') == version for r in records), 'semantic version mismatch')
    audits = [r['audit'] for r in records if r['type'] == 'turn']
    require(audits and all(a.get('semanticVersion') == version for a in audits), 'semantic replay mismatch')
    statements = [s for a in audits for s in a['evidence']['statements']]
    # 规则只补充明确的身份声明、退水、弃票和撤票，其余条目都须来自模型。
    supplements = [s for s in statements if 'estimate' not in s]
    require(all(s['kind'] in {'claim', 'withdraw', 'abstain'} for s in supplements), 'unexpected statement source')
    info = dict(pinned_records=len(rows), audited_turns=len(audits),
                estimates=len(statements) - len(supplements), rule_supplements=len(supplements))
    if 'TIANYI_PAIR_SHA256' in env:
        expected = 'pair-logit-v2:' + env['TIANYI_PAIR_SHA256']
        require(all(r['versions'].get('pairVersion') == expected for r in records), 'pair version mismatch')
        require(all(a['pair']['version'] == expected for a in audits), 'pair replay mismatch')
        applied = [a for a in audits if a['pair']['applied']]
        require(applied and all(a['selected']['actionType'] in ('DAY_VOTE', 'DAY_VOTE_ABSTAIN')
                                and len(a['pair']['logits']) == 28 for a in applied), 'pair weight not used')
        info['pair_turns'] = len(applied)
    return info


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('prefix', type=Path)
    parser.add_argument('--bundle', type=Path, help='verify the staged deployment archive')
    parser.add_argument('--cycles', type=int, default=5, help='loopback repetitions')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--burst', action='store_true', help='send next task immediately after reply')
    modes.add_argument('--game', action='store_true', help='play one complete synthetic game (eight seats by default)')
    parser.add_argument('--twelve', action='store_true', help='play the twelve-seat guard scenario with --game')
    parser.add_argument('--reconnect', action='store_true', help='disconnect and replay an accepted game task')
    parser.add_argument('--prep-wait', type=int, default=0, help='seconds between preparation and opening')
    parser.add_argument('--semantic', action='store_true', help='use the explicitly configured local speech model')
    parser.add_argument('--pairs', action='store_true', help='check optional pair weights on a villager turn')
    args = parser.parse_args()
    if args.twelve and not args.game:
        parser.error('--twelve requires --game')
    if args.twelve and (args.semantic or args.pairs):
        parser.error('--semantic and --pairs use eight-seat weights only')
    if args.pairs and not args.semantic:
        parser.error('--pairs requires --semantic')
    if args.semantic and not args.game:
        parser.error('--semantic requires --game')
    if args.reconnect and not args.game:
        parser.error('--reconnect requires --game')
    if not 0 <= args.prep_wait <= 60 or (args.prep_wait and not args.reconnect):
        parser.error('--prep-wait requires --reconnect and 0..60 seconds')
    require(1 <= args.cycles <= 250, 'cycles must be between 1 and 250')
    deps = args.prefix.resolve() / 'node_modules'
    with tempfile.TemporaryDirectory(prefix='tianyi-') as tmp:
        root = Path(tmp)
        game = GameProbe(reconnect=args.reconnect, prep_wait=args.prep_wait, twelve=args.twelve) if args.game else None
        try:
            env = prepare(root, deps, args.game, args.semantic, args.pairs, args.bundle)
            asyncio.run(run(root, deps, env, args.cycles, args.burst, game))
            if args.semantic:
                semantic = semantic_summary(game, env)
        except Exception as error:
            if game is not None:
                print(json.dumps(game.report(error)))
                sys.exit(1)
            for path in [root / 'connector.log', root / 'home/stderr']:
                if path.exists():
                    print(path.read_text()[-1200:], file=sys.stderr)
            raise
        if game is not None:
            report = game.report()
            if args.semantic:
                report['semantic'] = semantic
            print(json.dumps(report))
