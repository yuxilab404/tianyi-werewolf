import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { baselineDecide, createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { rankWolfMajority } from '../evaluation/wolf-majority.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const compare = createDecider({ ...twelveVersions, strategyVersion: 'offline-majority-v1', rank: rankWolfMajority });
const history = [
  '### 公开事件时间线',
  '- 第1天警长竞选报名：上警1号', '- 第1天警长竞选结果：1号当选警长',
  '- 第1天3号公开身份为猎人', '- 第4天全员弃票，无人出局',
  '### 公开死亡与放逐时间线',
  '- 第1天公布死亡：3号', '- 3号猎人选择不开枪', '- 第1天投票放逐：4号',
  '- 第2天公布死亡：5号', '- 第2天投票放逐：7号', '- 第3天公布死亡：8号',
  '- 第3天投票放逐：10号', '- 第4天公布死亡：11号', '- 第5天公布死亡：12号',
].join('\n');
const alive = [1, 2, 6, 9];
const dead = [3, 4, 5, 7, 8, 10, 11, 12];

function view(selfSeat) {
  const person = { selfSeat, role: 'WOLF', teammates: [1, 2, 4, 7].filter(s => s !== selfSeat) };
  const actions = { DAY_VOTE: alive, DAY_VOTE_ABSTAIN: [] };
  return parseTask(turn(person, '第5天白天投票', actions, { history, dead }), parseTask(opening(person)).brief).view;
}

const ballot = (play, input) => play(input).action.actionData.targetSeat;

test('只余一神一民，狼警长和同伴独立决策时按同一规则投票，覆盖全部好人投法', () => {
  const votes = play => [1, 2].map(s => ballot(play, view(s)));
  const { counts } = view(1);
  const settle = ([a, b], x, y) => resolveBallot({ alive, targets: alive, sheriffSeat: 1,
    counts, ballots: { 1: a, 2: b, 6: x, 9: y } });
  const before = votes(baselineDecide);
  assert.deepEqual(before, [6, 9]);
  assert.equal(settle(before, 2, 2).exile, 2);
  const after = votes(decide);
  assert.deepEqual(after, votes(compare));
  assert.deepEqual(after, [6, 6]);
  const choices = [...alive, null];
  for (const x of choices) for (const y of choices) assert.equal(settle(after, x, y).exile, 6);
  // 只有一席改动时，队友恰好投另一人就会倒退。
  assert.equal(settle([9, before[1]], 2, 2).exile, 9);
  assert.equal(settle([9, after[1]], 2, 2).exile, 2);
});

test('无严格多数、身份信息不齐、PK、非共同目标和发言均沿用原排序', () => {
  const source = { ...view(2), events: [] };
  const vote = targets => [{ actionType: 'DAY_VOTE', targets }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }];
  for (const change of [
    { sheriffSeat: null }, { sheriffSeat: 6 },
    { role: 'VILLAGER', privateInfo: { checks: [], teammates: [] } },
    { counts: standardEight, sheriffSeat: null, alive: [1, 2, 6, 8], options: vote([1, 2, 6, 8]),
      privateInfo: { checks: [], teammates: [1] } },
    { pk: true, round: 2, pkSeats: [6, 9], options: vote([6, 9]) },
    { options: vote([1, 2, 9]) },
    { privateInfo: { ...source.privateInfo, teammates: [1, 4] } },
    { options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 120 } },
  ]) {
    const input = { ...source, ...change };
    const { audit } = decide(input);
    assert.deepEqual(audit.selected, baselineDecide(input).audit.selected);
    assert.equal(audit.wolfMajority, undefined);
  }
});

test('两人均必然屠边时，按同一规则选择合法目标，不按声称的身份或票意猜队友是否配合', () => {
  for (const seat of [1, 2]) {
    const v = view(seat);
    v.events.push({ type: 'speech', seat: 9, day: 5, round: 1, text: '我是预言家。' });
    v.options[0].targets.reverse();
    const result = decide(v);
    assert.equal(result.action.actionData.targetSeat, 6);
    assert.equal(result.audit.roleCertainty[6].wolfFinish, true);
    assert.equal(result.audit.roleCertainty[9].wolfFinish, true);
  }
});

