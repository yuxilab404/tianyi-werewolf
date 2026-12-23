import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreSpeech } from '../evaluation/speech.mjs';

const line = { seat: 10, text: '十一号说要投十二号。', annotated: ['vote', 'lean', 'reported', 'conditional'],
  labels: { reported: [12] }, owners: [[11, 12]] };

test('同一条目标只计一次，转述来源与说话人分开计分', () => {
  const rules = scoreSpeech([line], 12);
  assert.equal(rules.metrics.owner.tp, 1);
  assert.equal(rules.metrics.reported.tp, 1);
  assert.equal(rules.metrics.vote.fp, 0);
  assert.equal(rules.metrics.vote.precision, null);
  const m = scoreSpeech([{ ...line, labels: { ...line.labels, conditional: [12] } }], 12, input => {
    assert.deepEqual(input, { seat: 10, text: line.text, lastWord: false });
    return ['vote', 'vote', 'trust'].map(kind => ({ kind, target: 12, score: 2, anchor: [0, 3] }));
  });
  assert.deepEqual(m.falseFirm, { reported: 1, conditional: 1, combined: 1, total: 1 });
  assert.equal(m.metrics.trust.fp, 0);
  assert.equal(m.metrics.owner.fn, 1);
  assert.equal(m.metrics.micro.fp, 1);
  assert.equal(m.metrics.micro.fn, 2);
});

test('旧标签的票意不作本人定票，遗言和缺标不补为负例', () => {
  const old = { seat: 2, text: '我倾向投4号。', labels: { vote: [4] } };
  const stats = scoreSpeech([old, { ...old, lastWord: true }], 8);
  assert.equal(stats.metrics.either.tp, 1);
  assert.equal(stats.metrics.vote.fn, 0);
  assert.equal(stats.metrics.lean.fp, 0);
  assert.equal(stats.metrics.micro.tp, 0);
  assert.throws(() => scoreSpeech([line], 8), /INVALID_SPEECH_EVALUATION/);
  assert.throws(() => scoreSpeech([old], 8, Object.assign(() => [], { boardSize: 12 })), /INVALID_SPEECH_EVALUATION/);
});

test('身份范围外的自称狼不计误报，来源多于一人时分别核对', () => {
  const row = { seat: 1, text: '我是狼人', lastWord: false, annotated: ['claim'], includesWolf: false, labels: {} };
  assert.equal(scoreSpeech([row], 8).metrics.claim.fp, 0);
  assert.equal(scoreSpeech([{ ...row, includesWolf: true }], 8).metrics.claim.fp, 1);
  const quote = { seat: 1, text: '2号说投3号。4号说投3号。', annotated: ['reported'],
    labels: { reported: [3] }, owners: [[2, 3], [4, 3]] };
  const scores = scoreSpeech([quote], 8);
  assert.equal(scores.metrics.reported.tp, 1);
  assert.equal(scores.metrics.owner.tp, 2);
  assert.equal(scores.metrics.owner.fn, 0);
});

test('评分按时间去重，排除更早集合中的重复句和同局，文件顺序不决定标注', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ty-score-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'input.json');
  const earlier = join(dir, 'earlier.json');
  const script = fileURLToPath(new URL('../scripts/score-speech.mjs', import.meta.url));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [script, '8', file, ...args],
    { encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, stdio: 'pipe' }));
  const item = (text, to) => ({ seat: 1, text, lastWord: false, annotated: ['vote'], labels: { vote: [to] } });
  const group = (n, ...items) => ({ group: 'example-' + n, at: '2025-04-0' + n + 'T12:00:00Z', items });
  const train = group(1, item('我投３号', 3));
  const val = [group(3, item('我投 ３号', 4)), group(2, item('我投3号', 3), item('我投5号', 5))];
  writeFileSync(earlier, JSON.stringify([train]));
  writeFileSync(file, JSON.stringify(val));
  assert.equal(run().rules.samples, 2);
  assert.equal(run().rules.metrics.vote.tp, 2);
  assert.equal(run('--exclude', earlier).rules.samples, 1);
  writeFileSync(earlier, JSON.stringify([val[1]]));
  assert.throws(() => run('--exclude', earlier));
});

