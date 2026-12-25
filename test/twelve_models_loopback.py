"""仅用临时合成权重，让官方连接器在两种板型上加载同一组模型，再核对十二人借用八人权重。"""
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
    report = json.loads(result.stdout)
    require(report['ok'] and report['semantic']['estimates'] > 0, 'expected speech estimates')
    return report['semantic']


def check(prefix, bundle, prep_wait):
    with TemporaryDirectory(prefix='synthetic-tianyi-') as tmp:
        base = dict(PATH=os.environ['PATH'], HOME=tmp, LANG='C.UTF-8')

        def load(source):
            models = subprocess.run(['node', '--input-type=module', '-'], input=source, stdout=subprocess.PIPE,
                                    cwd=ROOT, env=base, encoding='utf-8', check=True, timeout=30)
            return base | json.loads(models.stdout)

        reconnect = ['--twelve', '--reconnect', '--prep-wait', str(prep_wait)]
        env = load(FIXTURES)
        for size in (8, 12):
            info = play(prefix, bundle, env, ['--pairs', '--twelve-semantic', *(reconnect if size == 12 else [])])
            require(info['seats'] == size and all(info[k] for k in ('loaded_eight', 'loaded_twelve', 'loaded_pairs')),
                    'expected both synthetic models')
            require(bool(info.get('pair_turns')) == (size == 8), 'unexpected pair scope')
        # 没有十二人权重时，版本须标明换席号借用，由探针逐条核对。
        info = play(prefix, bundle, load(BORROWED), reconnect)
        require(info['seats'] == 12 and not info['loaded_twelve'], 'expected borrowed eight-seat model')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('prefix', type=Path)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('--prep-wait', type=int, default=0)
    args = parser.parse_args()
    check(args.prefix.resolve(), args.bundle.resolve(), args.prep_wait)