test('严格多数仅记为同投条件下的优势，原始分数和整桌模型可复核，投票理由不披露狼队', () => {
  const v = view(2);
  v.limits = { voteReason: 120 };
  v.events.push(...alive.map(seat => ({ type: 'speech', seat, day: 5, round: 1, text: '我先听听大家。' })));
  const tableModel = rows => Object.fromEntries(rows.map(({ seat }) =>
    [seat, Object.fromEntries(rows.map(r => [r.seat, Number(r.seat === 9)]))]));
  const config = { ...twelveVersions, tableVersion: 'synthetic-v1', tableModel };
  const { action, audit } = createDecider(config)(v);
  assert.equal(audit.tableVote.conditional[1][9], 1);
  assert.equal(audit.ballotMethod, 'wolfMajority');
  assert.deepEqual(audit.wolfMajority, { rule: 'lowest-seat', marginIfUnited: 0.5, target: 6 });
  assert.equal(audit.alternatives[0].target, 6);
  assert.equal(audit.selected.target, 6);
  assert.doesNotMatch(action.voteReason, /队友|同伴|狼队|屠边|轮序|多数|合票/);
  const bySeat = rows => rows.toSorted((a, b) => a.target - b.target);
  const baseline = createDecider({ ...config, research: false })(v);
  assert.deepEqual(bySeat(audit.alternatives), bySeat(baseline.audit.alternatives));
});

const coordinated = createDecider({ ...twelveVersions, coordinationVersion: 'shared-v1' });
const say = (seat, text) => ({ type: 'speech', day: 1, round: 1, seat, text });
function strike(selfSeat = 1) {
  return {
    role: 'WOLF', selfSeat, counts: standardTwelve, alive: twelveSeats, day: 2,
    phase: 'night', round: 1, publicHunter: true, limits: { speech: 120 },
    options: [{ actionType: 'WOLF_STRIKE', targets: twelveSeats }],
    privateInfo: { teammates: [1, 2, 3, 4].filter(s => s !== selfSeat), checks: [] },
    events: [say(5, '我是预言家，6号是金水。'), say(6, '我是守卫。'), say(7, '我是女巫。')],
  };
}

test('shared-v1 次夜按在场公开声明约定备选，不读当夜守护、隐藏发言及未来声明', () => {
  for (const seat of [1, 2]) {
    const v = strike(seat);
    const { action, audit } = coordinated(v);
    assert.equal(audit.coordinationVersion, 'shared-v1');
    assert.equal(action.actionData.targetSeat, 6);
    assert.deepEqual(audit.strikeAvoidance, { seerClaimant: 5, target: 6, claimed: 'GUARD',
      firstProposals: 0, reportedGood: true });
    assert.equal(audit.alternatives[0].target, 6);
    assert.match(action.speech, /提议刀6号/);
    assert.doesNotMatch(action.speech, /已经|同伴|守了|守住|守中/);
    v.events.push({ ...say(8, '我是预言家。'), private: true }, { ...say(9, '我是预言家。'), day: 2 });
    v.privateInfo.guards = [{ day: 2, seat: 6 }];
    assert.deepEqual(coordinated(v), { action, audit });
  }
});

test('次夜协商只计明列首提，同伴重复、缺本席或不合法均回退', () => {
  const v = strike();
  v.round = 2;
  v.events[2] = say(7, '我是守卫。');
  const proposals = [{ seat: 2, target: 7 }, { seat: 3, target: 7 }, { seat: 4, target: 6 }];
  const propose = changes => coordinated({ ...v, privateInfo: { ...v.privateInfo, selfProposal: 7, proposals, ...changes } });
  const { action, audit } = propose({});
  assert.equal(action.actionData.targetSeat, 7);
  assert.equal(audit.strikeAvoidance.firstProposals, 3);
  assert.equal(audit.alternatives[0].support, 2);
  assert.match(action.speech, /上轮提议刀6号，我不同意/);
  assert.equal(propose({ selfProposal: 6 }).action.actionData.targetSeat, 6);
  for (const changes of [
    { selfProposal: undefined }, { selfProposal: 1 }, { proposals: proposals.slice(1) },
    { proposals: [proposals[0], proposals[0], proposals[2]] },
  ]) assert.equal(propose(changes).audit.strikeAvoidance, undefined);
});

test('其他夜、在场多人认预、出局有人认守、无备选、目标不全时保留夜刀评分', () => {
  const source = strike();
  for (const changes of [
    { day: 1 }, { day: 3 }, { publicHunter: false },
    { events: [...source.events, say(9, '我是预言家。')] },
    { events: source.events.slice(0, 1) },
    { alive: twelveSeats.filter(s => s !== 6), events: [...source.events,
      { type: 'death', seat: 6, day: 1, cause: 'exile' }] },
    { options: [{ actionType: 'WOLF_STRIKE', targets: [5, 7] }] },
  ]) {
    const v = { ...source, ...changes };
    const { audit } = coordinated(v);
    assert.equal(audit.strikeAvoidance, undefined);
    assert.equal(audit.alternatives[0].score, Math.max(...audit.alternatives.map(c => c.score)));
  }
});

test('次夜避守不采用已作废或仅作举例的跳预言家声明', () => {
  for (const text of ['我是预言家。刚才那句作废。', '这只是举例。我是预言家。']) {
    const v = strike();
    v.events[0] = say(5, text);
    assert.equal(coordinated(v).audit.strikeAvoidance, undefined);
  }
});
