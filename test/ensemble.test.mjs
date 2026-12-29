import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createSequence } from '../core/sequence.mjs';
import { createRelations, relationFeatures } from '../core/relations.mjs';
import { createEnsemble, combine } from '../core/ensemble.mjs';
import { interpretEstimates } from '../core/understanding.mjs';
import { pairFeatures } from '../core/pair-weight.mjs';
import { loadClassifier, loadPlayer, remember } from '../adapters/dsh/local-model.mjs';
import { scoreSpeech } from '../evaluation/speech.mjs';
import { readTable } from '../core/evidence.mjs';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { twelveStrategyVersion } from '../core/candidates.mjs';
import { createClassifier } from '../core/cnn.mjs';
import { splitClaims } from '../core/split-claims.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { playTask, playTaskAsync } from '../adapters/dsh/player.mjs';
import { table } from '../evaluation/table.mjs';
import { twelveTable } from '../evaluation/twelve-table.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';
import { evidenceFixture, statementFixture } from './evidence-fixtures.mjs';
import { tableFixture } from './table-fixtures.mjs';

const fields = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF', 'good', 'wolf',
  'save', 'poison', 'suspect', 'trust', 'vote', 'lean', 'conditional', 'reported',
  'denied', 'withdraw', 'weak_vote'];

// 全零小词表用于验证模型形状、筛选和定位，不依赖外部权重。
function zeros(n) {
  return Buffer.alloc(4 * n).toString('base64');
}

function fixture(boardSize = 8) {
  const layer = {
    word: zeros(256 * 40), left: zeros(256 * 16), right: zeros(256 * 16),
    hidden: zeros(256 * 64), bias: zeros(256),
  };
  return {
    format: 'seat-bilstm-v1', boardSize, fields,
    threshold: fields.map(k => ['vote', 'lean', 'reported', 'suspect'].includes(k) ? 0.5 : null),
    tokens: ['<me>', '<seat>'], bigrams: [['<me>', '<seat>']],
    tokenWeights: zeros(4 * 40), pairWeights: zeros(3 * 16),
    forward: layer, backward: layer, projection: zeros(96 * 128),
    projectionBias: zeros(96), head: zeros(fields.length * 96), headBias: zeros(fields.length),
  };
}

// 双层小网络，尺寸由权重声明。
function layered({ hidden = 4, project = 3, layers = 2 } = {}) {
  const g = 4 * hidden;
  const common = { hidden: zeros(g * hidden), bias: zeros(g) };
  const first = { word: zeros(g * 5), left: zeros(g * 2), right: zeros(g * 2), ...common };
  const next = { input: zeros(g * 2 * hidden), ...common };
  return { ...fixture(), format: 'seat-bilstm-v3', sizes: { token: 5, pair: 2, hidden, project, layers },
    tokenWeights: zeros(4 * 5), pairWeights: zeros(3 * 2), forward: first, backward: first,
    upper: [{ forward: next, backward: next }], projection: zeros(project * 2 * hidden),
    projectionBias: zeros(project), head: zeros(fields.length * project) };
}

function relationFixture(size) {
  const leaf = () => [.5, 0, 0, [0], [[-1, 2, 0, 0]]];
  return [1, size, [[1], [1], Array.from({ length: 5 }, leaf)], [[1], [1], [leaf()]]];
}
const limits = { sequenceVote: .99, relationVote: .8, relationReport: .8 };
const ensemble = boardSize => ({ format: 'seat-ensemble-v1', boardSize,
  sequence: fixture(boardSize), relations: relationFixture(boardSize), limits: { ...limits } });
const speech = { type: 'speech', day: 1, round: 1, seat: 1, text: '2号和3号都说要投4号。' };

test('两路独立命中合并为一条转述，多位来源保持并列，不能当成说话人承诺', () => {
  const classify = createEnsemble(ensemble(8));
  const parsed = interpretEstimates([speech], classify, 8);
  const reports = parsed.statements.filter(m => m.mode === 'reported' && m.target === 4);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].actor, null);
  assert.deepEqual(reports[0].estimate.owners, [2, 3]);
  assert.equal(reports[0].estimate.source, 'sequence');
  assert(reports[0].estimate.relationScore > .8);
  const table = readTable({ events: [speech], day: 1, round: 1, selfSeat: 6, counts: standardEight }, classify);
  assert.deepEqual(table.announced, {});
  assert.deepEqual(table.tentative, {});
  assert(table.statements.filter(s => s.kind === 'vote' && s.mode === 'uncertain').every(s => s.estimate.conflict));
  const one = createRelations(relationFixture(8), 8);
  assert.deepEqual(one({ ...speech, lastWord: true }), []);
  assert.deepEqual(one(speech), one(speech));
});

test('同一定位规则识别十至十二号、空格和兼容字符，训练与运行按完整席位建立关系', () => {
  const row = { seat: 10, text: '🐾十一号想投１ ２号，10号反对，13号忽略。' };
  const features = relationFeatures(row, 12);
  assert.deepEqual(features.filter(f => f[1] === 0).map(f => f[0]), [11, 12, 10]);
  assert(features.every(([t, s, vector]) => s !== 10 && t !== 1 && vector.every(Number.isFinite)));
  assert.deepEqual(relationFeatures(row, 8), []);
  const infer = createEnsemble(ensemble(12));
  const hits = infer(row);
  const checks = hits.filter(m => m.kind === 'reported');
  assert.deepEqual(checks.map(m => row.text.slice(...m.anchor)), ['10', '十一', '１ ２']);
  assert.deepEqual(checks.find(m => m.target === 12).owners, [[11, 12]]);
  assert.deepEqual(infer({ ...row, lastWord: true }).map(m => m.kind), ['suspect', 'suspect']);
  assert.throws(() => createSequence(fixture())(row), /INVALID_SPEECH/);
});

