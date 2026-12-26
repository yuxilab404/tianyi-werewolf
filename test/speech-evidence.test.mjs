import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { createDecider, decide, readWindow, twelveVersions, versions } from '../core/engine.mjs';
import { infer } from '../core/worlds.mjs';
import { wordPiece } from '../adapters/dsh/wordpiece.mjs';
import { loadPlayer } from '../adapters/dsh/local-model.mjs';
import { cachedScorer } from '../adapters/dsh/speech-evidence.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

function vote(counts = standardEight) {
  const alive = [...seatsFor(counts)];
  return { counts, role: 'VILLAGER', sheriffSeat: null, alive, selfSeat: 1, day: 2, round: 1, phase: 'day', pk: false,
    options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
    privateInfo: { teammates: [], checks: [] }, limits: { voteReason: 120 },
    events: alive.map(seat => ({ type: 'speech', day: 2, round: 1, seat, text: '内容' + seat })) };
}

const run = (scoreSpeeches, methods = versions) =>
  createDecider({ ...methods, scoreSpeeches, evidenceVersion: 'synthetic-v1' });

test('真实任务的夜死遗言在晨间已经公开，放逐遗言即便缺少当日发言也要排除', () => {
  const player = { selfSeat: 11, role: 'VILLAGER' };
  const alive = seatsFor(standardTwelve).filter(n => n !== 1);
  const brief = parseTask(opening(player)).brief;
  for (const day of [1, 2]) {
    const history = ['### 公开死亡与放逐时间线', day === 1 ? '- 第1天公布死亡：1号' : '- 第1天投票放逐：1号',
      '### 公开事件时间线', '- 第1天警长竞选报名：上警无人', '- 第1天警长竞选结果：本局无警长(ALL_DECLINED)',
      '### 第1天白天遗言公开发言原文', '- 第1天 1号遗言原文：“明天听清再投。”',
      '### 第' + day + '天白天公开发言原文', ...alive.map(n => '- 第' + day + '天 ' + n + '号公开发言原文：“再听听。”')].join('\n');
    const { view } = parseTask(turn(player, '第' + day + '天白天投票',
      { DAY_VOTE: alive, DAY_VOTE_ABSTAIN: [] }, { dead: [1], history }), brief);
    const { audit } = run(rows => rows.map(t => t === '明天听清再投。' ? 1 : 0), twelveVersions)(view);
    assert.equal(audit.speechEvidence[1]?.logRatio, day === 1 ? 1 : undefined);
  }
});

test('语言证据隔离本席、未来与未公开记录，按原始事件下标汇总每席均值', () => {
  const v = vote();
  const say = (text, patch) => ({ type: 'speech', day: 1, round: 1, seat: 2, text, ...patch });
  v.events.unshift(say('不可见', { private: true }), say('晨间遗言', { lastWord: true, seat: 3 }),
    say('上一天发言'), say('上一天发言'), say('放逐遗言', { lastWord: true }),
    say('不收', { round: 2 }), say('不收', { phase: 'night' }), say('不收', { afterVote: true }),
    say('不收', { day: 3 }), say('不收', { seat: 1 }), say('系统超时未发言'));
  v.events.at(-1).text = '（Agent 连续未响应，已熔断）';
  const before = decide(v);
  const after = run(texts => {
    assert.deepEqual(texts, ['晨间遗言', '上一天发言', '内容2', '内容3', '内容4', '内容5', '内容6', '内容7']);
    return [-1, 5, 1, 1, 0, 0, 0, 0];
  })(v);
  const { speechEvidence: evidence } = after.audit;
  assert.deepEqual(evidence[2], { events: [2, 12], logRatio: 3 });
  assert.deepEqual(evidence[3], { events: [1, 13], logRatio: 0 });
  assert.equal(evidence[1], undefined);
  assert.equal(evidence[8], undefined);
  assert.equal(after.audit.claimImpact, undefined);
  assert.deepEqual(after.audit.evidence, before.audit.evidence);
  assert.equal(after.action.actionData.targetSeat, 2);
  assert.doesNotMatch(JSON.stringify(after.action), /内容|晨间遗言|logRatio|synthetic/);
});

