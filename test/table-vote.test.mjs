import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { reviewBallots, ballotReason } from '../core/ballot-reasons.mjs';
import { estimateVoteTable, voteChanges, topVote } from '../core/table-vote.mjs';
import { tableInput, encodeTable } from '../core/table-input.mjs';
import { evaluateTableVotes, scoreTableAction } from '../evaluation/table-vote.mjs';

function position() {
  const alive = [1, 2, 5, 6];
  const events = alive.map(seat => ({ type: 'speech', day: 3, round: 1, seat, text: '听大家说。' }));
  return {
    counts: standardTwelve, alive, role: 'VILLAGER', selfSeat: 1, day: 3, phase: 'day', pk: false, round: 1,
    sheriffSeat: null, events, limits: { voteReason: 120 }, privateInfo: { teammates: [], checks: [] },
    options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
  };
}

function forecasts(votes) {
  return speeches => Object.fromEntries(speeches.map(({ seat }) =>
    [seat, Object.fromEntries(speeches.map(s => [s.seat, Number(votes[seat] === s.seat)]))]));
}

const labels = {
  actual: { 1: 5, 2: 6, 5: 1, 6: 1 }, roles: { 1: 'VILLAGER', 2: 'HUNTER', 5: 'GUARD', 6: 'WOLF' },
};
const tableModel = forecasts(labels.actual);
const run = createDecider({ ...twelveVersions, tableModel, tableVersion: 'demo' });

test('发言上下文按相对席位编码，兼容十到十二号和不同书写，保留首末提及', () => {
  const first = [{ seat: 12, text: '我看１０号和一号。十一号先放。' }, { seat: 10, text: '１２号先说。' },
    { seat: 1, text: null }];
  const second = [{ seat: 2, text: '我看３号和八号。七号先放。' }, { seat: 3, text: '２号先说。' },
    { seat: 8, text: null }];
  assert.deepEqual(encodeTable(first), encodeTable(second, 8));
  const [a] = encodeTable(first);
  assert.equal(a[0].contexts.length, 0);
  assert.equal(a[1].contexts.length, 1);
  assert.ok(a[1].contexts[0].includes(3));
  assert.ok(a[1].contexts[0].includes(4));
  assert.equal(a[2].features[4], 1);
  const [row] = encodeTable([{ seat: 1, text: '我投2号。'.repeat(13) }, { seat: 2, text: null }]);
  assert.equal(row[1].contexts.length, 4);
  assert.equal(row[1].features[6], Math.log1p(13));
  assert.equal(row[1].contexts[0][0], 0);
  assert.equal(row[1].contexts.at(-1).at(-1), 0);
  for (const data of [[], [first[0]], [first[0], first[0]], [...first, { seat: 0, text: '无效' }]]) {
    assert.throws(() => encodeTable(data), /INVALID_VOTE_TABLE/);
  }
});

test('输入限于本次普通首投的各席公开发言，区分缺席与记录不完整', () => {
  const v = position();
  const [first] = v.events;
  const observed = tableInput(v);
  assert.deepEqual(observed, v.events.map(({ seat, text }) => ({ seat, text })));
  for (const extra of [
    { day: 2 }, { day: 4 }, { private: true }, { isPrivate: true }, { hidden: true }, { public: false },
    { channel: 'wolf' }, { visibility: 'private' }, { sheriff: true }, { lastWord: true }, { round: 2 },
    { phase: 'night' }, { afterVote: true }, { type: 'vote', target: 5 }, { type: 'missedVote' },
  ]) {
    assert.deepEqual(tableInput({ ...v, events: [...v.events, { ...first, text: '不会送入网络', ...extra }] }), observed);
  }
  const missed = { ...first, type: 'missedSpeech', text: '不应出现' };
  assert.deepEqual(tableInput({ ...v, events: [missed, ...v.events.slice(1)] })[0], { seat: 1, text: null });
  for (const patch of [
    { counts: standardEight }, { phase: 'night' }, { round: 2 }, { round: undefined }, { pk: true }, { pkSeats: [2, 5] },
    { selfSeat: 12 }, { alive: [1, 1, 2] }, { day: null }, { options: [] }, { options: [v.options[1]] },
    { options: [{ actionType: 'DAY_VOTE', targets: [2, 5, 6] }] },
    { events: v.events.slice(1) }, { events: [...v.events, first] },
    { events: v.events.map(e => e.seat === 1 ? e : { ...e, type: 'missedSpeech' }) },
    { events: [{ ...first, text: '  ' }, ...v.events.slice(1)] },
  ]) {
    assert.equal(estimateVoteTable({ ...v, ...patch }, () => assert.fail('不适用时不应调用模型')), undefined);
  }
});

