import test from 'node:test';
import assert from 'node:assert/strict';
import { readTable } from '../core/evidence.mjs';
import { createDecider, versions } from '../core/engine.mjs';

const counts = { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 };
const view = { day: 1, round: 1, selfSeat: 1, role: 'VILLAGER', counts, alive: [1, 2, 3, 4, 5, 6, 7, 8],
  privateInfo: { checks: [], teammates: [] }, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
  limits: { speech: 150 }, prior: [], events: [] };
const talk = (seat, text = '先听听4号的判断。') => ({ type: 'speech', day: 1, round: 1, seat, text });
const hit = (kind, target = 4, extra = {}) => ({ kind, target, score: .9, anchor: [0, 1], ...extra });
const table = (...hits) => readTable({ ...view, events: [talk(3)] }, () => hits);

test('只交付行动当时可见的公开发言，过滤重复、将来轮次和局外字段', () => {
  const t = talk(3);
  const seen = [];
  const run = createDecider({ ...versions, semanticVersion: 'fixture', classify: input => {
    seen.push(input);
    return [hit('vote')];
  } });
  const events = [{ ...t, round: 2 }, { ...t, hidden: '私有字段' }, t, { ...t, day: 2 }];
  const result = run({ ...view, events, outcome: { winner: 'GOOD' } });
  assert.deepEqual(seen, [{ seat: 3, text: t.text, lastWord: false }]);
  assert.equal(result.audit.evidence.statements[0].eventIndex, 1);
  assert.equal(result.audit.semanticVersion, 'fixture');
  assert.deepEqual(result.audit.votePredictions, { 3: 4 });
  assert.deepEqual(result.audit.evidence.announced, {});
  assert.deepEqual(result, run({ ...view, events: [...events,
    { type: 'vote', seat: 7, target: 4, day: 2, round: 1 }], outcome: { winner: 'WOLF' } }));
});

test('估计与版本必须成对，拒绝越界、损坏和错误归属', () => {
  for (const method of [{ semanticVersion: 'fixture' }, { classify() {} }, { classify() {}, semanticVersion: ' ' }]) {
    assert.throws(() => createDecider({ ...versions, ...method }), /理解/);
  }
  for (const wrong of [
    hit('vote', 9), hit('vote', 0), hit('vote', 4, { score: Infinity }), hit('OTHER', 4),
    hit('vote', 4, { anchor: [2, 200] }), hit('vote', 4, { anchor: [1, 1] }),
    hit('reported', 4, { owner: 3 }), hit('reported', 4, { owner: 9 }),
    hit('reported', 4, { owners: [[2, 5]] }), hit('reported', 4, { owners: [[0, 4]] }),
    hit('vote', 4, { owner: 2 }), hit('SEER', 1),
  ]) assert.throws(() => table(wrong), /INVALID_SEMANTIC_RESULT/);
});

test('同一事件保留唯一来源或多方候选，转述和条件票不更新本人承诺，条件票只作倾向', () => {
  const report = hit('reported', 4, { owner: 6 });
  const first = table(report, report, hit('vote'));
  assert.equal(first.statements.length, 2);
  assert.equal(first.statements[0].speaker, 3);
  assert.equal(first.statements[0].actor, 6);
  assert.deepEqual(first.statements[0].estimate.owners, [6]);
  assert.deepEqual(first.tentative, {});
  const second = table(report, hit('reported', 4, { owners: [[5, 4], [6, 4]] }));
  assert.equal(second.statements.length, 1);
  assert.equal(second.statements[0].actor, null);
  assert.deepEqual(second.statements[0].estimate.owners, [5, 6]);
  for (const label of ['conditional', 'reported', 'denied', 'withdraw']) {
    const result = table(hit('vote'), hit(label));
    assert.deepEqual(result.announced, {});
    assert.deepEqual(result.tentative, label === 'conditional' ? { 3: 4 } : {});
  }
});

test('撤回与否认清除旧倾向，遗言不产生新票，实际投票仍取平台记录', () => {
  for (const kind of ['withdraw', 'denied']) {
    const events = [talk(3, '投4号。'), talk(3, '再想想。')];
    const result = readTable({ ...view, events }, ({ text }) => [hit(text.startsWith('投') ? 'vote' : kind)]);
    assert.deepEqual(result.tentative, {});
    assert.deepEqual(result.signals, []);
  }
  const result = readTable({ ...view, options: [{ actionType: 'LAST_WORD', targets: [] }], events: [talk(3),
    { type: 'vote', day: 1, round: 1, seat: 3, target: 5 }, { ...talk(4), lastWord: true }] }, () => [hit('vote')]);
  assert.equal(result.ballots[0].promised, null);
  assert.deepEqual(result.cast, { 3: 5 });
  assert.deepEqual(result.tentative, {});
});

