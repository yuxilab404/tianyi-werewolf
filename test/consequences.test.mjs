import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCandidates, enumerateCandidates, rankCandidates } from '../core/candidates.mjs';
import { resolveBallot, analyzeBallot } from '../core/consequences.mjs';
import { play } from '../evaluation/referee.mjs';
import { decide } from '../core/engine.mjs';

const alive = [1, 2, 3, 4];
const option = (actionType, targets = []) => ({ actionType, targets });
const cast = (seat, target, round = 1, day = 1) => ({ type: 'vote', seat, target, round, day });
function vote(targets = alive, { abstain = true, ...overrides } = {}) {
  const options = [option('DAY_VOTE', targets)];
  if (abstain) options.push(option('DAY_VOTE_ABSTAIN'));
  return { alive, day: 2, selfSeat: 1, role: 'VILLAGER', events: [], options, ...overrides };
}

test('票未齐、全弃、全员同票、首轮部分同票与 PK 再平分别处理', () => {
  const settle = ballots => resolveBallot({ alive, targets: alive, ballots });
  const partial = settle({ 1: 2, 2: 1, 3: null });
  assert.equal(partial.kind, 'pending');
  assert.deepEqual(partial.unknown, [4]);
  assert.equal(settle({ 1: null, 2: null, 3: null, 4: null }).kind, 'noVotes');
  assert.equal(settle({ 1: 2, 2: 3, 3: 4, 4: 1 }).kind, 'allTied');
  const first = settle({ 1: 2, 2: 2, 3: 4, 4: 4 });
  assert.equal(first.kind, 'pk');
  assert.deepEqual(first.leaders, [2, 4]);
  assert.deepEqual(first.nextVoters, [1, 3]);
  const revote = ballots => resolveBallot({ alive, targets: first.leaders, pk: true, ballots });
  assert.equal(revote({ 1: 4, 3: 2 }).kind, 'repeatTie');
  assert.equal(revote({ 1: null, 3: null }).kind, 'noVotes');
  assert.equal(revote({ 1: null, 3: 2 }).exile, 2);
  assert.throws(() => revote({ 2: 4 }), /投票权/);
  assert.throws(() => revote({ 1: 3 }), /目标/);
});

test('实投、假设和未定分列，复投排除台上、历史轮及未来票', () => {
  const targets = [2, 4];
  const state = vote(targets, { pk: true, round: 2, alive: [...alive, 6, 7],
    events: [cast(1, 2), cast(3, 4, 1, 2), cast(3, null, 2, 2), cast(7, 2, 1, 3)] });
  const projected = analyzeBallot(state, { 6: 4 }, targets).get(2);
  assert.deepEqual(projected.cast, { 3: null });
  assert.deepEqual(projected.assumed, { 6: 4 });
  assert.deepEqual(projected.unknown, [7]);
  assert.deepEqual(projected.branches, { total: 3, exile: { 2: 1, 4: 1 }, pk: 0,
    allTied: 0, noVotes: 0, repeatTie: 1 });
  assert.throws(() => analyzeBallot(state, { 2: 4 }, targets), /投票权/);
  assert.throws(() => analyzeBallot({ ...state, events: [cast(1, 4, 2, 2)] }, {}, targets), /本席/);
});

// 逐个座位逐张投票，对照按票数分组的实现。独立判断最高票与后续轮次。
function brute(view, choices, known, own) {
  const voters = view.alive.filter(s => !view.pk || !choices.includes(s));
  const result = { total: 0, exile: {}, pk: 0, allTied: 0, noVotes: 0, repeatTie: 0 };
  function visit(votes) {
    if (votes.length < voters.length) {
      const actor = voters[votes.length];
      const moves = actor === view.selfSeat ? [own] : Object.hasOwn(known, actor) ? [known[actor]] : choices;
      for (const move of moves) visit([...votes, move]);
      return;
    }
    result.total++;
    const counts = new Map();
    for (const s of votes) if (s !== null) counts.set(s, (counts.get(s) ?? 0) + 1);
    const sorted = [...counts].sort((a, b) => b[1] - a[1]);
    if (!sorted.length) result.noVotes++;
    else if (sorted[0][1] !== sorted[1]?.[1]) {
      const s = sorted[0][0];
      result.exile[s] = (result.exile[s] ?? 0) + 1;
    } else if (view.pk) result.repeatTie++;
    else if (sorted.length === voters.length) result.allTied++;
    else result.pk++;
  }
  visit([]);
  return result;
}

test('穷举小局对照每个候选的所有未定票分支，保留自票与弃票契约', () => {
  for (const seats of [[1, 3, 6], [1, 2, 3, 6], [1, 2, 3, 6, 7]]) {
    for (const pk of [false, true]) for (const abstain of [false, true]) {
      const targets = pk ? [3, 6] : seats;
      const choices = abstain ? [...targets, null] : targets;
      const state = vote(targets, { alive: seats, pk, abstain });
      const other = seats.find(s => s !== 1 && (!pk || !targets.includes(s)));
      for (const known of [{}, ...(other ? [{ [other]: 3 }] : [])]) {
        const analysis = analyzeBallot(state, known, targets);
        assert.deepEqual(enumerateCandidates(state, targets).map(c => c.target), choices);
        assert.deepEqual([...analysis.keys()], choices);
        for (const own of choices) {
          const result = analysis.get(own);
          assert.deepEqual(result.branches, brute(state, choices, known, own));
          assert.deepEqual(result.withoutOwnExile, brute(state, choices, known, null).exile);
        }
      }
    }
  }
});