test('模型只拿发言副本，不能读取当轮实投、未来或本席私有字段', () => {
  const v = position();
  const expected = run(v);
  const events = [...v.events, ...[
    { type: 'vote', target: 5 }, { type: 'missedVote' }, { type: 'speech', day: 4 },
    { type: 'speech', afterVote: true }, { type: 'speech', round: 2 }, { type: 'speech', private: true },
  ].map(patch => ({ day: 3, round: 1, seat: 2, text: '隐藏标记', ...patch }))];
  const inspect = createDecider({ ...twelveVersions, tableVersion: 'demo', tableModel: rows => {
    assert.deepEqual(rows, tableInput(v));
    const predicted = tableModel(rows);
    delete predicted[1];
    rows[0].text = '改动副本';
    return predicted;
  } });
  assert.deepEqual(inspect({ ...v, events }), expected);
  assert.equal(v.events[0].text, '听大家说。');
  assert.equal(expected.audit.tableVote.conditional[1], undefined);
  assert.deepEqual(expected.audit.votePredictions, {});
  assert.deepEqual(expected.audit.voteReasons, {});
  assert.deepEqual(expected.audit.evidence, decide(v).audit.evidence);
  assert.deepEqual(expected.audit.wolfProbabilities, decide(v).audit.wolfProbabilities);
  assert.doesNotMatch(JSON.stringify(expected), /隐藏标记|改动副本/);
});

test('本席能把自己出局改为平票，模型不会把合票猜测写成已投事实', () => {
  for (const role of ['VILLAGER', 'WOLF']) {
    const v = position();
    v.role = role;
    if (role === 'WOLF') v.privateInfo.teammates = [2, 3, 4];
    const before = decide(v), after = run(v);
    assert.equal(before.action.actionData.targetSeat, 5);
    assert.equal(after.action.actionData.targetSeat, 6);
    const [winner] = after.audit.alternatives;
    assert.ok(winner.consequences.exileChange[1] < -0.9);
    assert.deepEqual(winner.consequences.assumed, {});
    assert.deepEqual(winner.consequences.cast, {});
    assert.equal(winner.support, 0);
    assert.equal(winner.consequences.branches.total, 5 ** 3);
    assert.deepEqual(winner.consequences.branches, before.audit.alternatives.find(a => a.target === 6).consequences.branches);
    assert.doesNotMatch(after.action.voteReason, /承诺|已经投|合票/);
  }
});

test('查验硬事实优先，规则预测与模型分开，禁弃票时不生成弃票分支', () => {
  const v = position();
  v.role = 'SEER';
  v.privateInfo.checks = [{ day: 2, seat: 5, wolf: true }];
  v.events[1].text = '我投5号。';
  v.options.pop();
  const { audit } = run(v);
  assert.equal(audit.selected.target, 5);
  assert.equal(audit.roleCertainty[5].wolf, true);
  assert.equal(audit.votePredictions[2], 5);
  assert.equal(audit.tableVote.conditional[2][6], 1);
  assert.equal(audit.tableVote.abstain, false);
  const changes = voteChanges(audit.tableVote, 1, audit.votePredictions);
  assert.equal(changes.has(null), false);
  assert.notDeepEqual(changes, voteChanges(audit.tableVote, 1, {}));
});

test('不支持的模型版本、方法组合和错位分布在投前拒绝', () => {
  for (const patch of [{ tableModel }, { tableVersion: 'test' }, { tableVersion: ' ', tableModel },
    ...['value', 'rank', 'predict', 'weigh'].map(key => ({ tableVersion: 'test', tableModel, [key]: () => 0 }))]) {
    assert.throws(() => createDecider({ ...twelveVersions, ...patch }), /整桌票向/);
  }
  for (const bad of [{}, { 1: 1, 2: 0, 5: 0, 6: -1 }, { 1: NaN, 2: 0, 5: 0, 6: 1 },
    { 1: 0.4, 2: 0, 5: 0, 6: 0.4 }, { 1: 1, 2: 0, 5: 0, 6: 0, 7: 0 }]) {
    assert.throws(() => estimateVoteTable(position(), rows => ({ ...tableModel(rows), 2: bad })), /INVALID_TABLE_ESTIMATE/);
  }
});