for (const [counts, methods, wolves] of [[standardEight, versions, 2], [standardTwelve, twelveVersions, 4]]) {
  test(seatsFor(counts).length + ' 人合法狼队只加一次发言权重，身份约束和其他证据保持不变', () => {
    const v = vote(counts);
    const before = decide(v).audit;
    const after = run(texts => texts.map(t => t === '内容3' ? Math.log(3) : 0), methods)(v).audit;
    const p = before.wolfProbabilities[3];
    assert.ok(Math.abs(after.wolfProbabilities[3] - 3 * p / (1 + 2 * p)) < 1e-5);
    assert.ok(Math.abs(Object.values(after.wolfProbabilities).reduce((a, b) => a + b) - wolves) < 1e-5);
    for (const key of ['roleCertainty', 'constraints', 'worlds', 'phaseConflict', 'evidence', 'votePredictions']) {
      assert.deepEqual(after[key], before[key], key);
    }
    const seer = { ...v, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 3, wolf: false }], teammates: [] } };
    const known = run(rows => rows.map(() => 30), methods)(seer).audit;
    assert.equal(known.wolfProbabilities[3], 0);
    assert.equal(known.roleCertainty[3].wolf, false);
  });
}

test('十二人报民校准按分配等比调整普狼、狼王与各神职，保留公开证据和硬约束', () => {
  const claimVersion = 'twelve-villager-v1';
  const v = vote(standardTwelve);
  v.events[0].text = v.events[1].text = '我是平民。';
  v.events[2].text = '4号说他是平民。';
  v.events.unshift({ day: 1, seat: 2, type: 'speech', round: 1, text: '我是平民。' });
  const { view, table } = readWindow(v);
  const { estimates } = infer(view, table, [], true);
  const { wolf, villager } = estimates[2];
  const expected = wolf * Math.exp(2) / (wolf * Math.exp(2) + villager + (1 - wolf - villager) * Math.exp(.5));
  const scoreSpeeches = rows => rows.map(() => 0);
  const choose = run(scoreSpeeches, { ...twelveVersions, claimVersion });
  const plain = run(scoreSpeeches, twelveVersions)(v).audit;
  const { audit } = choose(v);
  assert.equal(audit.claimVersion, claimVersion);
  assert.deepEqual(audit.calibratedClaims, [2]);
  assert.ok(Math.abs(audit.wolfProbabilities[2] - expected) < 1e-12);
  for (const key of ['roleCertainty', 'worlds', 'constraints', 'claimEvidence', 'evidence', 'votePredictions']) {
    assert.deepEqual(audit[key], plain[key]);
  }
  assert.equal(audit.claimImpact, undefined);
  assert.equal(plain.calibratedClaims, undefined);
  const seer = { ...v, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 2, wolf: false }] } };
  assert.equal(choose(seer).audit.wolfProbabilities[2], 0);
  assert.equal(choose({ ...v, events: v.events.slice(0, -1) }).audit.calibratedClaims, undefined);
  v.events[2].text = '我不是平民。';
  assert.deepEqual(choose(v).audit.calibratedClaims, []);
  assert.deepEqual(choose(v).audit.wolfProbabilities, decide(v).audit.wolfProbabilities);
  assert.throws(() => createDecider({ ...twelveVersions, claimVersion }), /报民/);
  assert.throws(() => run(scoreSpeeches, { ...versions, claimVersion }), /报民/);
  assert.throws(() => run(scoreSpeeches, { ...twelveVersions, claimVersion: 'unknown' }), /报民/);
});

test('未启用或不合适的窗口不调用识狼模型，拒绝无版本与非法输出', () => {
  const v = vote();
  const unchanged = run(() => assert.fail('不该读取发言'));
  for (const testView of [
    { ...v, role: 'WOLF', privateInfo: { checks: [], teammates: [2] } },
    { ...v, events: v.events.slice(1) },
    { ...v, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 120 } },
    { ...v, round: 2, pk: true, pkSeats: [2, 4], options: [{ actionType: 'DAY_VOTE', targets: [2, 4] }] },
    { ...v, options: [{ actionType: 'DAY_VOTE', targets: [2, 3] }] },
  ]) {
    const a = unchanged(testView);
    assert.deepEqual(a.action, decide(testView).action);
    assert.equal(a.audit.evidenceVersion, 'synthetic-v1');
    assert.equal(a.audit.speechEvidence, undefined);
  }
  for (const patch of [{ scoreSpeeches: () => [] }, { evidenceVersion: 'x' },
    { scoreSpeeches: () => [], evidenceVersion: 'x', weigh: () => 1 }]) {
    assert.throws(() => createDecider({ ...versions, ...patch }), /标准身份权重/);
  }
  for (const value of [[], Array(7), null, [32], Array(7).fill(33), Array(7).fill(Infinity)]) {
    assert.throws(() => run(() => value)(v), /INVALID_SPEECH_SCORES/);
  }
});

