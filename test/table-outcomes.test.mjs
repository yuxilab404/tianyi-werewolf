import test from 'node:test';
import assert from 'node:assert/strict';
import { ballotWeight, resolveBallot } from '../core/consequences.mjs';
import { standardTwelve } from '../core/board.mjs';
import { tableOutcomes } from '../core/table-outcomes.mjs';

function countOutcome(result, seats) {
  const exile = Object.fromEntries(seats.map(seat => [seat, 0]));
  if (result.kind === 'exile') exile[result.exile] = 1;
  return { exile, noExile: result.kind === 'exile' ? 0 : 1 };
}

function exhaustive(scope, distributions) {
  const { alive, selfSeat, sheriffSeat, abstain, counts } = scope;
  const others = alive.filter(seat => seat !== selfSeat);
  const choices = abstain ? [...alive, null] : alive;
  const without = Object.fromEntries(alive.map(seat => [seat, 0]));
  const withVote = Object.fromEntries(alive.map(seat => [seat, Object.fromEntries(alive.map(s => [s, 0]))]));
  let noExile = 0;
  let total = 0;
  const ballots = {};

  function visit(index, mass) {
    if (index < others.length) {
      const actor = others[index];
      for (let j = 0; j < choices.length; j++) {
        const probability = distributions[actor][j];
        if (!probability) continue;
        ballots[actor] = choices[j];
        visit(index + 1, mass * probability);
      }
      return;
    }
    total += mass;
    const base = resolveBallot({
      alive, targets: alive, ballots: { ...ballots }, missed: [selfSeat], sheriffSeat,
      abstain, counts,
    });
    const baseOutcome = countOutcome(base, alive);
    noExile += mass * baseOutcome.noExile;
    for (const seat of alive) without[seat] += mass * baseOutcome.exile[seat];

    for (const target of alive) {
      const result = resolveBallot({
        alive, targets: alive, ballots: { ...ballots, [selfSeat]: target }, sheriffSeat,
        abstain, counts,
      });
      const outcome = countOutcome(result, alive);
      withVote[target][target] += mass * outcome.exile[target];
      for (const other of alive) {
        if (other !== target) withVote[target][other] += mass * outcome.exile[other];
      }
    }
  }
  visit(0, 1);
  return { total, without: { exile: without, noExile }, withVote };
}

function assertClose(actual, expected, message = '') {
  assert.ok(Math.abs(actual - expected) < 2e-10, `${message}: ${actual} != ${expected}`);
}

function assertOutcomes(scope, distributions) {
  const actual = tableOutcomes(scope, distributions);
  const expected = exhaustive(scope, distributions);
  assertClose(expected.total, 1, 'oracle mass');
  for (const seat of scope.alive) {
    assertClose(actual.without.exile[seat], expected.without.exile[seat], `without exile ${seat}`);
    assertClose(actual.without.noExile, expected.without.noExile, 'without noExile');
    for (const target of scope.alive) {
      assertClose(actual.withVote[target].exile[seat], expected.withVote[target][seat], `vote ${target} exile ${seat}`);
      assertClose(actual.withVote[target].noExile,
        1 - Object.values(expected.withVote[target]).reduce((sum, p) => sum + p, 0), `vote ${target} noExile`);
    }
  }
}

test('穷举 2 至 6 人、非连续席位、警徽与弃票组合', () => {
  const pool = [1, 3, 5, 8, 10, 12];
  for (let n = 2; n <= 6; n++) {
    const alive = pool.slice(0, n);
    const selfSeat = alive[(n + 1) % n];
    const badge = n % 2 ? alive[0] : alive[n - 1];
    for (const sheriffSeat of [null, badge]) for (const abstain of [false, true]) {
      const choices = abstain ? n + 1 : n;
      const distributions = {};
      for (const actor of alive.filter(seat => seat !== selfSeat)) {
        const row = Array(choices).fill(0);
        const first = (actor + n) % choices;
        const second = (first + 1) % choices;
        row[first] = 0.27;
        row[second] = 0.73;
        distributions[actor] = row;
      }
      assertOutcomes({ alive, selfSeat, sheriffSeat, abstain, counts: standardTwelve }, distributions);
    }
  }
});