test('互斥输出只保留审计，不因顺序改变判断。重复命中只加权一次', () => {
  const hits = [hit('SEER', 0), hit('WITCH', 0), hit('suspect'), hit('trust'), hit('good'), hit('wolf'),
    hit('vote'), hit('lean', 5)];
  for (const set of [hits, hits.toReversed()]) {
    const result = table(...set);
    assert.deepEqual(result.claims, {});
    assert.deepEqual(result.signals, []);
    assert.deepEqual(result.tentative, {});
    assert(result.statements.every(s => s.estimate.conflict));
  }
  assert.deepEqual(table(hit('wolf'), hit('wolf')), table(hit('wolf')));
});

test('模型主张不能覆盖已知身份，不能成为直接公开的证词', () => {
  const classify = () => [hit('WITCH', 0), hit('wolf'), hit('poison', 5), hit('suspect', 2)];
  const run = createDecider({ ...versions, semanticVersion: 'fixture', classify });
  const baseline = createDecider(versions);
  const state = { ...view, alive: view.alive.filter(s => s !== 4), events: [
    { type: 'death', seat: 4, day: 1, phase: 'night', cause: 'night' },
    { type: 'reveal', seat: 4, role: 'HUNTER', day: 1 }, talk(3)] };
  const { audit, action } = run(state);
  assert.equal(audit.worlds, baseline(state).audit.worlds);
  assert.equal(audit.wolfProbabilities[4], 0);
  // 本席可以说自己怀疑谁，但不能把只有模型听到的内容说成3号的原话。
  assert.doesNotMatch(action.speech, /女巫|毒|改票|查杀|跳过|3号今天质疑/);
  assert.equal(audit.evidence.claims[3], 'WITCH');
  assert.equal(audit.evidence.statements.length, 4);
});

test('十二人模型的目标和转述来源允许两位席号，八人权重不能串用', () => {
  const counts = { WOLF: 4, VILLAGER: 4, SEER: 1, WITCH: 1, HUNTER: 1, GUARD: 1 };
  const fn = () => [hit('reported', 11, { owner: 10 }), hit('vote', 12)];
  const info = { ...view, counts, events: [talk(9, '10号说投11号。我投12号。')] };
  const parsed = readTable(info, fn);
  assert.throws(() => readTable(info, Object.assign(() => [], { boardSize: 8 })), /INVALID_SEMANTIC_RESULT/);
  assert.equal(parsed.statements[0].actor, 10);
  assert.deepEqual(parsed.tentative, { 9: 12 });
  assert.throws(() => readTable({ ...view, events: [talk(4)] }, fn), /INVALID_SEMANTIC_RESULT/);
});

test('同一发言对不同席的立场分别保留，重复的查验和同席立场只使用查验', () => {
  const hits = [hit('suspect', 5, { score: 2 }), hit('suspect', 4, { score: 0 }), hit('trust', 6), hit('good', 6)];
  for (const result of [table(...hits), table(...hits.toReversed())]) {
    assert.deepEqual(result.signals.map(s => [s.kind, s.target]).sort(), [['checkGood', 6], ['suspect', 4], ['suspect', 5]]);
  }
});

test('非公开渠道和明示为首投之后的发言不参与本轮预测或身份约束', () => {
  const events = [{ ...talk(3), private: true }, { ...talk(4), visibility: 'private' },
    { ...talk(5), channel: 'wolf' }, { ...talk(6), afterVote: true },
    { type: 'reveal', day: 1, seat: 3, role: 'WOLF', hidden: true }];
  const calls = [];
  const run = createDecider({ ...versions, semanticVersion: 'fixture',
    classify: e => { calls.push(e); return [hit('vote')]; } });
  assert.deepEqual(run({ ...view, events }), run(view));
  assert.deepEqual(calls, []);
});

test('未标明有效日期的公开记录与标为首投之后的警上发言不得提前进入先验', () => {
  const events = [
    { ...talk(3, '我是预言家。'), day: undefined },
    { ...talk(4, '我是猎人。'), day: 0 },
    { ...talk(5, '我是平民。'), day: '1' },
    { type: 'reveal', day: null, seat: 6, role: 'WOLF' },
    { ...talk(7, '我是平民。'), sheriff: true, afterVote: true },
  ];
  const calls = [];
  const run = createDecider({ ...versions, semanticVersion: 'fixture', classify: e => { calls.push(e); return []; } });
  const primary = { ...view, phase: 'day', pk: false, options: [{ actionType: 'DAY_VOTE', targets: view.alive }] };
  const result = run({ ...primary, events });
  assert.equal(calls.length, 0);
  assert.deepEqual(result, run(primary));
});
