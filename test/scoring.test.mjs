import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/engine.mjs';
import { replayPoints, scorePoints } from '../evaluation/scoring.mjs';

const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const counts = { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 };
const turn = (overrides = {}) => ({
  selfSeat: 1, role: 'VILLAGER', counts, day: 1, phase: 'day', round: 1, pk: false,
  pkSeats: [], lastWordNight: false, alive: seats, events: [],
  privateInfo: { teammates: [], checks: [], victim: null, proposal: null },
  options: [{ actionType: 'DAY_VOTE', targets: seats }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
  limits: { voteReason: 210 }, prior: [], ...overrides,
});

const speech = (seat, text) => ({ type: 'speech', day: 1, round: 1, seat, text });
const ballot = (seat, target, round = 1) => ({ type: 'vote', day: 1, round, seat, target });

function history() {
  const first = turn({ options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 },
    events: [speech(2, '我投3号。')] });
  const second = turn({ events: [...first.events, speech(3, '我投2号。')] });
  const prior = [];
  const records = [first, second].map((view, i) => {
    const { action, audit } = decide({ ...view, prior });
    prior.push({ day: view.day, action, audit });
    return { kind: `1-day-1-${i}`, type: 'turn', view, action, audit };
  });
  return [{ type: 'brief', kind: 'brief', brief: { selfSeat: 1, role: 'VILLAGER' } }, ...records,
    { type: 'settlement', kind: 'POSTGAME_REVIEW_SPEAK-1', audit: { winner: 'GOOD', roles: { 2: 'WOLF' } } }];
}

test('复算保持历史本席视图，未来票型和结算变化不影响先前决定', () => {
  const records = history();
  const points = replayPoints(records);
  assert.equal(points.length, 2);
  assert.deepEqual(points.map(point => point.replay), points.map(point => point.original));
  assert.deepEqual(points[0].view.prior, []);
  assert.deepEqual(points[1].view.prior, [{ day: 1, round: 1, ...points[0].original }]);

  const altered = structuredClone(records);
  altered[2].view.events.push(ballot(4, 5));
  altered[3].audit = { winner: 'WOLF', roles: { 2: 'VILLAGER' } };
  assert.deepEqual(replayPoints(altered)[0], points[0]);
  assert.deepEqual(replayPoints(records), points);
});

test('替换算法收到同一决策点，先前替换动作或修改输入不进入下一轮', () => {
  const records = history();
  const reference = replayPoints(records);
  const captured = [];
  const replacement = replayPoints(records, view => {
    captured.push(structuredClone(view));
    view.events.length = 0;
    view.prior.length = 0;
    return { action: { actionType: 'DAY_VOTE_ABSTAIN', actionData: {} },
      audit: { strategyVersion: 'synthetic-v2', votePredictions: { 2: 5 } } };
  });
  assert.deepEqual(captured, reference.map(p => p.view));
  assert.deepEqual(replacement.map(p => p.view), captured);
  assert.deepEqual(replacement.map(p => p.original), reference.map(p => p.original));
  assert.equal(replacement[1].replay.audit.strategyVersion, 'synthetic-v2');
  assert.deepEqual(replayPoints(records), reference);
});

