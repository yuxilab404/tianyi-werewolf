"""Linux loopback test. No platform account, service installation or real game."""
import argparse
import asyncio
import json
import math
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time

from game import ACTION_TIMEOUT, AGENT_ID, GameProbe, ProbeError, require, stop_process

HERE = Path(__file__).resolve().parent
REPOSITORY = HERE.parents[1]
SEMANTIC_SCOPES = ('skills-v1', 'strike-shot-v1')
CASES = [
    ('TY_TEST/SPEECH', dict(actionType='SPEECH', actionData={}, speech='天弈本地回环测试。')),
    ('TY_TEST/VOTE', dict(actionType='VOTE', actionData=dict(target=2))),
    ('TY_TEST/SKILL', dict(actionType='SKILL', actionData=dict(target=3))),
    ('unrelated', None),
]


def model_environment(args):
    names = []
    if args.semantic:
        names.append('SEMANTIC')
    if args.pairs:
        names.append('PAIR')
    if args.eight_table:
        names.append('EIGHT_TABLE')
    if args.twelve_semantic:
        names.extend(('TWELVE_CNN', 'TWELVE_SEQUENCE'))
    if args.twelve_table:
        names.append('TWELVE_TABLE')
    models = {}
    if args.twelve_semantic_scope:
        models['TIANYI_TWELVE_SEMANTIC_SCOPE'] = args.twelve_semantic_scope
    if args.coordinate:
        models['TIANYI_TWELVE_COORDINATION'] = 'shared-v1'
    if args.evidence:
        names.append('TWELVE_EVIDENCE' if args.twelve else 'EIGHT_EVIDENCE')
        directory = os.environ.get('TIANYI_EVIDENCE_DIR')
        require(directory and Path(directory).is_absolute(), 'missing local evidence directory')
        models['TIANYI_EVIDENCE_DIR'] = directory
    if args.statement:
        names.append('TWELVE_STATEMENT' if args.twelve else 'EIGHT_STATEMENT')
    if args.evidence or args.statement:
        runtime = os.environ.get('TIANYI_ONNX_ROOT')
        require(runtime and Path(runtime).is_absolute(), 'missing local ONNX directory')
        models['TIANYI_ONNX_ROOT'] = runtime
    for name in names:
        file, digest = f'TIANYI_{name}_FILE', f'TIANYI_{name}_SHA256'
        path, sha = os.environ.get(file), os.environ.get(digest)
        require(path and sha, 'missing local model configuration')
        require(Path(path).is_absolute() and re.fullmatch('[0-9a-f]{64}', sha), 'invalid local model configuration')
        models[file], models[digest] = path, sha
    return models


def write_wrapper(wrapper, command, models):
    # 连接器和裁判只拿合成环境。私有路径只在临时目录内交给受断网保护的 DSH。
    with wrapper.open('x', encoding='utf-8', newline='\n') as script:
        wrapper.chmod(0o700)
        script.write('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/argv.$$"\n')
        for key, value in models.items():
            script.write(f'export {key}={shlex.quote(value)}\n')
        script.write(f'exec {shlex.join(command)} "$@" 2>> "$HOME/stderr"\n')