test('引文只记审计，支持不足的定票降为倾向，关系模型不能单独替本人表态', () => {
  const vote = { kind: 'vote', target: 4, anchor: [2, 3], score: .95 };
  const run = (text, other = []) => {
    const row = { seat: 1, text };
    const classifier = input => combine([vote], other, input, limits);
    const detail = interpretEstimates([{ ...row, type: 'speech', day: 1 }], classifier, 8);
    const stats = scoreSpeech([{ ...row, annotated: ['vote'], labels: { vote: [4] } }], 8, classifier);
    return [detail.statements[0].estimate.withheld, stats.metrics.vote.tp];
  };
  assert.deepEqual(run('“投4号”', [vote]), ['quotation', 0]);
  assert.deepEqual(run('我投4号。'), [undefined, 0]);
  assert.deepEqual(combine([vote], [], { seat: 1, text: '我投4号。' }, limits).map(m => [m.kind, m.demoted]), [['lean', true]]);
  assert.deepEqual(run('我投4号。', [vote]), [undefined, 1]);
  assert.deepEqual(combine([], [vote], speech, limits), []);
  assert.equal(combine([], [{ ...vote, kind: 'reported' }], speech, limits)[0].source, 'relations');
});

test('每一组权重、来源树、阈值与适用人数都在读取阶段校验', () => {
  for (const patch of [
    m => m.boardSize = 12, m => m.relations[1] = 12, m => m.sequence.boardSize = 12,
    m => m.sequence.threshold[17] = .3, m => m.limits.relationReport = -1,
    m => m.sequence.headBias = zeros(20), m => m.sequence.forward = null,
    m => m.sequence.fields = fields.toReversed(), m => m.sequence.bigrams = [['?', '<me>']],
    m => m.relations[3][1][0] = Infinity, m => m.relations[2][2][0][3].push(1),
    m => m.relations[3][2][0][4][0] = [0, 1, 0, 0], m => m.format = 'invalid',
  ]) {
    const data = ensemble(8);
    patch(data);
    assert.throws(() => createEnsemble(data));
  }
});

test('组合权重作为整体校验，摘要和两种板型不混用', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ensemble-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'mock.json');
  const data = ensemble(12);
  const body = JSON.stringify(data);
  writeFileSync(file, body);
  const digest = createHash('sha256').update(body).digest('hex');
  const env = { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: digest };
  const c = loadClassifier(env, 12);
  assert.equal(c.semanticVersion, 'seat-ensemble-v1:' + digest);
  assert.equal(c.classify.boardSize, 12);
  assert.throws(() => loadClassifier(env, 8), /INVALID_SEMANTIC_MODEL/);
  data.limits.relationReport = .6;
  writeFileSync(file, JSON.stringify(data));
  assert.throws(() => loadClassifier(env, 12), /INVALID_SEMANTIC_MODEL/);
});

test('已排除的引文和弱候选不否决随后本人明确的另一票', () => {
  for (const [text, score] of [['“投4”。我投5', .999], ['或投4。我投5', .91]]) {
    const row = { ...speech, text };
    const classify = input => combine([4, 5].map(target => {
      const start = text.indexOf(String(target));
      return { kind: 'vote', target, anchor: [start, start + 1], score: target === 4 ? score : .995 };
    }), [], input, limits);
    const table = readTable({ events: [row], day: 1, round: 1, selfSeat: 6, counts: standardEight }, classify);
    assert.deepEqual(table.tentative, { 1: 5 });
    assert(table.statements[0].estimate.withheld);
    assert.equal(scoreSpeech([{ ...row, annotated: ['vote'], labels: { vote: [5] } }], 8, classify).metrics.vote.tp, 1);
  }
});

test('关系模型的否认阻止采纳，条件只留作倾向，都不能撤销之前的倾向', () => {
  const row = { ...speech, text: '我不投4号。' };
  for (const [index, kind] of [[4, 'denied'], [3, 'conditional']]) {
    const data = ensemble(8);
    data.sequence.threshold = fields.map(f => f === 'vote' ? .5 : null);
    data.relations[2][2].forEach((head, i) => { head[4][0][1] = i === index ? 6 : i === 1 ? 2 : -2; });
    const classifier = createEnsemble(data);
    const read = events => readTable({ events, day: 1, round: 1, selfSeat: 6, counts: standardEight },
      e => e.text === row.text ? classifier(e) : [{ kind: 'vote', target: 4, score: .99, anchor: [2, 3] }]);
    const table = read([row]);
    assert.deepEqual(table.announced, {});
    assert.deepEqual(table.tentative, kind === 'denied' ? {} : { 1: 4 });
    const { label, withheld, conditional } = table.statements[0].estimate;
    assert.deepEqual([label, withheld, conditional], kind === 'denied' ? ['vote', 'denied', undefined] : ['lean', undefined, true]);
    assert.deepEqual(read([{ ...row, text: '我投4号。' }, row]).tentative, { 1: 4 });
  }
});

test('关系模型拒绝单精度不可表示的特征参数', () => {
  for (const x of [1e40, 1e-80]) {
    const data = relationFixture(8);
    data[2][1][0] = x;
    assert.throws(() => createRelations(data, 8));
  }
});

