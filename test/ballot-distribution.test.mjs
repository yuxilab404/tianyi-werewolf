import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eightSeats, standardEight } from '../core/board.mjs';
import { analyzeBallot, resolveBallot } from '../core/consequences.mjs';
import { createBallotProjector, weightedConsequences } from '../core/ballot-distribution.mjs';

const project = createBallotProjector();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} 与 ${b} 不符`);
const vote = (seat, target) => ({ type: 'vote', seat, target, day: 2, round: 1 });
const key = leaders => leaders.toSorted().join(',');

function table(alive = [1, 2, 3], abstain = true) {
  const options = [{ actionType: 'DAY_VOTE', targets: [...alive] }];
  if (abstain) options.push({ actionType: 'DAY_VOTE_ABSTAIN', targets: [] });
  return { counts: { ...standardEight }, alive, role: 'VILLAGER', selfSeat: alive[0],
    day: 2, phase: 'day', round: 1, pk: false, pkSeats: [], events: [], options };
}

function compare(view, forecast) {
  const { alive, selfSeat, events } = view;
  const targets = view.options[0].targets;
  const abstain = view.options.length === 2;
  const choices = abstain ? [...targets, null] : targets;
  const cast = Object.fromEntries(events.map(e => [e.seat, e.target]));
  const unknown = alive.filter(s => s !== selfSeat && !Object.hasOwn(cast, s));
  const distribution = project(view, forecast, { assumed: cast });
  assert.deepEqual(distribution.assumed, cast);
  assert.deepEqual(distribution.unknown, unknown);
  assert.deepEqual([...distribution.results.keys()], choices);
  const uniform = project(view, {}, { assumed: cast });
  const baseline = analyzeBallot(view, {}, targets);
  for (const own of choices) {
    const actual = distribution.results.get(own);
    const even = uniform.results.get(own);
    const ref = baseline.get(own);
    const expected = {}, exile = {}, other = {}, ties = {};
    const ballots = { ...cast, [selfSeat]: own };
    function walk(i, mass) {
      if (i < unknown.length) {
        const seat = unknown[i];
        const row = forecast.probabilities[seat];
        for (const target of choices) {
          ballots[seat] = target;
          const p = target === null ? 1 / choices.length : row[target] * targets.length / choices.length;
          walk(i + 1, mass * (0.99 * p + 0.01 / choices.length));
        }
        return;
      }
      const result = resolveBallot({ alive, targets, ballots, abstain });
      const name = key(result.leaders);
      expected[name] = (expected[name] ?? 0) + mass;
      if (result.kind === 'exile') exile[result.exile] = (exile[result.exile] ?? 0) + mass;
      else ties[result.kind] = (ties[result.kind] ?? 0) + mass;
      const before = resolveBallot({ alive, targets, ballots: { ...ballots, [selfSeat]: null } });
      if (before.kind === 'exile') other[before.exile] = (other[before.exile] ?? 0) + mass;
    }
    walk(0, 1);
    near(actual.total, 1);
    near(actual.outcomes.reduce((n, o) => n + o.probability, 0), 1);
    assert.equal(actual.outcomes.length, Object.keys(expected).length);
    for (const o of actual.outcomes) near(o.probability, expected[key(o.leaders)]);
    for (const s of targets) {
      near(actual.exile[s] ?? 0, exile[s] ?? 0);
      near(distribution.withoutOwnExile[s] ?? 0, other[s] ?? 0);
      near(even.exile[s] ?? 0, (ref.branches.exile[s] ?? 0) / ref.branches.total);
      near(uniform.withoutOwnExile[s] ?? 0, (ref.withoutOwnExile[s] ?? 0) / ref.branches.total);
    }
    for (const name of ['noVotes', 'pk', 'repeatTie', 'allTied']) {
      near(actual[name], ties[name] ?? 0);
      near(even[name], ref.branches[name] / ref.branches.total);
    }
  }
}

test('逐人穷举与合并状态同解，均匀分布复现等权计数', () => {
  let seed = 126;
  const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
  for (let j = 0; j < 36; j++) {
    const alive = eightSeats.map(s => [random(), s]).sort((a, b) => a[0] - b[0])
      .slice(0, 3 + j % 3).map(([, s]) => s);
    const view = table(alive, j % 2 === 0);
    const choices = j % 2 === 0 ? [...alive, null] : alive;
    const probabilities = {};
    for (const seat of alive) {
      const values = alive.map(() => random());
      const total = values.reduce((a, b) => a + b);
      probabilities[seat] = Object.fromEntries(alive.map((s, i) => [s, values[i] / total]));
      if (seat !== view.selfSeat && random() < 0.18) {
        view.events.push(vote(seat, choices[Math.floor(random() * choices.length)]));
      }
    }
    compare(view, { probabilities });
  }
});

test('预测不锁票，条件推演单独传入假设，保留弃票、自票、平票与全票并列', () => {
  const view = table();
  const forecast = { predictions: { 2: 2 }, probabilities: { 2: { 2: 1 } } };
  const r = project(view, forecast);
  assert.deepEqual(r.assumed, {});
  assert.deepEqual(r.unknown, [2, 3]);
  near(r.distributions[2][1].probability, 0.745);
  near(r.distributions[2][3].probability, 0.25);
  near(r.distributions[2][0].probability, 0.0025);
  assert.ok(r.results.get(null).noVotes > 0);
  assert.ok(r.results.get(1).allTied > 0);
  assert.ok(r.results.get(2).pk > 0);
  assert.equal(r.results.get(2).repeatTie, 0);
  const explicit = project(view, forecast, { uniformMix: 0.1, abstainRate: 0 });
  near(explicit.distributions[2][3].probability, 0.025);
  view.events = [vote(2, 3), { ...vote(3, 3), day: 1 }, { ...vote(3, 3), round: 2 }];
  assert.deepEqual(project(view, forecast), r);
  assert.deepEqual(project(view, forecast, { assumed: { 2: 3 } }), project(view, {}, { assumed: { 2: 3 } }));
  view.events.push(vote(3, 2));
  assert.deepEqual(project(view, forecast), r);
  const known = project(view, forecast, { assumed: { 2: 3, 3: 2 } });
  assert.deepEqual(known.unknown, []);
  assert.equal(known.results.get(1).allTied, 1);
  assert.equal(known.results.get(3).exile[3], 1);
  assert.deepEqual(known.results.get(null).mode, [2, 3]);
  assert.equal(weightedConsequences(known, 2).branches.exile[2], 1);
  assert.throws(() => weightedConsequences(known, 4));
});

test('拒绝错误人数、身份、轮次、票权、选项和假设投法', () => {
  const v = table();
  const invalid = [
    { counts: { ...standardEight, VILLAGER: 7 } }, { counts: { ...standardEight, WOLF: 3, VILLAGER: 2 } },
    { counts: undefined }, { role: ['WOLF'] }, { role: 'OTHER' }, { round: 2 }, { pk: true }, { pkSeats: [2, 3] },
    { phase: 'night' }, { day: 0 }, { alive: [1, 1, 3] }, { alive: [1, 2, 12] }, { selfSeat: 4 },
    { voters: [1, 2] }, { voteWeights: { 2: 1.5 } }, { options: [] }, { options: [v.options[1]] },
    { options: [v.options[0], v.options[0]] }, { options: [...v.options, v.options[1]] },
    { options: [{ ...v.options[0], targets: [2, 3] }] }, { options: [{ ...v.options[0], targets: [1, 1, 3] }] },
    { options: [v.options[0], { ...v.options[1], targets: [2] }] },
  ];
  for (const change of invalid) assert.throws(() => project({ ...v, ...change }));
  for (const assumed of [null, [], { 2: 5 }, { 4: 1 }, { 1: 3 }, { 2: undefined }, { '02': 1 }]) {
    assert.throws(() => project(v, {}, { assumed }));
  }
  assert.throws(() => project(table([1, 2, 3], false), {}, { assumed: { 2: null } }));
});

test('拒绝非法概率和过期预测，指定席与本席的错误分布也会被拒绝', () => {
  const v = { ...table(), events: [vote(2, null)] };
  for (const probabilities of [null, [], { 4: { 2: 1 } }, { 3: {} }, { 3: { 1: NaN } },
    { 2: { 3: Infinity } }, { 1: { 1: 0.7 } }, { 3: { 4: 1 } }, { 3: { '01': 1 } },
    { 3: { 1: 1.1, 2: -0.1 } }, { 3: { 3: '1' } }, { 3: { 1: 0.3, 2: 0.5 } }]) {
    assert.throws(() => project(v, { probabilities }, { assumed: { 2: null } }));
  }
  for (const stale of [{ day: 1 }, { round: 2 }, { pk: true }, { boardSize: 12 }]) {
    assert.throws(() => project(v, stale));
  }
  for (const config of [{ uniformMix: 0 }, { uniformMix: 2 }, { abstainRate: -1 }, { abstainRate: NaN }]) {
    assert.throws(() => project(v, {}, config));
  }
  assert.throws(() => project(table([1, 2, 3], false), {}, { abstainRate: 0.1 }));
});

test('满场归并 6435 个状态，同一计算器跨局调用不复用上局结算或污染输入', () => {
  const full = table([...eightSeats]);
  const saved = structuredClone(full);
  let calls = 0;
  const run = createBallotProjector(contract => {
    calls++;
    return resolveBallot(contract);
  });
  const first = run(full);
  assert.equal(first.states, 6435);
  for (const result of first.results.values()) near(result.total, 1);
  assert.deepEqual(full, saved);
  calls = 0;
  const previous = run(table());
  const count = calls;
  previous.results.get(1).exile[1] = 100;
  calls = 0;
  assert.deepEqual(run(table()), project(table()));
  assert.equal(calls, count);
});