test('旧票按当时条件分布重算，只在当次解释内复用，不认失配、改动或缺损的审计', () => {
  const v = position();
  const prior = JSON.parse(JSON.stringify({ day: 3, round: 1, ...run(v) }));
  const next = { ...v, day: 4, sheriffSeat: 6, prior: [prior] };
  const ballot = { day: 3, round: 1, actor: 1, target: 6 };
  const review = reviewBallots(next);
  assert.equal(review.reason(ballot)?.driver, 'impact');
  assert.equal(review.reason({ ...ballot, target: 5 }), undefined);
  assert.equal(review.reason({ ...ballot, actor: 2 }), undefined);
  assert.equal(review.reason({ ...ballot, sheriff: true }), undefined);
  assert.equal(review.reason(ballot)?.driver, 'impact');
  for (const mutate of [
    a => { delete a.tableVote; }, a => { a.tableVersion = {}; }, a => { a.tableVersion = ' '; },
    a => { a.tableVote.sheriffSeat = 6; }, a => { a.tableVote.conditional[1] = a.tableVote.conditional[2]; },
    a => { delete a.tableVote.conditional[2]; }, a => { a.tableVote.conditional[5][1] = NaN; },
    a => { a.tableVote.abstain = false; }, a => { a.tableVote.alive = [1, 2, 2, 6]; },
    a => { a.alternatives[0].consequences.exileChange[1] = 0; },
    a => { delete a.alternatives[0].consequences.exileChange; },
    a => { a.alternatives[0].support = 1; }, a => { a.votePredictions[9] = 2; },
  ]) {
    const other = structuredClone(next);
    mutate(other.prior[0].audit);
    assert.equal(ballotReason(other, ballot), undefined, String(mutate));
  }
  prior.audit.alternatives[0].score++;
  assert.equal(ballotReason(next, ballot), undefined);
});

test('整桌评分每席一次，明确区分系统未投、未知、主动弃票、模型首选和规则判断', () => {
  const v = position();
  v.events[1].text = '我投6号。';
  const day = { day: v.day, alive: v.alive, speeches: tableInput(v), actual: { 2: 6, 5: null }, missed: [1] };
  const games = [{ boardSize: 12, days: [day] }];
  const result = evaluateTableVotes(games, rows => {
    assert.deepEqual(rows, day.speeches);
    return tableModel(rows);
  });
  assert.deepEqual(result, { games: 1, days: 1, eligible: 4, known: 2, missed: 1, unknown: 1, abstained: 1,
    targeted: 1, rules: { selected: 1, hits: 1 }, confident: { selected: 2, hits: 1 },
    supplemented: { selected: 2, hits: 1 }, hits: 1, nll: 0, brier: 0 });
  assert.equal(topVote({ 1: 0.8, 2: 0.2 }), 1);
  assert.equal(topVote({ 1: 0.79, 2: 0.21 }), undefined);
  assert.equal(evaluateTableVotes([{ ...games[0], days: [{ ...day, actual: {} }] }], tableModel).brier, null);
  assert.throws(() => evaluateTableVotes([{ boardSize: 8 }], tableModel), /板型/);
});

test('逐项替换本人一票，其他人系统未投不算弃票，缺失不能补为已知票型', () => {
  const v = position();
  const first = scoreTableAction(v, decide(v).audit, labels);
  const audit = run(v).audit;
  const second = scoreTableAction(v, audit, labels);
  assert.equal(first.hit, false);
  assert.equal(first.outcome, -1);
  assert.equal(first.exile, 1);
  assert.equal(second.hit, true);
  assert.equal(second.pivotal, true);
  assert.equal(second.outcome, 0);
  assert.equal(second.exile, null);
  assert.ok(second.brier < first.brier);
  const missing = { ...labels, actual: { 1: 5, 5: 1, 6: 1 } };
  assert.equal(scoreTableAction(v, audit, missing).outcome, undefined);
  assert.equal(scoreTableAction(v, audit, { ...missing, missed: [2] }).outcome, -1);
  for (const actual of [{}, { 1: 99 }]) {
    assert.throws(() => scoreTableAction(v, audit, { ...labels, actual }), /普通首投/);
  }
});

test('八人普通发言的系统占位保留顺位，和明确未发言使用同一编码', () => {
  const v = { ...position(), counts: standardEight };
  for (const text of ['(Agent 超时未发言)', '(Agent 异常未发言)', '（Agent 连续未响应，已熔断）',
    '系统异常未发言。', '系统超时未发言', '系统熔断未发言']) {
    const placeholder = { ...v.events[1], text };
    const as = event => tableInput({ ...v, events: v.events.with(1, event) }, 8);
    assert.deepEqual(as(placeholder), as({ ...placeholder, type: 'missedSpeech' }));
    const quoted = { ...placeholder, text: '2号提到' + text };
    assert.equal(as(quoted)[1].text, quoted.text);
    const silent = v.events.map(e => e.seat === v.selfSeat ? e : { ...e, text });
    assert.equal(tableInput({ ...v, events: silent }, 8), undefined);
  }
});