def prepare(root, deps, game, models, bundle=None):
    require((platform.system(), platform.machine()) in {('Linux', 'x86_64'), ('Darwin', 'arm64')},
            'Linux x86_64 or Darwin arm64 required')
    import resource

    build_env = {k: v for k, v in os.environ.items() if not k.startswith('TIANYI_')}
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
        sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPOSITORY, env=build_env, text=True).strip()
        release = root / 'release'
        unpack(read_bundle(bundle.read_bytes(), sha), release)
        shutil.copytree(release / 'plugin', pkg, dirs_exist_ok=True)
        guard_file = release / 'scripts/linux/guard.py'
    else:
        output = subprocess.check_output(['node', 'scripts/pack.mjs', str(root)], cwd=REPOSITORY,
                                         text=True, timeout=60, env=build_env)
        lines = output.strip().splitlines()
        require(lines, 'missing package file name')
        tar = (root / lines[-1]).resolve()
        require(tar.parent == root.resolve() and tar.is_file(), 'package file missing in staging directory')
        subprocess.run(['tar', 'xzf', tar, '--strip-components=1', '-C', pkg], env=build_env, check=True, timeout=60)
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
    # Disable core dumps for the two intentional SIGSYS controls.
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if platform.system() == 'Darwin':
        from darwin_guard import GUARD, verify
        verify()
        guard = GUARD
    else:
        guard = [sys.executable, str(guard_file)]
        for family in ['AF_INET', 'AF_INET6']:
            result = subprocess.run([*guard, sys.executable, '-c',
                                     f'import socket; socket.socket(socket.{family})'], cwd=root, env=env, timeout=10)
            require(result.returncode == -signal.SIGSYS, 'socket kill control failed')
    write_wrapper(root / 'dsh', [*guard, str(deps / '.bin/dsh')], models)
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
    import psutil
    memory = psutil.virtual_memory()
    swap = psutil.swap_memory()
    samples.append((memory.available, swap.used, swap.sin, swap.sout, memory.total, swap.total))


async def sample(proc, samples, system_samples=None):
    import psutil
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


async def run(root, deps, env, cycles, burst, game=None, villager=False):
    from websockets.asyncio.server import serve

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
                # 裁判只检查键是否存在，用以选择八人平民场景。
                table_env = dict(env, TIANYI_TEST_VILLAGER='1') if villager and not game.twelve else env
                await game.exchange(ws, REPOSITORY, table_env, reconnect if game.replay is not None else None)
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
        arch = 'darwin-arm64' if platform.system() == 'Darwin' else 'linux-amd64'
        cli = deps / '@clawtopia/clawtopia-connector/bin/binaries' / arch / 'clawtopia'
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


def table_summary(records, digest, twelve):
    version = 'seat-table-v1:' + digest if digest else None
    require(all(r['versions'].get('tableVersion') == version for r in records), 'table version mismatch')
    turns = 0
    for r in records:
        if r['type'] != 'turn':
            continue
        audit, view = r['audit'], r['view']
        require(audit.get('tableVersion') == version, 'table replay mismatch')
        if version and not twelve:
            require(view['role'] == 'VILLAGER', 'expected eight-seat villager')
        candidates = audit['alternatives']
        # 两张合成桌每天都有完整普通发言。警选、发言、夜间和复投都不能带入整桌预测。
        if not (version and view['round'] == 1 and not view['pk'] and
                r['action']['actionType'] in ('DAY_VOTE', 'DAY_VOTE_ABSTAIN')):
            require('tableVote' not in audit and
                    all('exileChange' not in a.get('consequences', {}) for a in candidates), 'unexpected table vote')
            continue
        turns += 1
        table = audit.get('tableVote')
        alive = view['alive']
        seats = set(map(str, alive))
        sheriff = view['sheriffSeat'] if twelve else None
        require(table and table['alive'] == alive and table['sheriffSeat'] == sheriff and
                table['abstain'] is True and set(table['conditional']) == seats - {str(view['selfSeat'])},
                'missing or inconsistent table vote')
        for row in table['conditional'].values():
            require(set(row) == seats and all(0 <= p <= 1 for p in row.values()) and
                    math.isclose(sum(row.values()), 1, abs_tol=1e-10), 'invalid table distribution')
        require(len(candidates) == len(alive) + 1 and {a['target'] for a in candidates} == {*alive, None},
                'missing table candidate')
        for candidate in candidates:
            change = candidate['consequences'].get('exileChange')
            target = candidate['target']
            require(change and set(change) == seats and all(-1 <= p <= 1 for p in change.values()) and
                    (change[str(target)] > 0 if target is not None else not any(change.values())),
                    'invalid table exile change')
    require(not version or turns, 'table model not used')
    return turns