test('零概率、警徽席号与平局和 PK 未决均按裁判结算', () => {
  const alive = [2, 6, 9, 12];
  const distributions = {
    2: [1, 0, 0, 0, 0],
    9: [0, 0, 1, 0, 0],
    12: [0, 0, 0, 0, 1],
  };
  assertOutcomes({ alive, selfSeat: 6, sheriffSeat: 2, abstain: true, counts: standardTwelve }, distributions);

  const tie = resolveBallot({
    alive: [1, 3, 8], targets: [1, 3, 8], ballots: { 1: 1, 3: 3, 8: 8 },
    missed: [], sheriffSeat: null, counts: standardTwelve,
  });
  assert.equal(tie.kind, 'allTied');
  const partialTie = resolveBallot({
    alive: [1, 3, 8, 12], targets: [1, 3, 8, 12], ballots: { 1: 1, 3: 1, 8: 3, 12: 3 },
    sheriffSeat: null, counts: standardTwelve,
  });
  assert.equal(partialTie.kind, 'pk');
  assert.deepEqual(partialTie.leaders, [1, 3]);
  assert.equal(Object.hasOwn(partialTie, 'exile'), false);
  const pending = resolveBallot({
    alive: [1, 3, 8, 12], targets: [1, 3, 8, 12], ballots: { 1: 1, 3: 3, 8: 8 },
    sheriffSeat: null, counts: standardTwelve,
  });
  assert.equal(pending.kind, 'pending');
  assert.deepEqual(pending.unknown, [12]);
  const pk = resolveBallot({
    alive: [1, 3, 8, 12], targets: [1, 3], ballots: { 8: 1, 12: 3 },
    pk: true, sheriffSeat: null, counts: standardTwelve,
  });
  assert.equal(pk.kind, 'repeatTie');
  assert.equal(Object.hasOwn(pk, 'exile'), false);
});

test('容差边界正确区分合法和越界概率质量', () => {
  const scope = { alive: [1, 4], selfSeat: 1, sheriffSeat: null, abstain: false };
  assert.doesNotThrow(() => tableOutcomes(scope, { 4: [0.5, 0.50000000005] }));
  assert.throws(() => tableOutcomes(scope, { 4: [0.5, 0.5000000002] }), /INVALID_BALLOT_DISTRIBUTION/);
});

test('拒绝恶意票权、席位、形状和概率输入', () => {
  const validScope = { alive: [1, 4, 9], selfSeat: 1, sheriffSeat: null, abstain: true };
  const valid = { 4: [1, 0, 0, 0], 9: [0, 1, 0, 0] };
  for (const scope of [
    { ...validScope, alive: [1] },
    { ...validScope, alive: [1, 4, 4] },
    { ...validScope, alive: [1, 4, 13] },
    { ...validScope, selfSeat: 7 },
    { ...validScope, sheriffSeat: 7 },
    { ...validScope, abstain: 1 },
  ]) assert.throws(() => tableOutcomes(scope, valid));
  for (const distributions of [
    null, {}, { 4: [1, 0, 0, 0] }, { 4: [1, 0], 9: [0, 1, 0, 0] },
    { 4: [1.01, 0, 0, 0], 9: [0, 1, 0, 0] },
    { 4: [NaN, 0, 0, 0], 9: [0, 1, 0, 0] },
    { 4: [Infinity, 0, 0, 0], 9: [0, 1, 0, 0] },
    { 4: [0.2, 0.2, 0.2, 0.2], 9: [0, 1, 0, 0] },
  ]) assert.throws(() => tableOutcomes(validScope, distributions));
});

test('测试 oracle 的警徽半票边界与项目票权来源一致', () => {
  assert.equal(ballotWeight(6, 6), 1.5);
  assert.equal(ballotWeight(6, null), 1);
});
