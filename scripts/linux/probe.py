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

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[1] / 'adapters/dsh'
CASES = [
    ('TY_TEST/SPEECH', dict(actionType='SPEECH', actionData={}, speech='天弈本地回环测试。')),
    ('TY_TEST/VOTE', dict(actionType='VOTE', actionData=dict(target=2))),
    ('TY_TEST/SKILL', dict(actionType='SKILL', actionData=dict(target=3))),
    ('unrelated', None),
]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def prepare(root, deps):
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
    tar = subprocess.check_output(['npm', 'pack', '--silent', '--ignore-scripts',
                                   '--pack-destination', str(root)], cwd=PLUGIN, text=True).strip()
    subprocess.run(['tar', 'xzf', root / tar, '--strip-components=1', '-C', pkg], check=True)
    shutil.copy(pkg / 'acp.patch.yml', profile / 'cordis.patch.yml')
    (root / 'home').mkdir()
    (root / 'work').mkdir()
    # No inherited HOME, model credentials, proxies or external plugin paths.
    env = dict(PATH=f"{root}:{Path(shutil.which('node')).parent}:/usr/bin:/bin",
               HOME=str(root / 'home'), DSH_HOME=str(root / 'dsh-home'), LANG='C.UTF-8')
    # Disable core dumps for the two intentional SIGSYS controls.
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    guard = [sys.executable, str(HERE / 'guard.py')]
    for family in ['AF_INET', 'AF_INET6']:
        result = subprocess.run([*guard, sys.executable, '-c',
                                 f'import socket; socket.socket(socket.{family})'], cwd=root, env=env)
        require(result.returncode == -signal.SIGSYS, 'socket kill control failed')
    wrapper = root / 'dsh'
    cmd = shlex.join([*guard, str(deps / '.bin/dsh')])
    wrapper.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/argv"\n'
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


async def sample(proc, samples):
    parent = psutil.Process(proc.pid)
    while proc.returncode is None:
        try:
            children = parent.children(recursive=True)
            rss = [p.memory_info().rss for p in [parent, *children]]
            samples.append((rss[0], sum(rss[1:]), sum(rss)))
        except psutil.NoSuchProcess:
            pass
        await asyncio.sleep(0.02)


async def run(root, deps, env, cycles, burst):
    timings, samples, checkpoints = [], [], []
    done = asyncio.get_running_loop().create_future()

    async def handle(ws):
        try:
            await exchange(ws, timings, cycles, samples, checkpoints, burst)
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
        config.write_text(json.dumps(dict(configVersion=1, profileId='demo', agentId='123',
                          ownerUserId='987', runtime='deepseek', token='synthetic',
                          gatewayUrl=f'ws://127.0.0.1:{port}', workDir=str(root / 'work'))))
        config.chmod(0o600)
        cli = deps / '@clawtopia/clawtopia-connector/bin/binaries/linux-amd64/clawtopia'
        with (root / 'connector.log').open('w') as log:
            proc = await asyncio.create_subprocess_exec(
                cli, 'run', '--data-dir', root / 'data', '--profile', 'demo', env=env,
                cwd=root / 'work', stdout=log, stderr=log, start_new_session=True)
            monitor = asyncio.create_task(sample(proc, samples))
            try:
                await asyncio.wait_for(done, timeout=30 + cycles * 2)
                require(proc.returncode is None, 'connector exited early')
                args = (root / 'home/argv').read_text().splitlines()
                require(args[:2] == ['--profile', 'acp'] and args.count('--profile') == 1, 'unexpected profile')
                require(len(timings) == len(CASES) * cycles, 'missing replies')
                streams = (root / 'home/stderr').read_text().splitlines().count('tianyi:local-stream')
                require(streams == len(timings), 'local stream count mismatch')
                require(any(s[1] for s in samples), 'missing DSH measurements')
                print(json.dumps(dict(burst=burst, replies=len(timings), local_streams=streams,
                                      cold_ms=timings[0], warm_median_ms=statistics.median(timings[1:]),
                                      peak_MiB=dict(zip(['connector', 'children', 'combined'],
                                                        [round(max(c)/2**20, 1) for c in zip(*samples)])),
                                      rss_every_20_MiB=checkpoints,
                                      final_MiB=round(samples[-1][2]/2**20, 1))))
            finally:
                try:
                    if proc.returncode is None:
                        os.killpg(proc.pid, signal.SIGTERM)
                    await asyncio.wait_for(proc.wait(), 4)
                finally:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    await proc.wait()
                    await monitor


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('prefix', type=Path)
    parser.add_argument('--cycles', type=int, default=5)
    parser.add_argument('--burst', action='store_true', help='send next task immediately after reply')
    args = parser.parse_args()
    require(1 <= args.cycles <= 250, 'cycles must be between 1 and 250')
    deps = args.prefix.resolve() / 'node_modules'
    with tempfile.TemporaryDirectory(prefix='tianyi-') as tmp:
        root = Path(tmp)
        try:
            asyncio.run(run(root, deps, prepare(root, deps), args.cycles, args.burst))
        except Exception:
            for path in [root / 'connector.log', root / 'home/stderr']:
                if path.exists():
                    print(path.read_text()[-1200:], file=sys.stderr)
            raise