test('转述来源和转述目标各自用本类阈值，来源不被目标阈值再次筛掉', () => {
  const data = relationFixture(8);
  data[2][2][0][0] = .81;
  data[2][2][0][4][0][1] = -1.4;
  data[3][2][0][0] = .63;
  data[3][2][0][4][0][1] = .57;
  const input = { seat: 1, text: '2号说投4号' };
  const hits = createRelations(data, 8)(input);
  const item = hits.find(m => m.kind === 'reported' && m.target === 4);
  assert.deepEqual(item?.owners, [[2, 4]]);
  assert(item.score >= .63 && item.score < .81);
  const mentions = combine([{ kind: 'reported', target: 4, anchor: [4, 5], score: .9 }], hits, input, limits);
  assert.deepEqual(mentions[0].owners, [[2, 4]]);
});

test('离线打包器和运行端使用同一校验与摘要，禁止覆盖和跨板拼装', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-ensemble-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seq = join(dir, 'sequence.json'), rel = join(dir, 'relations.json'), out = join(dir, 'model.json');
  const packer = fileURLToPath(new URL('../training/pack-ensemble.mjs', import.meta.url));
  const pack = (...args) => JSON.parse(execFileSync(process.execPath, [packer, seq, rel, out, ...args],
    { encoding: 'utf8', stdio: 'pipe' }));
  const args = ['.95', '.8', '.6'];
  writeFileSync(seq, JSON.stringify(fixture(12)));
  writeFileSync(rel, JSON.stringify(relationFixture(8)));
  assert.throws(() => pack(...args), /INVALID_ENSEMBLE_PACKAGE/);
  writeFileSync(rel, JSON.stringify(relationFixture(12)));
  assert.throws(() => pack('.95', 'NaN', '.6'), /INVALID_ENSEMBLE_PACKAGE/);
  const info = pack(...args);
  assert.equal(info.boardSize, 12);
  assert.equal(info.bytes, readFileSync(out).length);
  assert.throws(() => pack('.99', '.9', '.7'), /INVALID_ENSEMBLE_PACKAGE/);
  const loaded = loadClassifier({ TIANYI_SEMANTIC_FILE: out, TIANYI_SEMANTIC_SHA256: info.sha256 }, 12);
  assert.equal(loaded.classify.boardSize, 12);
  assert.equal(loaded.semanticVersion, 'seat-ensemble-v1:' + info.sha256);
  const scoped = join(dir, 'scoped.json');
  const result = JSON.parse(execFileSync(process.execPath, [packer, seq, rel, scoped, ...args, '--separate-reports'],
    { encoding: 'utf8', stdio: 'pipe' }));
  assert.notEqual(result.sha256, info.sha256);
  const env = { TIANYI_SEMANTIC_FILE: scoped, TIANYI_SEMANTIC_SHA256: result.sha256 };
  assert.equal(loadClassifier(env, 12).semanticVersion, 'seat-ensemble-v2:' + result.sha256);
  assert.throws(() => loadClassifier({ ...env, TIANYI_SEMANTIC_SHA256: info.sha256 }, 12), /INVALID_SEMANTIC_MODEL/);
  const apart = join(dir, 'apart.json');
  const third = JSON.parse(execFileSync(process.execPath, [packer, seq, rel, apart, ...args, '--separate-mentions'],
    { encoding: 'utf8', stdio: 'pipe' }));
  assert.equal(loadClassifier({ TIANYI_SEMANTIC_FILE: apart, TIANYI_SEMANTIC_SHA256: third.sha256 }, 12).semanticVersion,
    'seat-ensemble-v3:' + third.sha256);
  assert.throws(() => loadPlayer(env), /INVALID_SEMANTIC_MODEL/);
});

