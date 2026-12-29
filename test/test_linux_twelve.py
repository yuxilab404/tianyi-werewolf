"""合成权重只放在临时目录，用真实适配器和两种裁判验证 Linux 探针的选板与账本核验。"""
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/linux'))
from probe import GameProbe, ProbeError, model_environment, parse_args, semantic_summary, write_wrapper


# 全零模型只用于核对启动、版本及通道，词表和字段来自公开契约。
FIXTURES = """
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimRoles, targets } from './core/speech-fields.mjs';
import { pairFeatures } from './core/pair-weight.mjs';
import { tableFixture } from './test/table-fixtures.mjs';
const env = {};
function save(key, model) {
  const file = join(process.env.HOME, key + '.json');
  const bytes = JSON.stringify(model);
  writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
  env['TIANYI_' + key + '_FILE'] = file;
  env['TIANYI_' + key + '_SHA256'] = createHash('sha256').update(bytes).digest('hex');
}
const zeros = n => Buffer.alloc(n * 4).toString('base64');
for (const boardSize of [8, 12]) {
  save(boardSize === 8 ? 'EIGHT_TABLE' : 'TWELVE_TABLE', tableFixture(boardSize));
  const fields = [...claimRoles(boardSize), ...targets];
  save(boardSize === 8 ? 'SEMANTIC' : 'TWELVE_CNN', {
    format: boardSize === 8 ? 'seat-cnn-v1' : 'seat-cnn-v2', boardSize, fields,
    dim: 8, alphabet: ['守'], threshold: fields.map(k => k === 'VILLAGER' ? 0 : null),
    embedding: zeros(40), layers: [{ dilation: 1, kernel: zeros(192), bias: zeros(8) }],
    head: zeros(8 * fields.length), bias: zeros(fields.length),
  });
}
const fields = [...claimRoles(12), ...targets, 'weak_vote'];
const layer = { word: zeros(256 * 40), left: zeros(256 * 16), right: zeros(256 * 16),
  hidden: zeros(256 * 64), bias: zeros(256) };
save('TWELVE_SEQUENCE', {
  format: 'seat-bilstm-v2', boardSize: 12, fields, threshold: fields.map(k => k === 'trust' ? .5 : null),
  tokens: ['<me>', '<seat>'], bigrams: [['<me>', '<seat>']], tokenWeights: zeros(160), pairWeights: zeros(48),
  forward: layer, backward: layer, projection: zeros(96 * 128), projectionBias: zeros(96),
  head: zeros(fields.length * 96), headBias: zeros(fields.length),
});
save('PAIR', { version: 'pair-logit-v2', board: { players: 8, wolves: 2, villagers: 3 }, semantic: true,
  semanticVersion: 'seat-cnn-v1:' + env.TIANYI_SEMANTIC_SHA256,
  coefficients: Object.fromEntries(pairFeatures.map(k => [k, 0])) });
console.log(JSON.stringify(env));
"""

# 只有八人第三版组合，十二人须换席号借用它。
BORROWED = """
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimRoles, targets } from './core/speech-fields.mjs';
const zeros = n => Buffer.alloc(n * 4).toString('base64');
const fields = [...claimRoles(8), ...targets, 'weak_vote'];
const layer = { word: zeros(256 * 40), left: zeros(256 * 16), right: zeros(256 * 16),
  hidden: zeros(256 * 64), bias: zeros(256) };
const leaf = () => [.5, 0, 0, [0], [[-1, 2, 0, 0]]];
const bytes = JSON.stringify({ format: 'seat-ensemble-v3', boardSize: 8,
  sequence: { format: 'seat-bilstm-v1', boardSize: 8, fields, threshold: fields.map(k => k === 'suspect' ? .5 : null),
    tokens: ['<me>', '<seat>'], bigrams: [['<me>', '<seat>']], tokenWeights: zeros(160), pairWeights: zeros(48),
    forward: layer, backward: layer, projection: zeros(96 * 128), projectionBias: zeros(96),
    head: zeros(fields.length * 96), headBias: zeros(fields.length) },
  relations: [1, 8, [[1], [1], Array.from({ length: 5 }, leaf)], [[1], [1], [leaf()]]],
  limits: { sequenceVote: .99, relationVote: .8, relationReport: .8 } });
const file = join(process.env.HOME, 'BORROWED.json');
writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ TIANYI_SEMANTIC_FILE: file,
  TIANYI_SEMANTIC_SHA256: createHash('sha256').update(bytes).digest('hex') }));
"""