def evidence_summary(records, digest, claims=None):
    version = 'seat-evidence-v1:' + digest if digest else None
    turns = 0
    for record in records:
        require(record['versions'].get('evidenceVersion') == version, 'evidence version mismatch')
        require(record['versions'].get('claimVersion') == claims, 'claim version mismatch')
        if record['type'] != 'turn':
            continue
        audit, view = record['audit'], record['view']
        require(audit.get('evidenceVersion') == version, 'evidence replay mismatch')
        require(audit.get('claimVersion') == claims, 'claim replay mismatch')
        expected = (version and view['round'] == 1 and not view['pk'] and
                    record['action']['actionType'] in ('DAY_VOTE', 'DAY_VOTE_ABSTAIN'))
        if expected and claims:
            require(audit['calibratedClaims'] == [c['seat'] for c in audit['claimEvidence']
                                                   if c['claimed'] == 'VILLAGER' and c['seat'] != view['selfSeat']],
                    'calibrated claims mismatch')
        else:
            require('calibratedClaims' not in audit, 'unexpected calibrated claims')
        if not expected:
            require('speechEvidence' not in audit, 'unexpected speech evidence')
            continue
        values = audit.get('speechEvidence')
        require(values and str(view['selfSeat']) not in values, 'missing or self evidence')
        for seat, item in values.items():
            require(math.isfinite(item['logRatio']) and item['events'] and
                    all(0 <= i < len(view['events']) and view['events'][i]['type'] == 'speech'
                        and str(view['events'][i]['seat']) == seat for i in item['events']),
                    'invalid speech evidence')
        turns += 1
    require(not version or turns, 'evidence not used')
    return turns


def speech_turns(records, version, scope, rule_votes):
    allowed = {'claim', 'withdraw', 'abstain'}
    # 仅在模型生效时检查少数允许的规则补充。其他窗口全程使用规则。
    if rule_votes:
        allowed.update({'vote', 'pastVote'})
    active_turns = estimates = supplements = 0
    for record in records:
        pinned = record['versions']
        require(pinned.get('semanticScope') == scope if scope else 'semanticScope' not in pinned,
                'semantic scope mismatch')
        if record['type'] != 'turn':
            continue
        audit = record['audit']
        evidence = audit['evidence']
        active = bool(version)
        if scope:
            # 十二人合成桌固定守卫。首夜还没有公开发言，也应按当前菜单选定路径。
            menu = {option['actionType'] for option in record['view']['options']}
            active = scope == 'skills-v1' and bool(menu & {'GUARD_ACT', 'GUARD_PASS'})
            require(audit.get('semanticScope') == scope and audit.get('semanticActive') is active,
                    'semantic activation mismatch')
        else:
            require('semanticScope' not in audit and 'semanticActive' not in audit, 'unexpected semantic scope')
        require(audit.get('semanticVersion') == version if active else 'semanticVersion' not in audit,
                'semantic replay mismatch')
        require(('confirmed' in evidence) == active, 'unexpected speech evidence')
        require(evidence.get('voteSource') == 'rules' if active and rule_votes else 'voteSource' not in evidence,
                'unexpected vote source')
        active_turns += active
        for statement in evidence['statements']:
            if 'estimate' in statement:
                require(active, 'unexpected speech estimates')
                estimates += 1
            else:
                require(not active or statement['kind'] in allowed, 'unexpected statement source')
                supplements += 1
    return active_turns, estimates, supplements