const vocab = '[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n我\n投\nn\n号\n。\na\n##b\né\ne\n';
test('中文 WordPiece 统一数字、大小写和重音，保留特殊词、末尾分隔与整词未知', () => {
  const tokenize = wordPiece(vocab, 256);
  assert.deepEqual(tokenize(' 我投 12 号。'), [2, 5, 6, 7, 8, 9, 3]);
  assert.deepEqual(tokenize('AB[MASK]É'), [2, 10, 11, 4, 13, 3]);
  assert.deepEqual(tokenize('aBz'), [2, 1, 3]);
  assert.deepEqual(tokenize('a'.repeat(101)), [2, 1, 3]);
  assert.deepEqual(wordPiece(vocab, 4)('我投1号。'), [2, 5, 6, 3]);
  assert.throws(() => wordPiece('我', 16), /INVALID_VOCABULARY/);
});

test('只对未见词元批量评分，同一批次内去重并保持原顺序', () => {
  let count = 0;
  const score = cachedScorer(wordPiece(vocab, 256), ids => {
    count++;
    assert.equal(ids.length, 2);
    return [1, -1];
  }, { a: 2, b: 1, prior: .5 });
  assert.deepEqual(score(['投12号', '我', '投3号']), [3, -1, 3]);
  assert.deepEqual(score(['我', '投1号']), [-1, 3]);
  assert.equal(count, 1);
});

test('识狼清单按板型、绝对路径和多文件摘要核对，加载失败不泄漏配置', t => {
  const root = mkdtempSync(join(tmpdir(), 'ty-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sha = value => createHash('sha256').update(value).digest('hex');
  const file = join(root, 'model.json');
  const folder = join(root, 'model-v1');
  mkdirSync(folder);
  writeFileSync(join(folder, 'vocab.txt'), vocab);
  const save = extra => {
    const doc = JSON.stringify({ version: 'model-v1', seats: [12], maxlen: 256,
      calib: { prior: .3, a: 1, b: 0 }, files: { 'model.onnx': { sha256: sha('test') },
        'vocab.txt': { sha256: sha(vocab) } }, ...extra });
    writeFileSync(file, doc);
    return { TIANYI_TWELVE_EVIDENCE_FILE: file, TIANYI_TWELVE_EVIDENCE_SHA256: sha(doc),
      TIANYI_EVIDENCE_DIR: root, TIANYI_ONNX_ROOT: root };
  };
  const env = save();
  for (const key of Object.keys(env)) {
    assert.throws(() => loadPlayer({ ...env, [key]: 'invalid' }), { message: 'EVIDENCE_CONFIG' });
  }
  for (const patch of [{ seats: [8] }, { version: '../model-v1' }, { calib: { a: 1, b: 0, prior: 0 } }, {}]) {
    assert.throws(() => loadPlayer(save(patch)), { message: 'INVALID_EVIDENCE_MODEL' });
  }
  writeFileSync(join(folder, 'vocab.txt'), 'invalid');
  assert.throws(() => loadPlayer(env), { message: 'INVALID_EVIDENCE_MODEL' });
});

test('两板首投均不可让同日放逐遗言进入声明、公开理由或语言评分', () => {
  for (const [counts, methods] of [[standardEight, versions], [standardTwelve, twelveVersions]]) {
    const view = vote(counts);
    const choose = run(rows => rows.map(() => 0), methods);
    const before = choose(view);
    for (const phase of ['day', 'night']) {
      const forged = { type: 'speech', day: view.day, seat: 2, round: 1, lastWord: true, phase,
        text: '我是预言家，我验了3号是狼。' };
      assert.deepEqual(choose({ ...view, events: [...view.events, forged] }), before);
    }
  }
});