test('只用独立标签评分当前未发生的他人投票和未知身份，区分弃票及缺失', () => {
  const view = turn({ role: 'SEER', alive: [1, 2, 3, 5, 6, 7, 8],
    events: [ballot(2, 5), { type: 'death', seat: 4, day: 1, phase: 'night', cause: 'night' },
      { type: 'reveal', seat: 4, day: 1, role: 'HUNTER' }],
    privateInfo: { teammates: [], checks: [{ day: 1, seat: 3, wolf: false }], victim: null, proposal: null } });
  const record = { type: 'turn', kind: 'vote', view, action: {}, audit: {} };
  const points = replayPoints([record], () => ({ action: {}, audit: {
    votePredictions: { 1: 5, 2: 5, 3: 5, 5: null, 6: 7, 8: 5 },
    wolfProbabilities: { 1: 0, 2: 0.1, 3: 0, 4: 0, 5: 0.3, 7: 0.8 },
  } }));
  const labels = { roles: { 1: 'SEER', 2: 'WOLF', 3: 'VILLAGER', 4: 'HUNTER', 5: 'VILLAGER', 6: 'WOLF', 7: null },
    votes: [ballot(1, 5), ballot(2, 5), ballot(3, 5), ballot(5, null), ballot(6, 8), ballot(7, null),
      ballot(8, undefined), ballot(8, 5, 2), { day: 2, round: 1, seat: 8, target: 5 }] };
  const before = structuredClone(points);
  const score = scorePoints(points, labels);
  assert.deepEqual(score.votes, { eligible: 6, verified: 5, scored: 4, hits: 3,
    coverage: 4 / 5, accuracy: 3 / 4, labelCoverage: 5 / 6 });
  const clean = structuredClone(points);
  clean[0].view.events.shift();
  assert.deepEqual(scorePoints(clean, labels), score);
  assert.deepEqual(score.roles, { eligible: 5, verified: 3, scored: 2, hits: 1,
    coverage: 2 / 3, accuracy: 1 / 2, labelCoverage: 3 / 5,
    brier: ((1 - 0.1) ** 2 + (0 - 0.3) ** 2) / 2, confidentMissedWolves: 1 });
  assert.deepEqual(points, before);
  assert.deepEqual(labels.roles, { 1: 'SEER', 2: 'WOLF', 3: 'VILLAGER', 4: 'HUNTER', 5: 'VILLAGER', 6: 'WOLF', 7: null });
  const unknown = scorePoints(points, {});
  assert.equal(unknown.roles.verified, 0);
  assert.equal(unknown.roles.brier, null);
  assert.equal(unknown.votes.verified, 0);
  assert.equal(unknown.votes.accuracy, null);
});

test('复投只评分第二轮合法未投票玩家，狼队已知所有阵营', () => {
  const view = turn({ role: 'WOLF', round: 2, pk: true, pkSeats: [5, 6],
    privateInfo: { teammates: [3], checks: [], victim: null, proposal: null },
    events: [ballot(2, 5), ballot(3, 6), ballot(4, 5, 2)],
    options: [{ actionType: 'DAY_VOTE', targets: [5, 6] }] });
  const predictions = { 2: 6, 3: 5, 4: 5, 5: 6 };
  const points = [{ view, replay: { audit: { votePredictions: predictions, wolfProbabilities: { 2: 0, 3: 1 } } } }];
  const score = scorePoints(points, { roles: { 2: 'VILLAGER', 3: 'WOLF' },
    votes: [ballot(2, 5), ballot(3, 6), ballot(2, 6, 2), ballot(3, 6, 2), ballot(4, 5, 2), ballot(5, 6, 2)] });
  assert.deepEqual(score.votes, { eligible: 4, verified: 2, scored: 2, hits: 1,
    coverage: 1, accuracy: 0.5, labelCoverage: 0.5 });
  assert.equal(score.roles.eligible, 0);
  assert.equal(score.roles.brier, null);
});

test('计分排除本席已知身份时，当前查验、他人私有字段和未来轮次仍未知', () => {
  const roleAfter = { type: 'reveal', day: 1, round: 2, seat: 7, role: 'HUNTER' };
  const vote = turn({ events: [roleAfter],
    privateInfo: { teammates: [3], checks: [{ day: 1, seat: 4, wolf: false }] } });
  const night = turn({ role: 'SEER', phase: 'night',
    options: [{ actionType: 'SEER_CHECK', targets: [4] }],
    privateInfo: { teammates: [], checks: [{ day: 1, seat: 4, wolf: false }] } });
  for (const view of [vote, night]) {
    const points = [{ view, replay: { audit: { wolfProbabilities: { 4: .4, 7: .5 } } } }];
    const result = scorePoints(points, { roles: { 4: 'VILLAGER', 7: 'HUNTER' } });
    assert.equal(result.roles.eligible, 7);
    assert.equal(result.roles.verified, 2);
  }
});