def semantic_summary(game, env):
    rows, _, _ = game.local_snapshot(env)
    records = [json.loads(row[2]) for row in rows]
    coordination = env.get('TIANYI_TWELVE_COORDINATION') if game.twelve else None
    require(all(r['versions'].get('coordinationVersion') == coordination for r in records),
            'coordination version mismatch')
    version = records[0]['versions'].get('semanticVersion') if records else None
    statement = env.get('TIANYI_TWELVE_STATEMENT_SHA256' if game.twelve else 'TIANYI_EIGHT_STATEMENT_SHA256')
    suffix = '+statement-v2:' + statement if statement else ''
    if game.twelve and 'TIANYI_TWELVE_CNN_SHA256' not in env and 'TIANYI_SEMANTIC_SHA256' in env and version is not None:
        # 没有专用权重时，十二人借用八人第三版组合。其他版本不借，仍走规则。
        require(version == 'seat-remap-v1:seat-ensemble-v3:' + env['TIANYI_SEMANTIC_SHA256'] + suffix,
                'unexpected twelve-seat semantic model')
    elif ('TIANYI_TWELVE_CNN_SHA256' if game.twelve else 'TIANYI_SEMANTIC_SHA256') not in env:
        require(statement is None, 'statement model requires speech model')
        require(all('semanticVersion' not in r['versions'] for r in records), 'unexpected speech model')
    elif game.twelve:
        expected = 'twelve-split-v1:' + env['TIANYI_TWELVE_CNN_SHA256'] + ':' + env['TIANYI_TWELVE_SEQUENCE_SHA256']
        require(version == expected + suffix, 'unexpected twelve-seat semantic model')
    else:
        require(version in {f"{kind}:{env['TIANYI_SEMANTIC_SHA256']}" + suffix
                            for kind in ('seat-cnn-v1', 'seat-ensemble-v1', 'seat-ensemble-v2', 'seat-ensemble-v3')},
                'unexpected semantic model')
    require(len(records) == game.accepted and all(
        r['versions'].get('semanticVersion') == version for r in records), 'semantic version mismatch')
    audits = [r['audit'] for r in records if r['type'] == 'turn']
    require(audits, 'missing semantic turns')
    algorithm = records[0]['versions']['algorithmVersion']
    require(all(r['versions']['algorithmVersion'] == algorithm for r in records) and
            all(a['algorithmVersion'] == algorithm for a in audits), 'algorithm version mismatch')
    scope = env.get('TIANYI_TWELVE_SEMANTIC_SCOPE') if game.twelve else None
    require(scope is None or (version and scope in SEMANTIC_SCOPES), 'invalid semantic scope')
    rule_votes = game.twelve and algorithm.endswith('-rule-votes')
    active, estimates, supplements = speech_turns(records, version, scope, rule_votes)
    info = dict(seats=12 if game.twelve else 8, loaded_eight='TIANYI_SEMANTIC_SHA256' in env,
                loaded_twelve='TIANYI_TWELVE_CNN_SHA256' in env, loaded_pairs='TIANYI_PAIR_SHA256' in env,
                pinned_records=len(rows), audited_turns=len(audits), rule_votes=rule_votes,
                estimates=estimates, rule_supplements=supplements)
    if scope:
        info.update(semantic_scope=scope, semantic_active_turns=active)
    if statement:
        # 这里只数选中整段语义的窗口。无可见发言或缓存命中时不会启动子进程。
        info.update(loaded_statement=True, statement_active_turns=active)
    if not game.twelve and 'TIANYI_PAIR_SHA256' in env:
        expected = 'pair-logit-v2:' + env['TIANYI_PAIR_SHA256']
        require(all(r['versions'].get('pairVersion') == expected for r in records), 'pair version mismatch')
        require(all(a['pair']['version'] == expected for a in audits), 'pair replay mismatch')
        applied = [a for a in audits if a['pair']['applied']]
        require(applied and all(a['selected']['actionType'] in ('DAY_VOTE', 'DAY_VOTE_ABSTAIN')
                                and len(a['pair']['logits']) == 28 for a in applied), 'pair weight not used')
        info['pair_turns'] = len(applied)
    else:
        require(all('pairVersion' not in r['versions'] for r in records) and
                all('pair' not in a for a in audits), 'unexpected pair model')
    digest = env.get('TIANYI_TWELVE_TABLE_SHA256' if game.twelve else 'TIANYI_EIGHT_TABLE_SHA256')
    turns = table_summary(records, digest, game.twelve)
    if 'TIANYI_EIGHT_TABLE_SHA256' in env or 'TIANYI_TWELVE_TABLE_SHA256' in env:
        info.update(loaded_table=True, table_turns=turns)
    digest = env.get('TIANYI_TWELVE_EVIDENCE_SHA256' if game.twelve else 'TIANYI_EIGHT_EVIDENCE_SHA256')
    claims = None
    if digest and game.twelve:
        manifest = json.loads(Path(env['TIANYI_TWELVE_EVIDENCE_FILE']).read_bytes())
        claims = manifest['calib'].get('claims')
    turns = evidence_summary(records, digest, claims)
    if digest:
        info.update(loaded_evidence=True, evidence_turns=turns)
    if claims:
        info.update(claim_calibration=claims)
    if coordination:
        require(all(a.get('coordinationVersion') == coordination for a in audits), 'coordination replay mismatch')
        info.update(coordination=coordination)
    return info