test('归属规则和双狼权重按摘要绑定，旧配置仍可原样加载', t => {
  const root = mkdtempSync(join(tmpdir(), 'attribution-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function save(name, data, pair = false) {
    const file = join(root, name + '.json');
    const bytes = Buffer.from(JSON.stringify(data));
    writeFileSync(file, bytes, { flag: 'wx' });
    const sha = createHash('sha256').update(bytes).digest('hex');
    return pair ? { TIANYI_PAIR_FILE: file, TIANYI_PAIR_SHA256: sha } :
      { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha };
  }
  const fixture = ensemble(8);
  fixture.limits.sequenceVote = .5;
  fixture.sequence.threshold = fields.map(k => k === 'vote' ? .5 : null);
  for (const head of fixture.relations[2][2]) head[0] = 1;
  const configs = [1, 2].map(v => {
    const semantic = save('m' + v, { ...fixture, format: 'seat-ensemble-v' + v });
    const { classify, semanticVersion } = loadClassifier(semantic, 8);
    const vote = classify({ seat: 1, text: '我投5号。' }).find(m => m.kind === 'vote');
    assert.equal(vote.checkSpeaker, v === 2 ? true : undefined);
    const pair = save('p' + v, { version: 'pair-logit-v2', board: { players: 8, wolves: 2, villagers: 3 },
      semantic: true, semanticVersion, coefficients: Object.fromEntries(pairFeatures.map(k => [k, 0])) }, true);
    assert.equal(loadPlayer({ ...semantic, ...pair }).versions.semanticVersion, semanticVersion);
    for (const key of ['TIANYI_EIGHT_STATEMENT_FILE', 'TIANYI_EIGHT_STATEMENT_SHA256']) {
      assert.throws(() => loadPlayer({ ...semantic, ...pair, [key]: '' }), /PAIR_CONFIG/);
    }
    return { semantic, pair };
  });
  for (const [i, j] of [[0, 1], [1, 0]]) {
    assert.throws(() => loadPlayer({ ...configs[i].semantic, ...configs[j].pair }), /INVALID_PAIR_MODEL/);
  }
});

function twelveSequence(active) {
  const channels = fields.toSpliced(5, 0, 'GUARD');
  return { ...fixture(12), fields: channels, format: 'seat-bilstm-v2',
    threshold: channels.map(k => active.includes(k) ? .5 : null),
    head: zeros(channels.length * 96), headBias: zeros(channels.length) };
}

test('新序列布局按标签过滤遗言，守卫、信任和票意不串位', () => {
  const sequence = fixture(12);
  const extended = twelveSequence(['GUARD', 'trust', 'vote']);
  const classify = createEnsemble({ ...ensemble(12), sequence: extended });
  // 规则读不出这种自称，结果只来自模型通道。
  const speech = { text: '守卫牌在我手里。我相信十二号。', seat: 11, lastWord: true };
  const out = interpretEstimates([{ type: 'speech', day: 1, ...speech }], classify, 12);
  assert.deepEqual(out.claims, { 11: 'GUARD' });
  assert.deepEqual(out.statements.map(s => [s.kind, s.target]), [['claim', null], ['trust', 12]]);
  assert.equal(out.statements[0].mode, 'uncertain');
  assert(createSequence(extended)({ ...speech, lastWord: false }).some(m => m.kind === 'vote' && m.target === 12));
  for (const change of [{ boardSize: 8 }, { fields }, { format: sequence.format }, { head: sequence.head },
    { threshold: extended.threshold.with(-1, .1) }]) {
    assert.throws(() => createSequence({ ...extended, ...change }), /INVALID_SEMANTIC_MODEL/);
  }
});

function twelveModels() {
  const sequence = twelveSequence(['VILLAGER', 'GUARD', 'trust']);
  const labels = sequence.fields.slice(0, -1);
  const cnn = {
    format: 'seat-cnn-v2', boardSize: 12, fields: labels, dim: 8, alphabet: ['守'],
    threshold: labels.map(() => null), embedding: zeros(40),
    layers: [{ dilation: 1, kernel: zeros(192), bias: zeros(8) }],
    head: zeros(8 * labels.length), bias: zeros(labels.length),
  };
  return { cnn, sequence };
}

function modelWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ty-labels-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function save(name, data) {
    const file = join(dir, name);
    const bytes = JSON.stringify(data);
    writeFileSync(file, bytes, { flag: 'wx' });
    return [file, createHash('sha256').update(bytes).digest('hex')];
  }
  const { cnn, sequence } = twelveModels();
  const [file, sha] = save('cnn.json', cnn);
  const [seq, digest] = save('seq.json', sequence);
  const config = { TIANYI_TWELVE_CNN_FILE: file, TIANYI_TWELVE_CNN_SHA256: sha,
    TIANYI_TWELVE_SEQUENCE_FILE: seq, TIANYI_TWELVE_SEQUENCE_SHA256: digest };
  return { dir, save, config, cnn, sequence, file, sha, seq, digest };
}

const guard = { selfSeat: 11, role: 'GUARD' };
const remark = { seat: 12, text: '守卫牌在我手里。我相信十号。' };
const speak = turn(guard, '第1天白天发言', { DAY_SPEAK: [] }, {
  history: '### 第1天白天公开发言原文\n- 第1天 12号公开发言原文：“' + remark.text + '”',
});

test('十二席离线评分和在线决策采用同一通道分工，保留守卫与多位席号', t => {
  const { save, config, cnn, sequence, file, sha, seq, digest } = modelWorkspace(t);
  const items = [{ ...remark, labels: { claim: 'GUARD', trust: [10] }, includesGuard: true }];
  const [input] = save('input.json', [{ group: 'a', boardSize: 12, at: '2025-02-01T00:00:00Z', items }]);
  const script = fileURLToPath(new URL('../scripts/score-speech.mjs', import.meta.url));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [script, '12', input, ...args],
    { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha }, stdio: 'pipe' }));
  const stats = run('--sequence', seq, digest);
  assert.equal(stats.sequenceVersion, 'seat-bilstm-v2:' + digest);
  assert.equal(stats.sequence.metrics.claim.fn, 1);
  assert.equal(stats.model.metrics.claim.fn, 1);
  assert.equal(stats.splitClaims.metrics.claim.tp, 1);
  assert.equal(stats.splitClaims.metrics.trust.tp, 1);
  assert.throws(() => run('--sequence', seq, 'a'.repeat(64)));
  assert.throws(() => run('--sequence', seq, digest, '--sequence', seq, digest));

  const classify = splitClaims(createClassifier(cnn), createSequence(sequence));
  assert.equal(classify.boardSize, 12);
  assert.deepEqual(scoreSpeech(items, 12, classify), stats.splitClaims);
  const view = parseTask(speak, parseTask(opening(guard)).brief).view;
  const player = loadPlayer(config);
  const decision = player.decide(view);
  const { audit } = decision;
  assert.equal(audit.semanticVersion, 'twelve-split-v1:' + sha + ':' + digest);
  assert.deepEqual(audit.evidence.claims, { 12: 'GUARD' });
  assert.deepEqual(audit.evidence.statements.map(s => [s.estimate.label, s.target]), [['GUARD', null], ['trust', 10]]);
  assert.deepEqual(audit.evidence.statements, readTable(view, classify).statements);
  assert.deepEqual(decision, player.forBoard(standardTwelve).decide(view));
});

