"""独立安装 onnxruntime-node@1.31.1 后，用合成模型核对原生推理和两板 DSH 回环。"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from test_linux_twelve import ROOT
from probe import require


# 自制 ONNX IR 8、opset 13。两路 int64[1,n]，logit = ReduceMean(Cast(input_ids * attention_mask, FLOAT))。
# 固定这份小图，复测时无需安装 Python onnx，也无需下载模型。
MODEL = base64.b64decode(
    'CAg6uwEKIwoJaW5wdXRfaWRzCg5hdHRlbnRpb25fbWFzaxIBeCIDTXVsChcKAXgSAXkiBENhc3QqCQoCdG8YAaAB'
    'AgoWCgF5EgVsb2dpdCIKUmVkdWNlTWVhbhIJc3ludGhldGljWhwKCWlucHV0X2lkcxIPCg0IBxIJCgIIAQoDEgFu'
    'WiEKDmF0dGVudGlvbl9tYXNrEg8KDQgHEgkKAggBCgMSAW5iFwoFbG9naXQSDgoMCAESCAoCCAEKAggBQgIQDQ==')
VOCAB = '[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n我\n狼\nn\n'.encode()

CHECK = """
import assert from 'node:assert/strict';
import { loadEvidence } from './adapters/dsh/speech-evidence.mjs';
const size = Number(process.argv[2]);
const { scoreSpeeches, evidenceVersion } = loadEvidence(process.env, size);
const key = size === 8 ? 'TIANYI_EIGHT_EVIDENCE_SHA256' : 'TIANYI_TWELVE_EVIDENCE_SHA256';
assert.equal(evidenceVersion, 'seat-evidence-v1:' + process.env[key]);
assert.equal(loadEvidence(process.env, 20 - size), undefined);
// [CLS] 和 [SEP] 分别是 2 和 3。核对同长度不同词、动态长度、重复项及校准。
const scores = scoreSpeeches(['我', '狼', '12 我', '我']);
const expected = [10 / 3, 11 / 3, 17 / 4, 10 / 3];
assert.equal(scores.length, expected.length);
expected.forEach((value, i) => assert.ok(Math.abs(scores[i] - (value / 2 - 2)) < 1e-6));
"""


def save(path, data):
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def fixtures(root, size):
    folder = root / f'synthetic-{size}'
    folder.mkdir()
    files = {name: {'sha256': save(folder / name, data)}
             for name, data in [('vocab.txt', VOCAB), ('model.onnx', MODEL)]}
    manifest = dict(version=folder.name, seats=[size], files=files, maxlen=128,
                    calib=dict(a=.5, b=-2, prior=.5))
    if size == 12:
        manifest['calib']['claims'] = 'twelve-villager-v1'
    path = folder / 'manifest.json'
    board = 'TIANYI_EIGHT' if size == 8 else 'TIANYI_TWELVE'
    source = """
import { tableFixture } from './test/table-fixtures.mjs';
console.log(JSON.stringify(tableFixture(Number(process.argv[2]))));
"""
    table = subprocess.check_output(['node', '--input-type=module', '-', str(size)], input=source.encode(),
                                    cwd=ROOT, env={'PATH': os.environ['PATH'], 'HOME': str(root)}, timeout=30)
    weights = root / f'table-{size}.json'
    return {board + '_EVIDENCE_FILE': str(path), board + '_EVIDENCE_SHA256': save(path, json.dumps(manifest).encode()),
            board + '_TABLE_FILE': str(weights), board + '_TABLE_SHA256': save(weights, table)}


def check(prefix, bundle, prep_wait):
    runtime = Path(os.environ['TIANYI_ONNX_ROOT']).resolve(strict=True)
    require(not (prefix / 'node_modules/onnxruntime-node').exists(), 'runtime must be outside DSH host')
    require(not runtime.is_relative_to(prefix), 'separate runtime directory required')
    with TemporaryDirectory(prefix='synthetic-evidence-') as tmp:
        root = Path(tmp).resolve()
        env = dict(PATH=os.environ['PATH'], HOME=str(root), LANG='C.UTF-8',
                   TIANYI_EVIDENCE_DIR=str(root), TIANYI_ONNX_ROOT=str(runtime))
        for size in (8, 12):
            models = env | fixtures(root, size)
            subprocess.run(['node', '--input-type=module', '-', str(size)], input=CHECK, cwd=ROOT, env=models,
                           encoding='utf-8', check=True, timeout=45)
            cmd = [sys.executable, '-B', 'scripts/linux/probe.py', str(prefix), '--game', '--reconnect',
                   '--prep-wait', str(prep_wait), '--evidence']
            if bundle:
                cmd.extend(['--bundle', str(bundle)])
            cmd.extend(['--twelve', '--twelve-table', '--coordinate'] if size == 12 else ['--eight-table'])
            result = subprocess.run(cmd, cwd=ROOT, env=models, encoding='utf-8', stdout=subprocess.PIPE, timeout=660)
            print(result.stdout, end='', flush=True)
            result.check_returncode()
            report = json.loads(result.stdout)
            info = report['semantic']
            require(report['ok'] and report['timeouts'] == report['unconfirmed'] == 0 and report['replay']['completed'],
                    'incomplete native loopback')
            require(info['seats'] == size and info['loaded_evidence'] and info['pinned_records'] == report['accepted']
                    and info['evidence_turns'] == report['result']['days'], 'expected evidence on every first ballot')
            require(info.get('claim_calibration') == ('twelve-villager-v1' if size == 12 else None)
                    and info.get('coordination') == ('shared-v1' if size == 12 else None), 'wrong board versions')
            require(info['loaded_table'] and info['table_turns'] == info['evidence_turns'] > 0,
                    'expected table vote on every first ballot')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', type=Path)
    parser.add_argument('bundle', type=Path, nargs='?')
    parser.add_argument('--prep-wait', type=int, default=14)
    args = parser.parse_args()
    check(args.prefix.resolve(), args.bundle.resolve() if args.bundle else None, args.prep_wait)