test('互斥标签只屏蔽冲突的那个目标，票意口径和训练一致', () => {
  const row = { seat: 1, text: '我怀疑3号。我怀疑4号。', annotated: ['suspect', 'trust'],
    labels: { suspect: [3, 4], trust: [3] } };
  const { metrics } = scoreSpeech([row], 8);
  assert.equal(metrics.suspect.tp, 1);
  assert.equal(metrics.trust.fn, 0);
  assert.equal(metrics.suspect.fp, 0);
  for (const change of [{ voteScope: 'mixde' }, { annotated: ['vote', 'lean'], labels: { vote: [3], lean: [4] } }]) {
    assert.throws(() => scoreSpeech([{ ...row, ...change }], 8), /INVALID_SPEECH_EVALUATION/);
  }
});

test('自定义分类和本地模型都只计无冲突的候选，规则撤销旧身份', () => {
  const classifier = () => ['vote', 'lean'].map(kind => ({ kind, target: 12, score: 3, anchor: [1, 3] }));
  assert.equal(scoreSpeech([line], 12, classifier).falseFirm.total, 0);
  const row = { seat: 1, text: '我是猎人。我不是猎人。', annotated: ['claim'], labels: {} };
  assert.equal(scoreSpeech([row], 8).metrics.claim.fp, 0);
});

test('坏标注不能当作缺失或同一目标重复计分', () => {
  for (const change of [
    { voteScope: null }, { labels: { reported: [12, 12] } }, { labels: { lean: null } },
    { labels: { claim: '' }, annotated: ['claim'] }, { owners: [[11, 12], [11, 12]] },
  ]) assert.throws(() => scoreSpeech([{ ...line, ...change }], 12), /INVALID_SPEECH_EVALUATION/);
});

test('转述来源核对到目标，已知有转述且来源未标的目标不计负例', () => {
  const quoted = { seat: 1, text: '2号说投3号。4号说投5号。', annotated: ['reported'],
    labels: { reported: [3, 5] }, owners: [[2, 3]] };
  const assess = patch => scoreSpeech([{ ...quoted, ...patch }], 8).metrics.owner;
  assert.equal(assess({}).tp, 1);
  assert.equal(assess({}).fp, 0);
  assert.equal(assess({ owners: [] }).fp, 0);
  assert.equal(assess({ labels: { reported: [3] } }).fp, 1);
  assert.throws(() => assess({ labels: { reported: [5] } }), /INVALID_SPEECH_EVALUATION/);
  assert.equal(assess({ annotated: [], labels: {}, owners: [[2, 3], [4, 5]] }).tp, 2);
  assert.equal(assess({ lastWord: true }).fn, 0);
});

test('守卫和狼人自称的标注覆盖分别计分，未核对时不加负例', () => {
  const sample = { seat: 1, text: '我是守卫。', annotated: ['claim'], labels: {} };
  const scored = (changes = {}, size = 12, fn) => scoreSpeech([{ ...sample, ...changes }], size, fn).metrics.claim;
  const labelled = { labels: { claim: 'GUARD' }, includesGuard: true };
  assert.equal(scored(labelled).tp, 1);
  assert.equal(scored({ includesWolf: true }).fp, 0);
  assert.equal(scored({ includesGuard: true }).fp, 1);
  // 规则读出的明确自称会补入模型结果，规则和模型都没读出才算漏报。
  assert.equal(scored(labelled, 12, () => []).tp, 1);
  assert.equal(scored({ ...labelled, text: '守卫牌在我手里。' }, 12, () => []).fn, 1);
  assert.equal(scored({ includesGuard: true, text: '我是狼人。' }).fp, 0);
  for (const bad of [{ includesGuard: 1 }, { includesGuard: null }, { labels: labelled.labels }]) {
    assert.throws(() => scored(bad), /INVALID_SPEECH_EVALUATION/);
  }
  assert.throws(() => scored(labelled, 8), /INVALID_SPEECH_EVALUATION/);
  assert.throws(() => scored({}, 8, () => [{ kind: 'GUARD', target: 0, score: 2, anchor: [0, 2] }]),
    /INVALID_SEMANTIC_RESULT/);
});