test('十二席平民自称只取卷积，其他结果只取序列，任一路板型不符即拒绝', () => {
  const { cnn, sequence } = twelveModels();
  cnn.threshold = cnn.fields.map(k => ['VILLAGER', 'WOLF', 'suspect'].includes(k) ? 0 : null);
  const first = createClassifier(cnn);
  const second = createSequence(sequence);
  const matches = splitClaims(first, second)(remark);
  assert.deepEqual(matches.map(m => [m.kind, m.score]), [['VILLAGER', 0], ['GUARD', .5], ['trust', .5]]);
  const eight = createSequence(fixture());
  for (const [a, b] of [[eight, second], [first, eight], [first, undefined], [null, second]]) {
    assert.throws(() => splitClaims(a, b), /INVALID_TWELVE_MODEL/);
  }
});

test('十二席两份文件和摘要缺一即拒绝，摘要匹配也要检查格式和人数', t => {
  const { save, config, cnn, sequence } = modelWorkspace(t);
  for (const key of Object.keys(config)) {
    for (const value of [undefined, '', key.endsWith('_FILE') ? 'relative.json' : 'A'.repeat(64)]) {
      assert.throws(() => loadPlayer({ ...config, [key]: value }), { message: 'TWELVE_CONFIG' });
    }
  }
  for (const [name, model] of [['CNN', cnn], ['SEQUENCE', sequence]]) {
    const file = 'TIANYI_TWELVE_' + name + '_FILE';
    const sha = 'TIANYI_TWELVE_' + name + '_SHA256';
    const invalid = changes => assert.throws(() => loadPlayer({ ...config, ...changes }), { message: 'INVALID_TWELVE_MODEL' });
    invalid({ [sha]: '0'.repeat(64) });
    invalid({ [file]: config[file] + '.missing' });
    const [other, hash] = save(name + '-eight.json', { ...model, boardSize: 8 });
    invalid({ [file]: other, [sha]: hash });
  }
  const [legacy, digest] = save('legacy.json', fixture(12));
  assert.throws(() => loadPlayer({ ...config, TIANYI_TWELVE_SEQUENCE_FILE: legacy,
    TIANYI_TWELVE_SEQUENCE_SHA256: digest }), /INVALID_TWELVE_MODEL/);
  assert.throws(() => loadPlayer({ ...config, TIANYI_SEMANTIC_FILE: config.TIANYI_TWELVE_CNN_FILE,
    TIANYI_SEMANTIC_SHA256: config.TIANYI_TWELVE_CNN_SHA256 }), /INVALID_SEMANTIC_MODEL/);
});

test('只有旧样例省略配置时默认八人，人数相同但角色不符也拒绝', t => {
  const { config } = modelWorkspace(t);
  for (const player of [loadPlayer({}), loadPlayer(config)]) {
    assert.equal(player.forBoard(), player.forBoard(standardEight));
    for (const counts of [{}, { ...standardEight, WOLF: 3 }, { ...standardTwelve, GUARD: 0, VILLAGER: 5 }]) {
      assert.throws(() => player.forBoard(counts), /UNKNOWN_BOARD/);
    }
  }
});

test('十二人语义作用域随双权重锁定，局中不能在未调用模型的窗口换策略', t => {
  const { config, dir, sha, digest } = modelWorkspace(t);
  const env = scope => ({ TIANYI_TWELVE_SEMANTIC_SCOPE: scope });
  for (const scope of ['', 'SKILLS', 'skills-v2', null]) {
    assert.throws(() => loadPlayer({ ...config, ...env(scope) }), /TWELVE_SCOPE_CONFIG/);
  }
  assert.throws(() => loadPlayer(env('skills-v1')), /TWELVE_SCOPE_CONFIG/);
  const full = loadPlayer(config);
  const selected = scope => loadPlayer({ ...config, ...env(scope) });
  const base = full.forBoard(standardTwelve).versions;
  assert.equal(base.semanticVersion, 'twelve-split-v1:' + sha + ':' + digest);
  assert.match(base.algorithmVersion, /-rule-votes$/);
  const scopes = ['strike-shot-v1', 'skills-v1'];
  const night = turn(guard, '第1夜守卫行动', { GUARD_ACT: [10], GUARD_PASS: [] });
  for (const scope of scopes) {
    const player = selected(scope);
    assert.deepEqual(player.forBoard(standardEight).versions, full.forBoard(standardEight).versions);
    const bound = player.forBoard(standardTwelve);
    assert.deepEqual(bound.versions, { ...base, semanticScope: scope });
    const send = (text, player) => playTask({ directory: dir, sessionId: scope, text, player });
    send(opening(guard), player);
    const brief = parseTask(opening(guard)).brief;
    assert.equal(bound.decide(parseTask(night, brief).view).audit.semanticActive, scope === 'skills-v1');
    assert(send(night, selected(scope)));
    const { audit } = bound.decide(parseTask(speak, brief).view);
    assert.equal(audit.semanticActive, false);
    assert.equal(audit.semanticScope, scope);
    assert.equal('semanticVersion' in audit, false);
    assert.equal('voteSource' in audit.evidence, false);
    for (const changed of [full, selected(scopes.find(s => s !== scope))]) {
      assert.throws(() => send(speak, changed), /VERSION_MISMATCH/);
    }
    assert.equal(send(speak, selected(scope)).actionType, 'DAY_SPEAK');
  }
});

