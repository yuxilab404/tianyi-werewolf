"""仅用临时合成权重，让官方连接器在两种板型上分别加载同一组模型。"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from test_linux_twelve import BORROWED, FIXTURES, ROOT
from probe import require


def play(prefix, bundle, env, flags):
    args = [sys.executable, '-B', 'scripts/linux/probe.py', str(prefix), '--bundle', str(bundle),
            '--game', '--semantic', *flags]
    result = subprocess.run(args, cwd=ROOT, env=env, encoding='utf-8', stdout=subprocess.PIPE, timeout=120)
    print(result.stdout, end='', flush=True)
    result.check_returncode()
    return json.loads(result.stdout)


def check(prefix, bundle, prep_wait, scopes=False):
    with TemporaryDirectory(prefix='synthetic-tianyi-') as tmp:
        base = dict(PATH=os.environ['PATH'], HOME=tmp, LANG='C.UTF-8')

        def load(source):
            models = subprocess.run(['node', '--input-type=module', '-'], input=source, stdout=subprocess.PIPE,
                                    cwd=ROOT, env=base, encoding='utf-8', check=True, timeout=30)
            return base | json.loads(models.stdout)

        env = load(FIXTURES)
        reconnect = ['--twelve', '--reconnect', '--prep-wait', str(prep_wait)]
        games = [(12, 'skills-v1'), (12, 'strike-shot-v1')] if scopes else [(8, None), (12, None)]
        for size, scope in games:
            report = play(prefix, bundle, env, ['--pairs', '--twelve-semantic', '--twelve-table',
                                                *(reconnect if size == 12 else []),
                                                *(['--twelve-semantic-scope', scope] if scope else [])])
            info = report['semantic']
            # 十二人桌只询问守卫，每夜有且仅有一个守护窗口。提刀与开枪不会出现。
            if scope:
                expected = report['result']['days'] if scope == 'skills-v1' else 0
                require(info['semantic_scope'] == scope and info['semantic_active_turns'] == expected,
                        'unexpected number of active speech windows')
            expected_estimates = scope != 'strike-shot-v1'
            require((info['estimates'] > 0) == expected_estimates, 'unexpected speech estimates')
            require(report['ok'] and info['seats'] == size and
                    all(info[k] for k in ('loaded_eight', 'loaded_twelve', 'loaded_pairs', 'loaded_table')),
                    'expected all synthetic models')
            require(bool(info.get('pair_turns')) == (size == 8), 'unexpected pair scope')
            require(info['table_turns'] == (report['result']['days'] if size == 12 else 0), 'unexpected table scope')
        if not scopes:
            # 没有十二人权重时，版本须标明换席号借用，由探针逐条核对。
            report = play(prefix, bundle, load(BORROWED), reconnect)
            info = report['semantic']
            require(report['ok'] and info['seats'] == 12 and info['estimates'] > 0 and not info['loaded_twelve'],
                    'expected borrowed eight-seat model')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('prefix', type=Path)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('--prep-wait', type=int, default=0)
    parser.add_argument('--scopes', action='store_true', help='run both twelve-seat speech scopes on the guard table')
    args = parser.parse_args()
    check(args.prefix.resolve(), args.bundle.resolve(), args.prep_wait, args.scopes)