def parse_args(argv=None):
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
    parser.add_argument('--semantic', action='store_true', help='load the configured eight-seat speech model')
    parser.add_argument('--twelve-semantic', action='store_true', help='load the twelve-seat CNN and sequence models')
    parser.add_argument('--twelve-semantic-scope', choices=SEMANTIC_SCOPES,
                        help='restrict --twelve-semantic to selected twelve-seat skills')
    parser.add_argument('--eight-table', action='store_true', help='load the eight-seat table vote model')
    parser.add_argument('--twelve-table', action='store_true', help='load the twelve-seat table vote model')
    parser.add_argument('--coordinate', action='store_true', help='enable twelve-seat wolf coordination')
    parser.add_argument('--evidence', action='store_true', help='check the selected board’s speech evidence model')
    parser.add_argument('--statement', action='store_true', help='check the selected board’s statement model')
    parser.add_argument('--pairs', action='store_true', help='load eight-seat pair weights and check eight-seat votes')
    args = parser.parse_args(argv)
    if args.twelve and not args.game:
        parser.error('--twelve requires --game')
    if args.twelve_semantic_scope and not (args.twelve and args.twelve_semantic):
        parser.error('--twelve-semantic-scope requires --twelve and --twelve-semantic')
    if args.coordinate and not args.twelve:
        parser.error('--coordinate requires --twelve')
    if args.pairs and not args.semantic:
        parser.error('--pairs requires --semantic')
    if args.pairs and args.eight_table:
        parser.error('--pairs and --eight-table are mutually exclusive')
    if args.evidence and args.pairs and not args.twelve:
        parser.error('eight-seat evidence and pair weights are mutually exclusive')
    if args.statement and not (args.twelve_semantic if args.twelve else args.semantic):
        parser.error('--statement requires the selected board’s speech model')
    if args.statement and args.pairs and not args.twelve:
        parser.error('eight-seat statement and pair weights are mutually exclusive')
    if args.semantic or args.twelve_semantic or args.eight_table or args.twelve_table or args.evidence:
        if not args.game:
            parser.error('local models require --game')
        if args.twelve and not (args.semantic or args.twelve_semantic or args.twelve_table or args.evidence):
            parser.error('twelve-seat model check requires --semantic, --twelve-semantic, --twelve-table or --evidence')
        if not args.twelve and not (args.semantic or args.eight_table or args.evidence):
            parser.error('eight-seat model check requires --semantic, --eight-table or --evidence')
    if args.reconnect and not args.game:
        parser.error('--reconnect requires --game')
    if not 0 <= args.prep_wait <= 60 or (args.prep_wait and not args.reconnect):
        parser.error('--prep-wait requires --reconnect and 0..60 seconds')
    require(1 <= args.cycles <= 250, 'cycles must be between 1 and 250')
    return args


if __name__ == '__main__':
    args = parse_args()
    deps = args.prefix.resolve() / 'node_modules'
    with tempfile.TemporaryDirectory(prefix='tianyi-') as tmp:
        root = Path(tmp)
        game = GameProbe(reconnect=args.reconnect, prep_wait=args.prep_wait, twelve=args.twelve) if args.game else None
        try:
            models = model_environment(args)
            env = prepare(root, deps, args.game, models, args.bundle)
            villager = args.pairs or args.eight_table or args.evidence
            asyncio.run(run(root, deps, env, args.cycles, args.burst, game, villager))
            if models:
                semantic = semantic_summary(game, env | models)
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
            if models:
                report['semantic'] = semantic
            print(json.dumps(report))