test('同席重启只核对本局板型的权重，八席与十二席独立切换和恢复', t => {
  const { dir, save, config, cnn, sequence } = modelWorkspace(t);
  const [file, sha] = save('eight.json', ensemble(8));
  const eight = { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha };
  const both = loadPlayer({ ...eight, ...config });
  const onlyEight = loadPlayer(eight);
  const onlyTwelve = loadPlayer(config);
  assert.equal(both.forBoard(standardEight).versions.semanticVersion, 'seat-ensemble-v1:' + sha);
  assert.deepEqual(both.forBoard(standardEight).versions, onlyEight.versions);
  assert.deepEqual(both.forBoard(standardTwelve).versions, onlyTwelve.forBoard(standardTwelve).versions);
  assert.equal(onlyEight.forBoard(standardTwelve).versions.semanticVersion, undefined);
  assert.equal(onlyTwelve.forBoard(standardEight).versions.semanticVersion, undefined);
  const send = (sessionId, text, player) => playTask({ directory: dir, sessionId, text, player });
  const game = table();
  const first = send('eight', game.next().value.prompt, both);
  const step = game.next(first).value;
  send('twelve', opening(guard), both);
  const guardNight = turn(guard, '第1夜守卫行动', { GUARD_ACT: [10], GUARD_PASS: [] });
  assert(send('twelve', guardNight, both));
  const updated = ensemble(8);
  updated.limits.sequenceVote = .9;
  const [other, digest] = save('other-eight.json', updated);
  const changedEight = loadPlayer({ ...config, TIANYI_SEMANTIC_FILE: other, TIANYI_SEMANTIC_SHA256: digest });
  assert.throws(() => send('eight', step.prompt, changedEight), /VERSION_MISMATCH/);
  assert.throws(() => send('twelve', speak, onlyEight), /VERSION_MISMATCH/);
  for (const [name, model] of [['CNN', cnn], ['SEQUENCE', sequence]]) {
    const [path, hash] = save(name + '-new.json', { ...model, threshold: model.threshold.with(0, .4) });
    const changed = loadPlayer({ ...eight, ...config,
      ['TIANYI_TWELVE_' + name + '_FILE']: path, ['TIANYI_TWELVE_' + name + '_SHA256']: hash });
    assert.throws(() => send('twelve', speak, changed), /VERSION_MISMATCH/);
  }
  assert.equal(send('eight', step.prompt, onlyEight).actionType, step.kind);
  assert.equal(send('twelve', speak, changedEight).actionType, 'DAY_SPEAK');
  assert.equal(send('twelve', speak, both), null);
});

test('没有十二人权重时借用八人第三版组合，专用权重优先，旧版仍走规则', t => {
  const { save, config } = modelWorkspace(t);
  const configure = (name, format) => {
    const [file, sha] = save(name, { ...ensemble(8), format });
    return { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha };
  };
  const third = configure('third.json', 'seat-ensemble-v3');
  const version = player => player.forBoard(standardTwelve).versions.semanticVersion;
  const player = loadPlayer(third);
  assert.equal(version(player), 'seat-remap-v1:seat-ensemble-v3:' + third.TIANYI_SEMANTIC_SHA256);
  assert.equal(player.forBoard(standardEight).versions.semanticVersion, 'seat-ensemble-v3:' + third.TIANYI_SEMANTIC_SHA256);
  assert.equal(player.forBoard(standardTwelve).versions.strategyVersion, twelveStrategyVersion);
  assert.match(version(loadPlayer({ ...third, ...config })), /^twelve-split-v1:/);
  assert.equal(version(loadPlayer(configure('second.json', 'seat-ensemble-v2'))), undefined);
  // 语义作用域只对专用权重做过对照，借用时不接受。
  assert.throws(() => loadPlayer({ ...third, TIANYI_TWELVE_SEMANTIC_SCOPE: 'skills-v1' }), /TWELVE_SCOPE_CONFIG/);
});

test('双板整局联合配置随开局锁定，技能保留语义，普通首投叠加识狼、报民校准和逐席推演', async t => {
  const { dir, save, config } = modelWorkspace(t);
  const statement = statementFixture(dir, [8, 12]);
  for (const board of ['EIGHT', 'TWELVE']) {
    const alone = Object.fromEntries(Object.entries(statement).filter(([key]) =>
      key === 'TIANYI_ONNX_ROOT' || key.startsWith('TIANYI_' + board + '_')));
    assert.throws(() => loadPlayer(alone), /STATEMENT_CONFIG/);
  }
  const env = { ...config, ...evidenceFixture(dir, [8, 12]), ...statement, TIANYI_TWELVE_COORDINATION: 'shared-v1' };
  for (const [key, model] of [
    ['TIANYI_SEMANTIC', { ...ensemble(8), format: 'seat-ensemble-v3' }],
    ['TIANYI_EIGHT_TABLE', tableFixture(8)], ['TIANYI_TWELVE_TABLE', tableFixture(12)],
  ]) {
    [env[key + '_FILE'], env[key + '_SHA256']] = save(key + '.json', model);
  }
  const player = loadPlayer(env);
  const fallback = loadPlayer({});
  for (const [board, counts, game] of [
    ['EIGHT', standardEight, table({ role: 'VILLAGER' })], ['TWELVE', standardTwelve, twelveTable()],
  ]) {
    const twelve = counts === standardTwelve;
    const bound = player.forBoard(counts).versions;
    const prefix = 'TIANYI_' + board;
    const speechVersion = twelve
      ? 'twelve-split-v1:' + env.TIANYI_TWELVE_CNN_SHA256 + ':' + env.TIANYI_TWELVE_SEQUENCE_SHA256
      : 'seat-ensemble-v3:' + env.TIANYI_SEMANTIC_SHA256;
    assert.equal(bound.semanticVersion, speechVersion + '+statement-v2:' + env[prefix + '_STATEMENT_SHA256']);
    assert.equal(bound.semanticScope, undefined);
    assert.equal(bound.tableVersion, 'seat-table-v1:' + env[prefix + '_TABLE_SHA256']);
    assert.equal(bound.evidenceVersion, 'seat-evidence-v1:' + env[prefix + '_EVIDENCE_SHA256']);
    assert.equal(bound.coordinationVersion, twelve ? 'shared-v1' : undefined);
    assert.equal(bound.claimVersion, twelve ? 'twelve-villager-v1' : undefined);
    const directory = join(dir, board);
    const send = (text, chosen = player) =>
      playTaskAsync({ directory, sessionId: board, agentId: '90001', text, player: chosen });
    const brief = game.next().value.prompt;
    let step = game.next(await send(brief));
    await assert.rejects(send(step.value.prompt, fallback), /VERSION_MISMATCH/);
    while (!step.done) step = game.next(await send(step.value.prompt));
    const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
    let records;
    try {
      records = db.prepare('SELECT data FROM decisions ORDER BY id').all().map(r => JSON.parse(r.data));
    } finally { db.close(); }
    assert.equal(records.length, step.value.summary.accepted);
    for (const r of records) assert.deepEqual(r.versions, bound);
    const turns = records.filter(r => r.type === 'turn');
    const votes = turns.filter(r => r.action.actionType.startsWith('DAY_VOTE') && !r.view.pk);
    assert.equal(votes.length, step.value.summary.days);
    if (twelve) assert.equal(turns.filter(r => r.action.actionType.startsWith('GUARD_')).length, votes.length);
    for (const r of turns) {
      assert.equal(r.audit.semanticVersion, bound.semanticVersion);
      assert.equal(r.audit.evidence.voteSource, twelve ? 'rules' : undefined);
      assert.equal(!!r.audit.tableVote, votes.includes(r));
      assert.equal(!!r.audit.speechEvidence, votes.includes(r));
      assert.equal(!!r.audit.calibratedClaims, twelve && votes.includes(r));
    }
  }
});