test('八人满场七张未知票精确计数，替换估值不能覆盖合法动作或后果', () => {
  const seats = [1, 2, 3, 4, 5, 6, 7, 8];
  const state = vote(seats, { alive: seats });
  const estimates = Object.fromEntries(seats.map(s => [s, { wolf: 0.3, goodFinish: 0, wolfFinish: 0 }]));
  const before = structuredClone(state);
  const candidates = evaluateCandidates(state, {}, estimates, seats, (candidate, view, predictions, stats, result) => {
    view.alive.pop();
    result.branches.total = 0;
    return { score: candidate.target === 1 ? 10 : 0, target: 99 };
  });
  assert.deepEqual(before, state);
  const chosen = rankCandidates(candidates, state)[0];
  assert.equal(chosen.target, 1);
  const { total, allTied, noVotes, exile, pk } = chosen.consequences.branches;
  assert.equal(total, 9 ** 7);
  assert.equal(allTied, 5040);
  assert.equal(noVotes, 0);
  assert.equal(Object.values(exile).reduce((a, b) => a + b) + allTied + pk, total);
  assert.throws(() => evaluateCandidates(vote(), {}, estimates, alive, () => NaN), /估值/);
});

test('声明弃票、已弃票与未表态分别计算，当轮没有弃票选项就不增补', () => {
  const state = vote(alive, { events: [cast(2, null, 1, 2)] });
  const result = analyzeBallot(state, { 3: null }, alive).get(null);
  assert.deepEqual(result.unknown, [4]);
  assert.deepEqual(result.cast, { 2: null });
  assert.deepEqual(result.assumed, { 3: null });
  assert.equal(result.branches.total, 5);
  assert.equal(result.branches.noVotes, 1);
  assert.throws(() => analyzeBallot(vote(alive, { abstain: false }), { 3: null }, alive), /目标/);
  assert.throws(() => analyzeBallot(state, { 2: 4 }, alive), /实投/);
  assert.throws(() => analyzeBallot(vote([2, 3]), {}, alive), /契约/);
});

test('只把所有合法世界都直接触发胜负的出局计入条件终局，平票与接近一的估计除外', () => {
  const targets = [1, 2, 3];
  const state = vote(targets, { alive: targets, events: [cast(2, 1, 1, 2)] });
  const estimates = {
    1: { wolf: 0, goodFinish: 0, wolfFinish: 1, certain: { wolfFinish: true } },
    2: { wolf: 1, goodFinish: 1, wolfFinish: 0, certain: { goodFinish: true } },
    3: { wolf: 0, goodFinish: 0, wolfFinish: 1, certain: { wolfFinish: true } },
  };
  const candidates = evaluateCandidates(state, {}, estimates, targets);
  const byTarget = target => candidates.find(c => c.target === target);
  assert.deepEqual(byTarget(2).consequences.directWins, { GOOD: 1, WOLF: 1 });
  assert.equal(byTarget(2).consequences.branches.allTied, 1);
  assert.equal(byTarget(2).consequences.branches.pk, 1);
  const uncertain = p => ({ wolf: p, goodFinish: p, wolfFinish: 1 - p,
    certain: { wolf: null, goodFinish: null, wolfFinish: null } });
  const mixed = { 1: estimates[1], 2: uncertain(0.99999999), 3: uncertain(0.00000001) };
  const other = evaluateCandidates(state, {}, mixed, targets).find(c => c.target === 3);
  assert.deepEqual(other.consequences.directWins, { GOOD: 0, WOLF: 1 });
  assert.equal(other.wolfFinish, mixed[3].wolfFinish);
});

test('合成对局逐轮回放，实投落在可达分支内，结算符合独立裁判', () => {
  let secondRounds = 0;
  for (const seed of [4, 8, 9, 12, 14]) {
    const game = play({ seed, selfSeat: 2, role: 'VILLAGER' });
    const points = [];
    let step = game.next();
    while (!step.done) {
      const view = step.value;
      const { action } = decide(view);
      if (view.options[0].actionType === 'DAY_VOTE') {
        const targets = view.options[0].targets;
        const own = action.actionData.targetSeat ?? null;
        // 不固定其他人的预期票，保留所有可能的投法。
        const { branches } = analyzeBallot(view, {}, targets).get(own);
        points.push({ view, targets, branches });
      }
      step = game.next(action);
    }
    for (const { view, targets, branches } of points) {
      const events = step.value.events.filter(e => e.day === view.day);
      const votes = events.filter(e => e.type === 'vote' && e.round === view.round);
      const ballots = Object.fromEntries(votes.map(e => [e.seat, e.target]));
      const { kind, exile, leaders } = resolveBallot({ alive: view.alive, targets, pk: view.pk, ballots });
      assert.ok(kind === 'exile' ? branches.exile[exile] : branches[kind]);
      const pkVotes = events.filter(e => e.type === 'vote' && e.round === 2);
      if (view.pk) secondRounds++;
      else assert.equal(Boolean(pkVotes.length), kind === 'pk');
      if (kind === 'pk') assert.deepEqual(view.alive.filter(s => !pkVotes.some(v => v.seat === s)), leaders);
      else assert.equal(events.find(e => e.cause === 'exile')?.seat, exile);
    }
  }
  assert.ok(secondRounds > 0);
});