MATCH = """
import { join } from 'node:path';
import { loadPlayer } from './adapters/dsh/local-model.mjs';
import { playTask } from './adapters/dsh/player.mjs';
import { table } from './evaluation/table.mjs';
import { twelveTable } from './evaluation/twelve-table.mjs';
const player = loadPlayer(process.env);
const accepted = [];
for (const match of [table({ role: 'VILLAGER' }), twelveTable()]) {
  const directory = join(process.env.HOME, 'state-' + accepted.length);
  let step = match.next();
  while (!step.done) {
    step = match.next(playTask({ player, directory, agentId: '90001', sessionId: 'probe', text: step.value.prompt }));
  }
  accepted.push(step.value.summary.accepted);
}
console.log(JSON.stringify(accepted));
"""


class SemanticProbe(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.env = dict(PATH=str(Path(shutil.which('node')).parent), HOME=str(self.root))
        if os.name == 'nt':
            self.env['SystemRoot'] = os.environ['SystemRoot']

    def node(self, source, models=None):
        return subprocess.run(['node', '--input-type=module', '-'], cwd=ROOT, env=self.env | (models or {}),
                              input=source, capture_output=True, encoding='utf-8', timeout=45)

    def select(self, config, *flags):
        with patch.dict(os.environ, config, clear=True):
            return model_environment(parse_args(['.', '--game', *flags]))

    def matches(self, models):
        run = self.node(MATCH, models)
        self.assertEqual(run.returncode, 0, run.stderr)
        (self.root / 'stderr').touch()
        games = []
        for i, count in enumerate(json.loads(run.stdout)):
            probe = GameProbe(twelve=bool(i))
            probe.accepted = count
            env = dict(self.env, TIANYI_STATE_DIR=str(self.root / f'state-{i}'), **models)
            games.append((probe, env))
        return games

    def test_coordination_is_explicit_and_only_pinned_at_twelve_seats(self):
        config = {'TIANYI_TWELVE_COORDINATION': 'shared-v1'}
        self.assertEqual(self.select(config, '--twelve'), {})
        self.assertEqual(self.select({}, '--twelve', '--coordinate'), config)
        with self.assertRaises(SystemExit), patch('sys.stderr', io.StringIO()):
            self.select(config, '--coordinate')
        for probe, env in self.matches(config):
            result = semantic_summary(probe, env)
            self.assertEqual(result.get('coordination'), 'shared-v1' if probe.twelve else None)
            if probe.twelve:
                with self.assertRaisesRegex(Exception, 'coordination version mismatch'):
                    semantic_summary(probe, {k: v for k, v in env.items() if k not in config})

    def test_semantic_scope_requires_explicit_twelve_seat_models(self):
        config = json.loads(self.node(FIXTURES).stdout)
        key = 'TIANYI_TWELVE_SEMANTIC_SCOPE'
        flags = ('--twelve', '--twelve-semantic')
        option = ('--twelve-semantic-scope', 'skills-v1')
        models = self.select(config | {key: 'strike-shot-v1'}, *flags)
        self.assertNotIn(key, models)
        self.assertEqual(self.select(config, *flags, *option), models | {key: 'skills-v1'})
        for missing in models:
            with self.subTest(missing=missing), self.assertRaisesRegex(ProbeError, 'missing local model'):
                self.select(config | {missing: ''}, *flags, *option)
        for invalid in [('--semantic', '--twelve-semantic', *option), ('--twelve', '--twelve-table', *option),
                        (*flags, option[0], ''), (*flags, option[0], 'unknown')]:
            with self.subTest(invalid=invalid), patch('sys.stderr', io.StringIO()), self.assertRaises(SystemExit):
                self.select(config, *invalid)

    def test_skills_model_runs_once_per_guard_night(self):
        self.check_guard_scope('skills-v1', 4)

    def test_strike_shot_model_stays_pinned_but_idle_for_guard(self):
        self.check_guard_scope('strike-shot-v1', 0)

    def check_guard_scope(self, scope, active):
        config = json.loads(self.node(FIXTURES).stdout)
        models = self.select(config, '--semantic', '--pairs', '--twelve', '--twelve-semantic',
                             '--twelve-table', '--twelve-semantic-scope', scope)
        for probe, env in self.matches(models):
            summary = semantic_summary(probe, env)
            self.assertEqual(summary.get('semantic_scope'), scope if probe.twelve else None)
            self.assertEqual(summary['estimates'] > 0, not probe.twelve or bool(active))
            if not probe.twelve:
                self.assertNotIn('semantic_active_turns', summary)
                continue
            self.assertEqual(summary['semantic_active_turns'], active)
            self.assertEqual(summary['table_turns'], 4)
            self.assertTrue(summary['rule_votes'])
            self.check_scope_replay(probe, env)

    def check_scope_replay(self, probe, env):
        rows, first, last = probe.local_snapshot(env)
        records = [json.loads(row[2]) for row in rows]
        turns = [r for r in records if r['type'] == 'turn']
        guard = turns[0]['audit']
        vote = next(r['audit'] for r in turns if r['action']['actionType'].startswith('DAY_VOTE'))

        def reject(error):
            altered = [(row[0], row[1], json.dumps(r)) for row, r in zip(rows, records)]
            with patch.object(probe, 'local_snapshot', return_value=(altered, first, last)):
                with self.assertRaisesRegex(ProbeError, error):
                    semantic_summary(probe, env)

        with patch.dict(records[-1]['versions']):
            del records[-1]['versions']['semanticScope']
            reject('semantic scope mismatch')
        with patch.dict(vote, semanticScope='unknown'):
            reject('semantic activation mismatch')
        with patch.dict(guard, semanticActive=not guard['semanticActive']):
            reject('semantic activation mismatch')
        with patch.dict(vote, semanticVersion=records[0]['versions']['semanticVersion']):
            reject('semantic replay mismatch')
        with patch.dict(vote['evidence'], voteSource='rules'):
            reject('unexpected vote source')
        with patch.dict(vote['evidence'], statements=[{'estimate': {}}]):
            reject('unexpected speech estimates')

    def test_only_requested_files_are_selected(self):
        config = json.loads(self.node(FIXTURES).stdout)
        self.assertEqual(self.select(config), {})
        self.assertEqual(self.select(config, '--twelve'), {})
        eight = self.select(config, '--semantic')
        twelve = self.select(config, '--twelve', '--twelve-semantic')
        eight_table = self.select(config, '--eight-table')
        table = self.select(config, '--twelve', '--twelve-table')
        self.assertEqual(len(eight), 2)
        self.assertEqual(len(twelve), 4)
        self.assertEqual(set(table), {'TIANYI_TWELVE_TABLE_FILE', 'TIANYI_TWELVE_TABLE_SHA256'})
        self.assertEqual(set(eight_table), {'TIANYI_EIGHT_TABLE_FILE', 'TIANYI_EIGHT_TABLE_SHA256'})
        self.assertEqual(self.select(config, '--eight-table', '--twelve-table'), eight_table | table)
        self.assertEqual(self.select(config, '--twelve', '--twelve-semantic', '--twelve-table'), twelve | table)
        self.assertFalse(eight.keys() & twelve.keys())
        flags = ('--twelve', '--twelve-semantic', '--twelve-table', '--eight-table')
        for key in twelve | table | eight_table:
            with self.subTest(key=key), self.assertRaisesRegex(ProbeError, '^missing local model configuration$'):
                self.select({**config, key: ''}, *flags)
            with self.subTest(key=key), self.assertRaisesRegex(ProbeError, '^invalid local model configuration$'):
                self.select({**config, key: 'malformed'}, *flags)
        for flags in [('--twelve-semantic',), ('--twelve-table',), ('--eight-table', '--twelve'),
                      ('--semantic', '--pairs', '--eight-table'), ('--semantic', '--pairs', '--eight-table', '--twelve'),
                      ('--twelve-semantic', '--twelve', '--pairs')]:
            with self.subTest(flags=flags), patch('sys.stderr', io.StringIO()), self.assertRaises(SystemExit):
                self.select(config, *flags)
        for option in ('--eight-table', '--twelve-table'):
            with self.subTest(option=option), patch('sys.stderr', io.StringIO()), self.assertRaises(SystemExit):
                parse_args(['.', option])

    def test_evidence_and_table_select_only_the_active_board(self):
        config = json.loads(self.node(FIXTURES).stdout)
        shared = dict(TIANYI_EVIDENCE_DIR=str(self.root), TIANYI_ONNX_ROOT=str(self.root))
        for board, flags in [('EIGHT', ['--eight-table']), ('TWELVE', ['--twelve', '--twelve-table'])]:
            evidence = {f'TIANYI_{board}_EVIDENCE_FILE': str(self.root / 'manifest.json'),
                        f'TIANYI_{board}_EVIDENCE_SHA256': 'a' * 64}
            selected = self.select(config | shared | evidence, *flags, '--evidence')
            self.assertEqual(selected, shared | evidence | self.select(config, *flags))

    def test_speech_models_keep_the_original_vote_path_by_default(self):
        config = json.loads(self.node(FIXTURES).stdout)
        speech = self.select(config, '--semantic', '--twelve-semantic')
        for probe, env in self.matches(speech):
            summary = semantic_summary(probe, env)
            self.assertGreater(summary['estimates'], 0)
            self.assertNotIn('loaded_table', summary)
            self.assertNotIn('table_turns', summary)

    def test_statement_requires_matching_speech_and_local_runtime(self):
        config = json.loads(self.node(FIXTURES).stdout)
        for flags in [(), ('--semantic', '--pairs'), ('--twelve-semantic',),
                      ('--twelve', '--semantic'), ('--twelve', '--twelve-table')]:
            with self.subTest(flags=flags), self.assertRaises(SystemExit), patch('sys.stderr', io.StringIO()):
                self.select(config, '--statement', *flags)
        for board, flags in [('EIGHT', ['--semantic']), ('TWELVE', ['--twelve', '--twelve-semantic'])]:
            statement = {f'TIANYI_{board}_STATEMENT_FILE': str(self.root / 'statement.json'),
                         f'TIANYI_{board}_STATEMENT_SHA256': 'a' * 64, 'TIANYI_ONNX_ROOT': str(self.root)}
            base = self.select(config, *flags)
            self.assertEqual(self.select(config | statement, *flags), base)
            self.assertEqual(self.select(config | statement, *flags, '--statement'), base | statement)
            for key in statement:
                for value in ('', 'malformed'):
                    with self.subTest(key=key, value=value), self.assertRaises(ProbeError):
                        self.select(config | statement | {key: value}, *flags, '--statement')

    def test_statement_digest_and_activation_are_bound_to_selected_board(self):
        config = json.loads(self.node(FIXTURES).stdout)
        synthetic = self.node("""
import { evidenceFixture, statementFixture } from './test/evidence-fixtures.mjs';
const dir = process.env.HOME;
console.log(JSON.stringify({ ...evidenceFixture(dir, [8, 12]), ...statementFixture(dir, [8, 12]) }));
""")
        self.assertEqual(synthetic.returncode, 0, synthetic.stderr)
        config.update(json.loads(synthetic.stdout))
        eight = self.select(config, '--semantic', '--statement', '--evidence', '--eight-table')
        twelve = self.select(config, '--twelve', '--twelve-semantic', '--statement', '--evidence',
                             '--twelve-table', '--coordinate', '--twelve-semantic-scope', 'skills-v1')
        self.assertEqual(eight.keys() & twelve.keys(), {'TIANYI_EVIDENCE_DIR', 'TIANYI_ONNX_ROOT'})
        for probe, env in self.matches(eight | twelve):
            summary = semantic_summary(probe, env)
            self.assertTrue(summary['loaded_statement'])
            self.assertEqual(summary['statement_active_turns'], 4 if probe.twelve else summary['audited_turns'])
            self.assertEqual(summary['evidence_turns'], summary['table_turns'])
            self.assertGreater(summary['table_turns'], 0)
            key = 'TIANYI_TWELVE_STATEMENT_SHA256' if probe.twelve else 'TIANYI_EIGHT_STATEMENT_SHA256'
            self.assertNotIn(env[key], json.dumps(summary))
            with self.assertRaisesRegex(ProbeError, 'semantic model'):
                semantic_summary(probe, env | {key: '0' * 64})
            with self.assertRaisesRegex(ProbeError, 'semantic model'):
                semantic_summary(probe, {k: v for k, v in env.items() if k != key})

    def test_same_process_pins_each_game_and_rejects_cross_board_hashes(self):
        config = json.loads(self.node(FIXTURES).stdout)
        both = self.select(config, '--semantic', '--pairs', '--twelve-semantic', '--twelve-table')
        for i, (probe, env) in enumerate(self.matches(both)):
            summary = semantic_summary(probe, env)
            self.assertTrue(summary['loaded_eight'] and summary['loaded_twelve'] and summary['loaded_pairs'])
            self.assertEqual(summary['seats'], 12 if i else 8)
            self.assertEqual(summary['pinned_records'], probe.accepted)
            self.assertGreater(summary['estimates'], 0)
            self.assertEqual(summary['rule_votes'], bool(i))
            self.assertTrue(summary['loaded_table'])
            self.assertEqual(summary['table_turns'], 4 if i else 0)
            rows, first, last = probe.local_snapshot(env)
            altered = [list(row) for row in rows]
            for row in altered:
                item = json.loads(row[2])
                if item['type'] == 'turn':
                    evidence = item['audit']['evidence']
                    if i:
                        self.assertEqual(evidence.pop('voteSource'), 'rules')
                    else:
                        evidence['voteSource'] = 'rules'
                    row[2] = json.dumps(item)
                    break
            with patch.object(probe, 'local_snapshot', return_value=(altered, first, last)):
                with self.assertRaisesRegex(ProbeError, '^unexpected vote source$'):
                    semantic_summary(probe, env)
            self.assertEqual('pair_turns' in summary, not i)
            self.assertNotIn(str(self.root), json.dumps(summary))
            for key, value in both.items():
                if not key.endswith('_SHA256'):
                    continue
                self.assertNotIn(value, json.dumps(summary))
                if key.startswith('TIANYI_TWELVE_') == bool(i):
                    with self.assertRaises(ProbeError):
                        semantic_summary(probe, env | {key: '0' * 64})

    def test_twelve_borrows_eight_seat_ensemble(self):
        config = self.select(json.loads(self.node(BORROWED).stdout), '--semantic', '--twelve')
        for probe, env in self.matches(config):
            summary = semantic_summary(probe, env)
            self.assertEqual(summary['seats'], 12 if probe.twelve else 8)
            self.assertFalse(summary['loaded_twelve'])
            self.assertGreater(summary['estimates'], 0)
            with self.assertRaises(ProbeError):
                semantic_summary(probe, env | {'TIANYI_SEMANTIC_SHA256': '0' * 64})

    def test_table_only_checks_every_vote_and_rejects_altered_audits(self):
        config = json.loads(self.node(FIXTURES).stdout)
        tables = self.select(config, '--eight-table', '--twelve-table')
        for probe, env in self.matches(tables):
            with self.subTest(twelve=probe.twelve):
                summary = semantic_summary(probe, env)
                self.assertFalse(summary['loaded_twelve'] or summary['loaded_eight'] or summary['loaded_pairs'])
                self.assertEqual(summary['estimates'], 0)
                self.assertGreater(summary['table_turns'], 0)
                self.check_table_audits(probe, env)

    def check_table_audits(self, probe, env):
        rows, first, last = probe.local_snapshot(env)
        records = [json.loads(row[2]) for row in rows]
        vote = next(r for r in records if r['type'] == 'turn' and 'tableVote' in r['audit'])
        other = next(r for r in records if r['type'] == 'turn' and 'tableVote' not in r['audit'])

        def reject(error):
            altered = [(row[0], row[1], json.dumps(r)) for row, r in zip(rows, records)]
            with patch.object(probe, 'local_snapshot', return_value=(altered, first, last)):
                with self.assertRaisesRegex(ProbeError, error):
                    semantic_summary(probe, env)

        for field, key, error in [
            (records[-1]['versions'], 'tableVersion', 'table version mismatch'),
            (other['audit'], 'tableVersion', 'table replay mismatch'),
            (vote['audit'], 'tableVote', 'missing or inconsistent table vote'),
            (vote['audit']['alternatives'][-1]['consequences'], 'exileChange', 'invalid table exile change'),
        ]:
            with self.subTest(key=key, error=error), patch.dict(field):
                del field[key]
                reject(error)
        with patch.dict(other['audit'], tableVote=vote['audit']['tableVote']):
            reject('unexpected table vote')
        with patch.dict(vote['view'], round=2, pk=True):
            reject('unexpected table vote')
        if not probe.twelve:
            with patch.dict(vote['audit']['tableVote'], sheriffSeat=1):
                reject('missing or inconsistent table vote')
            with patch.dict(vote['view'], role='WOLF'):
                reject('expected eight-seat villager')

    def test_table_models_are_pinned_to_their_own_board(self):
        config = json.loads(self.node(FIXTURES).stdout)
        tables = self.select(config, '--semantic', '--eight-table', '--twelve-table')
        for probe, env in self.matches(tables):
            key = 'TIANYI_TWELVE_TABLE_SHA256' if probe.twelve else 'TIANYI_EIGHT_TABLE_SHA256'
            other = 'TIANYI_EIGHT_TABLE_SHA256' if probe.twelve else 'TIANYI_TWELVE_TABLE_SHA256'
            summary = semantic_summary(probe, env)
            self.assertGreater(summary['table_turns'], 0)
            self.assertEqual(summary['estimates'] > 0, not probe.twelve)
            self.assertFalse(summary['loaded_pairs'])
            self.assertNotIn(env[key], json.dumps(summary))
            with self.assertRaisesRegex(ProbeError, 'table version mismatch'):
                semantic_summary(probe, env | {key: env[other]})
            self.assertEqual(semantic_summary(probe, env | {other: '0' * 64}), summary)

    def test_eight_table_is_isolated_from_twelve_speech(self):
        config = json.loads(self.node(FIXTURES).stdout)
        models = self.select(config, '--eight-table', '--twelve-semantic')
        for probe, env in self.matches(models):
            summary = semantic_summary(probe, env)
            self.assertEqual(summary['table_turns'] > 0, not probe.twelve)
            self.assertEqual(summary['estimates'] > 0, probe.twelve)

    def test_loaders_reject_inactive_model_corruption_at_startup(self):
        config = json.loads(self.node(FIXTURES).stdout)
        models = self.select(config, '--semantic', '--twelve-semantic', '--eight-table', '--twelve-table')
        for key in ('SEMANTIC', 'TWELVE_CNN', 'TWELVE_SEQUENCE', 'EIGHT_TABLE', 'TWELVE_TABLE'):
            result = self.node(MATCH, models | {f'TIANYI_{key}_SHA256': '0' * 64})
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('INVALID_', result.stderr)
            self.assertNotIn(str(self.root), result.stderr)
            self.assertFalse((self.root / 'state-0').exists())

    def test_loaders_reject_mixed_table_files_and_pair_weights(self):
        config = json.loads(self.node(FIXTURES).stdout)
        eight = self.select(config, '--eight-table')
        twelve = self.select(config, '--twelve', '--twelve-table')
        pairs = self.select(config, '--semantic', '--pairs')
        for models, error in [
            (eight | pairs, 'PAIR_CONFIG'),
            ({'TIANYI_EIGHT_TABLE_FILE': eight['TIANYI_EIGHT_TABLE_FILE']}, 'TABLE_CONFIG'),
            ({'TIANYI_EIGHT_TABLE_SHA256': eight['TIANYI_EIGHT_TABLE_SHA256']}, 'TABLE_CONFIG'),
            ({k.replace('EIGHT', 'TWELVE'): v for k, v in eight.items()}, 'INVALID_TABLE_MODEL'),
            ({k.replace('TWELVE', 'EIGHT'): v for k, v in twelve.items()}, 'INVALID_TABLE_MODEL'),
        ]:
            with self.subTest(error=error):
                result = self.node(MATCH, models)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(error, result.stderr)
                self.assertNotIn(str(self.root), result.stderr)
                self.assertFalse((self.root / 'state-0').exists())

        # 文件仍是有效的同板网络，修改参数后必须按原配置摘要拒绝启动。
        path = Path(eight['TIANYI_EIGHT_TABLE_FILE'])
        model = json.loads(path.read_bytes())
        model['temperature'] = 2
        path.write_text(json.dumps(model, separators=(',', ':')))
        result = self.node(MATCH, eight)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('INVALID_TABLE_MODEL', result.stderr)
        self.assertFalse((self.root / 'state-0').exists())

    @unittest.skipUnless(os.name == 'posix', 'Linux shell required')
    def test_private_wrapper_keeps_quoted_paths_out_of_arguments(self):
        wrapper = self.root / 'dsh'
        expected = "a b'$(exit 9)"
        command = [sys.executable, '-c', "import os;assert os.environ['TIANYI_TWELVE_CNN_FILE']==" + repr(expected)]
        write_wrapper(wrapper, command, {'TIANYI_TWELVE_CNN_FILE': expected})
        self.assertEqual(wrapper.stat().st_mode & 0o777, 0o700)
        child = subprocess.run([wrapper, '--profile', 'acp'], env=self.env, capture_output=True)
        self.assertEqual((child.returncode, child.stdout, child.stderr), (0, b'', b''))
        self.assertEqual(next(self.root.glob('argv.*')).read_text().splitlines(), ['--profile', 'acp'])


if __name__ == '__main__':
    unittest.main()