test('v3 权重按声明的尺寸加载，尺寸缺项、越界或与权重不符时拒绝', () => {
  assert.equal(createSequence(layered())(speech).length, createSequence(fixture())(speech).length);
  const model = layered();
  for (const sizes of [undefined, { ...model.sizes, hidden: 5 }, { ...model.sizes, hidden: 257 }, { ...model.sizes, layers: 1 },
    { ...model.sizes, layers: 3 }, { ...model.sizes, project: 0 }, { ...model.sizes, token: 5.5 }, { ...model.sizes, extra: 1 },
    { token: 5, pair: 2, hidden: 4, project: 3 }]) {
    assert.throws(() => createSequence({ ...model, sizes }), /INVALID_SEMANTIC_MODEL/);
  }
  for (const upper of [undefined, [], [null], [{ forward: model.upper[0].forward }]]) {
    assert.throws(() => createSequence({ ...model, upper }), /INVALID_SEMANTIC_MODEL/);
  }
  assert.throws(() => createSequence({ ...model, format: 'seat-bilstm-v1' }), /INVALID_SEMANTIC_MODEL/);
});

test('跨回合只重读新发言，改动返回值不影响缓存，超出上限淘汰最久未用的一条', () => {
  const read = [];
  const classify = remember(Object.assign(s => { read.push(s.text); return [{ kind: 'vote', target: s.seat }]; }, { boardSize: 8 }), 2);
  const say = (text, seat = 1, lastWord) => classify({ seat, text, lastWord });
  say('甲')[0].target = 7;
  assert.deepEqual(say('甲'), [{ kind: 'vote', target: 1 }]);
  assert.deepEqual(read, ['甲']);
  assert.deepEqual(say('甲', 2), [{ kind: 'vote', target: 2 }]);
  say('甲');
  say('甲', 1, true);
  assert.deepEqual(read, ['甲', '甲', '甲']);
  say('甲');
  say('甲', 2);
  assert.equal(read.length, 4);
  assert.equal(classify.boardSize, 8);
});

test('十二人双模型没有启用票向时保留规则的目标、撤回与实投对应关系', t => {
  const { config, cnn, sequence } = modelWorkspace(t);
  const classify = splitClaims(createClassifier(cnn), createSequence(sequence));
  const base = parseTask(speak, parseTask(opening(guard)).brief).view;
  const say = (text, extra = {}) => ({ type: 'speech', day: 1, round: 1, seat: 12, text, ...extra });
  const vote = { type: 'vote', day: 1, round: 1, seat: 12, target: 9 };
  const player = loadPlayer(config).forBoard(standardTwelve);
  for (const events of [
    [say('我投10号。')], [say('我倾向投10号。')], [say('我投10号。'), vote],
    [say('我投10号。我改投9号。'), vote], [say('我投10号。'), say('我撤回票向。'), vote],
    [say('我投10号。'), say('我不投10号。'), vote], [say('如果他不解释，我投10号。')],
    [say('2号说：“我投10号。”')], [say('我投10号。', { sheriff: true })],
    [say('警徽票我投10号。')], [say('我投10号。', { lastWord: true })],
    [say('我投10号。', { private: true })], [say('我投10号。'), say('我投10号。')],
  ]) {
    const view = { ...base, day: 1, round: 1, events };
    const actual = readTable(view, classify);
    const reference = readTable(view);
    for (const row of [actual, actual.confirmed, readTable(view, remember(classify))]) {
      for (const field of ['announced', 'tentative', 'cast', 'ballots']) {
        assert.deepEqual(row[field], reference[field], JSON.stringify(events) + ' ' + field);
      }
    }
  }
  const view = { ...base, day: 1, round: 1, events: [say('我投10号。')] };
  const { audit } = player.decide(view);
  assert.deepEqual(audit.evidence.confirmed.announced, { 12: 10 });
  assert.deepEqual(audit.votePredictions, { 12: 10 });
  assert.equal(audit.voteReasons[12].source, 'announced');
  assert.ok(audit.evidence.statements.some(s => s.estimate?.label === 'GUARD'));
  assert.ok(audit.evidence.statements.some(s => s.estimate?.label === 'trust'));
  assert.ok(audit.evidence.statements.some(s => s.kind === 'vote' && s.target === 10 && !s.estimate));
  assert.equal(audit.evidence.voteSource, 'rules');
  assert.equal(audit.algorithmVersion, loadPlayer({}).forBoard(standardTwelve).versions.algorithmVersion + '-rule-votes');
  assert.equal(audit.algorithmVersion, player.versions.algorithmVersion);
  assert.equal(audit.strategyVersion, loadPlayer({}).forBoard(standardTwelve).versions.strategyVersion);
  assert.deepEqual(loadPlayer(config).forBoard(standardEight).versions, loadPlayer({}).forBoard(standardEight).versions);

});

