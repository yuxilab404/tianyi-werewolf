import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { scorePoints } from '../evaluation/scoring.mjs';
import { compareRecords } from '../evaluation/compare.mjs';

function turn(changes = {}) {
  return {
    selfSeat: 1, day: 1, round: 1, phase: 'day', role: 'VILLAGER', alive: twelveSeats,
    counts: standardTwelve, privateInfo: { teammates: [], checks: [] }, events: [],
    options: [{ actionType: 'DAY_VOTE', targets: twelveSeats }], ...changes,
  };
}

const roles = { 9: 'WOLF', 10: 'GUARD', 11: 'WOLF', 12: 'WHITE_WOLF_KING' };
const replay = {
  action: { actionType: 'DAY_VOTE', actionData: { targetSeat: 9 } },
  audit: { wolfProbabilities: { 9: 1, 10: 0, 11: 1, 12: 0.125 }, votePredictions: { 10: 12 } },
};
const score = (view, labels = { roles }) => scorePoints([{ view, replay }], labels);
const reveal = (seat, role) => ({ type: 'reveal', seat, role, day: 1 });
const vote = (target, round = 1) => ({ day: 1, round, seat: 10, target });

test('守卫和白狼王按真实阵营计分，白狼王被低估计入漏狼和 Brier 分数', () => {
  assert.deepEqual(score(turn()).roles, {
    eligible: 11, verified: 4, scored: 4, hits: 3, accuracy: 3 / 4,
    coverage: 1, labelCoverage: 4 / 11, brier: (1 - 0.125) ** 2 / 4, confidentMissedWolves: 1,
  });
  const events = [reveal(12, 'WHITE_WOLF_KING'), reveal(10, 'GUARD')];
  const revealed = score(turn({ events })).roles;
  assert.equal(revealed.eligible, 9);
  assert.equal(revealed.verified, 2);
  assert.equal(revealed.hits, 2);
  assert.equal(revealed.brier, 0);
  const hidden = events.map(e => ({ ...e, private: true }));
  assert.deepEqual(score(turn({ events: hidden })), score(turn()));
  const guard = turn({ role: 'GUARD', phase: 'night', events: [reveal(12, 'WHITE_WOLF_KING')],
    options: [{ actionType: 'GUARD_PASS', targets: [] }] });
  assert.equal(score(guard).roles.eligible, 11);
  assert.equal(score({ ...guard, day: 2 }).roles.eligible, 10);
});

test('三狼已明示时仍有一狼待找，白狼王和普通狼都排除已知同伴', () => {
  const events = [2, 9, 11].map(seat => reveal(seat, 'WOLF'));
  assert.equal(score(turn({ events })).roles.eligible, 8);
  assert.equal(score(turn({ events: [...events, reveal(12, 'WHITE_WOLF_KING')] })).roles.eligible, 0);
  const allies = { teammates: [2, 9, 11], checks: [] };
  for (const role of ['WOLF', 'WHITE_WOLF_KING']) {
    assert.equal(score(turn({ role, privateInfo: allies })).roles.eligible, 0);
  }
  const seer = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 12, wolf: true }] } };
  assert.equal(score(turn({ ...seer, events })).roles.eligible, 0);
  assert.equal(score(turn({ ...seer, events, phase: 'night',
    options: [{ actionType: 'SEER_CHECK', targets: [12] }] })).roles.eligible, 11);
});

test('警长票、系统未投票和放逐票共用日期和席位时，只有放逐票参与命中率', () => {
  const election = { ...vote(1), type: 'sheriffVote' };
  const missed = { ...vote(null), type: 'missedVote', outcome: 'timeout' };
  const sheriff = { ...vote(1), sheriff: true };
  const exile = { ...vote(12), type: 'vote' };
  const view = turn({ events: [election] });
  const labels = { roles, votes: [election, sheriff, missed, exile], voteConflicts: [election] };
  const result = score(view, labels);
  assert.equal(result.votes.eligible, 11);
  assert.equal(result.votes.verified, 1);
  assert.equal(result.votes.hits, 1);
  const electionTurn = turn({ options: [{ actionType: 'SHERIFF_VOTE', targets: [1, 2] }] });
  assert.equal(score(electionTurn, labels).votes.eligible, 0);
  const rows = [
    { session: 'sample', kind: 'vote', type: 'turn', at: 1, view, ...replay },
    { session: 'sample', kind: 'final', type: 'settlement', gameId: 'twelve', audit: labels },
  ];
  const summary = compareRecords(rows, { decideFn: () => replay }).all;
  assert.deepEqual(summary.current, result);
  assert.equal(summary.conflicts.votes, 0);
});

test('兼容没有票型类型的旧记录和四狼合并标注的历史样本', () => {
  const { WHITE_WOLF_KING, ...combined } = standardTwelve;
  combined.WOLF += WHITE_WOLF_KING;
  const old = score(turn({ counts: combined }), { roles: { 10: 'GUARD', 12: 'WOLF' }, votes: [vote(12)] });
  assert.equal(old.roles.verified, 2);
  assert.equal(old.votes.hits, 1);
  const eight = turn({ counts: standardEight, alive: twelveSeats.slice(0, 8) });
  const oldEight = score(eight, { roles: { 4: 'WOLF', 5: 'GUARD', 7: 'WHITE_WOLF_KING' } });
  assert.equal(oldEight.roles.verified, 1);
  assert.equal(oldEight.roles.eligible, 7);
});