test('十二人分项模型沿用规则票向时，评分同步区分警选、条件、转述和本人撤票', () => {
  const { cnn, sequence } = twelveModels();
  const classify = remember(splitClaims(createClassifier(cnn), createSequence(sequence)));
  const rows = [
    ['我投10号。', { vote: [10] }], ['我倾向投10号。', { lean: [10] }],
    ['警徽票，我投10号。', {}], ['我投10号。我撤回投10号的票。', { withdraw: [10] }],
    ['警徽票我撤回投10号的票。', {}], ['假如他解释，我撤回投10号的票。', {}],
    ['2号说：“我撤回投10号的票。”', {}], ['我投10号。我改投9号。', { vote: [9] }],
    ['如果他不解释，我投10号。', { conditional: [10] }],
    ['2号说：“我投10号。”', { reported: [10] }, [[2, 10]]],
    ['2号说：“我投了10号。”', { reported: [10] }, [[2, 10]]], ['昨天我投了10号。', {}],
  ];
  for (const [text, labels, owners] of rows) {
    const input = [{ seat: 12, text, labels, owners,
      annotated: ['vote', 'lean', 'conditional', 'reported', 'denied', 'withdraw'] }];
    const reference = scoreSpeech(input, 12);
    const actual = scoreSpeech(input, 12, classify);
    assert.deepEqual(actual, reference, text);
    assert.equal(actual.metrics.micro.fp + actual.metrics.micro.fn, 0, text);
  }
});

test('评分只把警选标志交给事件解析，分类器仍只看到公开话语', () => {
  const { cnn, sequence } = twelveModels();
  const model = splitClaims(createClassifier(cnn), createSequence(sequence));
  const classify = Object.assign(input => {
    assert.deepEqual(Object.keys(input).sort(), ['lastWord', 'seat', 'text']);
    return model(input);
  }, { boardSize: 12, voteSource: model.voteSource });
  const item = { seat: 12, text: '我投10号。', sheriff: true, labels: {}, annotated: ['vote', 'lean'] };
  for (const f of [undefined, classify]) {
    assert.equal(scoreSpeech([item], 12, f).metrics.vote.fp, 0);
    assert.equal(scoreSpeech([{ ...item, sheriff: false }], 12, f).metrics.vote.fp, 1);
  }
  assert.throws(() => scoreSpeech([{ ...item, sheriff: 'false' }], 12, classify), /INVALID_SPEECH_EVALUATION/);
});

test('规则票意保留本人和转述的历史投票，不据此推算本轮承诺或实投', () => {
  const { cnn, sequence } = twelveModels();
  const classify = remember(splitClaims(createClassifier(cnn), createSequence(sequence)));
  const events = [{ type: 'speech', day: 2, round: 1, seat: 12, text: '2号说：“我投了10号。”昨天我投了9号。' }];
  const table = readTable({ counts: standardTwelve, selfSeat: 11, day: 2, round: 1, events }, classify);
  for (const evidence of [table, table.confirmed]) {
    assert.deepEqual(evidence.statements.filter(s => s.kind === 'pastVote').map(s => [s.actor, s.mode, s.target]),
      [[2, 'reported', 10], [12, 'direct', 9]]);
    assert.deepEqual(evidence.announced, {});
    assert.deepEqual(evidence.tentative, {});
    assert.deepEqual(evidence.ballots, []);
  }
});

test('十二人票向通道已启用但本次没有命中时仍须印证，不从空预测切换来源', () => {
  const { cnn } = twelveModels();
  const event = { type: 'speech', seat: 12, day: 1, round: 1, text: '我投10号。' };
  const view = { counts: standardTwelve, selfSeat: 11, day: 1, round: 1, events: [event] };
  assert.deepEqual(readTable(view).announced, { 12: 10 });
  for (const field of ['vote', 'lean', 'conditional', 'reported', 'denied', 'withdraw']) {
    const sequence = twelveSequence([field]);
    sequence.threshold[sequence.fields.indexOf(field)] = .99;
    const classify = remember(splitClaims(createClassifier(cnn), createSequence(sequence)));
    assert.deepEqual(classify(event), []);
    const actual = readTable(view, classify);
    assert.deepEqual(actual.announced, {});
    assert.deepEqual(actual.confirmed.announced, {});
  }
  const unknown = Object.assign(() => [], { boardSize: 12 });
  assert.deepEqual(readTable(view, splitClaims(unknown, unknown)).confirmed.announced, {});
  const eight = { ...view, counts: standardEight, selfSeat: 8, events: [{ ...event, seat: 2, text: '我投5号。' }] };
  assert.deepEqual(readTable(eight).announced, { 2: 5 });
  assert.deepEqual(readTable(eight, createSequence(fixture())).confirmed.announced, {});
});
