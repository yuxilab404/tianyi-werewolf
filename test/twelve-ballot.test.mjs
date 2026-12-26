import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { analyzeBallot, resolveBallot, resolveSheriffBallot } from '../core/consequences.mjs';

const alive = [2, 6, 10, 12];
const ordinary = { counts: standardTwelve, alive, targets: alive, sheriffSeat: null };

test('同样投中狼，集中票可进复投，分票却会直接放逐好人', () => {
  // 本席只拿到其他五席的假设投向。合成底牌仅用于核对结果。
  const voters = [1, 2, 4, 5, 7, 8];
  const forecast = { 1: 2, 2: 7, 4: 2, 5: 7, 8: 7 };
  const view = { counts: standardEight, alive: voters, targets: voters, selfSeat: 7, day: 2,
    options: [{ actionType: 'DAY_VOTE', targets: voters }], events: [] };
  const plans = analyzeBallot(view, forecast, voters);
  const settle = choice => resolveBallot({ ...view, ballots: { ...forecast, 7: choice } });
  const wolves = [2, 8];
  const [concentrate, split] = wolves.map(settle);
  assert.deepEqual(concentrate, { kind: 'pk', leaders: [2, 7], highest: 3, nextVoters: [1, 4, 5, 8] });
  assert.deepEqual(split, { kind: 'exile', leaders: [7], highest: 3, exile: 7 });
  assert.deepEqual(plans.get(2).leaders, concentrate.leaders);
  assert.deepEqual(plans.get(8).leaders, split.leaders);
  assert.equal(wolves.includes(split.exile), false);
  assert.deepEqual(view.events, []);
});

test('警徽随轮次改变，警长首投、台下复投有加权，台上和未投票均无加权', () => {
  const ballots = { 2: 2, 6: 10, 10: 10, 12: 2 };
  const settle = sheriffSeat => resolveBallot({ ...ordinary, sheriffSeat, ballots });
  assert.deepEqual(settle(12), { kind: 'exile', leaders: [2], highest: 2.5, exile: 2 });
  assert.equal(settle(10).exile, 10);
  assert.deepEqual(settle(null), { kind: 'pk', leaders: [2, 10], highest: 2, nextVoters: [6, 12] });
  const pk = { ...ordinary, targets: [2, 10], pk: true, ballots: { 6: 2, 12: 10 } };
  assert.deepEqual(resolveBallot({ ...pk, sheriffSeat: 12 }),
    { kind: 'exile', leaders: [10], highest: 1.5, exile: 10 });
  assert.equal(resolveBallot({ ...pk, sheriffSeat: 2 }).kind, 'repeatTie');
  assert.throws(() => resolveBallot({ ...pk, sheriffSeat: 2, ballots: { 2: 10 } }), /投票权/);
  const waiting = { ...pk, sheriffSeat: 12, ballots: { 6: 2 } };
  assert.deepEqual(resolveBallot(waiting), { kind: 'pending', leaders: [2], highest: 1, unknown: [12] });
  assert.equal(resolveBallot({ ...waiting, missed: [12], abstain: false }).exile, 2);
  assert.throws(() => resolveBallot({ ...pk, missed: [12] }), /重复/);
});

test('全体同票、无人得票、复投再平都不产生放逐或再一轮 PK', () => {
  const tie = resolveBallot({ ...ordinary, ballots: { 2: 6, 6: 12, 10: 2, 12: 10 } });
  assert.deepEqual(tie, { kind: 'allTied', leaders: alive, highest: 1 });
  const none = resolveBallot({ ...ordinary, sheriffSeat: 10, ballots: { 2: null, 6: null, 10: null }, missed: [12] });
  assert.deepEqual(none, { kind: 'noVotes', leaders: [], highest: 0 });
  const pk = { ...ordinary, pk: true, targets: [2, 6] };
  assert.deepEqual(resolveBallot({ ...pk, ballots: { 12: 2, 10: 6 } }),
    { kind: 'repeatTie', leaders: [2, 6], highest: 1 });
  assert.deepEqual(resolveBallot({ ...pk, ballots: { 10: null }, missed: [12] }), none);
});

test('不能把未知警长、过期警徽、未知板型和八人局警长当作有效票权', () => {
  const settle = patch => resolveBallot({ ...ordinary, ballots: {}, ...patch });
  for (const sheriffSeat of [undefined, 1, '2', 13]) assert.throws(() => settle({ sheriffSeat }), /警长/);
  assert.throws(() => settle({ counts: standardEight, alive: [2, 6], targets: [2, 6], sheriffSeat: 2 }), /警长/);
  assert.throws(() => settle({ counts: { ...standardTwelve, WOLF: 4 } }), /板型/);
});

test('警下投票与首夜夜死公布分开，报名与退水确定免投和流选', () => {
  const election = (sheriffEntrants, targets) => resolveSheriffBallot({ alive: twelveSeats, sheriffEntrants, targets });
  assert.equal(election([], []).reason, 'noEntrants');
  assert.equal(election(twelveSeats, twelveSeats).reason, 'allEntered');
  assert.equal(election([5, 9], []).reason, 'allWithdrew');
  const automatic = { kind: 'elected', leaders: [], highest: 0, reason: 'automatic', sheriffSeat: 9 };
  assert.deepEqual(election([9], [9]), automatic);
  assert.deepEqual(election([5, 9, 12], [9]), automatic);
  assert.throws(() => election([9], []), /竞选/);
  assert.throws(() => election([5, 9], [7]), /竞选/);
  assert.throws(() => resolveSheriffBallot({ alive, sheriffEntrants: [2, 6], targets: [2, 6] }), /竞选/);
  assert.throws(() => resolveSheriffBallot({
    alive: twelveSeats, sheriffEntrants: [1, 3], targets: [1], ballots: { 5: 1 },
  }), /未开/);
});

test('退水者和 PK 落选者均无警选投票权，PK 台上候选重投仍平则无警长', () => {
  const first = { alive: twelveSeats, sheriffEntrants: [1, 6, 10, 11], targets: [1, 6, 10] };
  const voters = [2, 3, 4, 5, 7, 8, 9, 12];
  const ballots = { 2: 6, 3: 10, 4: 6, 5: 10, 7: null, 8: null, 9: null, 12: null };
  const pending = resolveSheriffBallot({ ...first, ballots: { 2: 6 }, missed: [12] });
  assert.deepEqual(pending, { kind: 'pending', leaders: [6], highest: 1, unknown: [3, 4, 5, 7, 8, 9] });
  assert.throws(() => resolveSheriffBallot({ ...first, ballots: { 11: 6 } }), /投票权/);
  assert.throws(() => resolveSheriffBallot({ ...first, ballots: { 5: 11 } }), /目标/);
  const tie = resolveSheriffBallot({ ...first, ballots });
  assert.deepEqual(tie, { kind: 'pk', highest: 2, leaders: [6, 10], nextVoters: voters });
  const revote = { ...first, pk: true, targets: tie.leaders };
  assert.throws(() => resolveSheriffBallot({ ...revote, ballots: { 1: 6 } }), /投票权/);
  assert.throws(() => resolveSheriffBallot({ ...revote, ballots: { 2: 1 } }), /目标/);
  assert.deepEqual(resolveSheriffBallot({ ...revote, ballots }),
    { kind: 'noSheriff', reason: 'repeatTie', leaders: [6, 10], highest: 2, sheriffSeat: null });
  for (const stage of [first, revote]) {
    assert.deepEqual(resolveSheriffBallot({ ...stage, ballots: { ...ballots, 12: 6 } }),
      { kind: 'elected', leaders: [6], highest: 3, sheriffSeat: 6 });
    const none = Object.fromEntries(voters.map(s => [s, null]));
    assert.deepEqual(resolveSheriffBallot({ ...stage, ballots: none }),
      { kind: 'noSheriff', reason: 'noVotes', leaders: [], highest: 0, sheriffSeat: null });
    assert.throws(() => resolveSheriffBallot({ ...stage, ballots: none, abstain: false }), /目标/);
  }
});

function viewFor({ seats, sheriffSeat, pk = false, targets, abstain, events = [] }) {
  const options = [{ actionType: 'DAY_VOTE', targets }];
  if (abstain) options.push({ actionType: 'DAY_VOTE_ABSTAIN', targets: [] });
  return { counts: standardTwelve, alive: seats, selfSeat: seats[0], day: 3, sheriffSeat,
    round: pk ? 2 : 1, pk, pkSeats: pk ? targets : [], events, options };
}

// 独立逐张穷举。票数按半票为单位，直接在真实席位上累加。
function brute(view, targets, choices, known, own) {
  const voters = view.alive.filter(s => s !== view.selfSeat && !(view.pk && targets.includes(s)));
  const totals = Object.fromEntries(targets.map(s => [s, 0]));
  if (own !== null) totals[own] = view.selfSeat === view.sheriffSeat ? 3 : 2;
  const out = { total: 0, exile: {}, pk: 0, allTied: 0, noVotes: 0, repeatTie: 0 };
  function visit(i) {
    if (i === voters.length) {
      out.total++;
      const top = Math.max(...Object.values(totals));
      const tied = targets.filter(s => totals[s] === top);
      if (top === 0) out.noVotes++;
      else if (tied.length === 1) out.exile[tied[0]] = (out.exile[tied[0]] ?? 0) + 1;
      else if (view.pk) out.repeatTie++;
      else if (tied.length === view.alive.length) out.allTied++;
      else out.pk++;
      return;
    }
    const voter = voters[i];
    const value = voter === view.sheriffSeat ? 3 : 2;
    for (const next of Object.hasOwn(known, voter) ? [known[voter]] : choices) {
      if (next !== null) totals[next] += value;
      visit(i + 1);
      if (next !== null) totals[next] -= value;
    }
  }
  visit(0);
  return out;
}

test('逐票对照每个选择和不投本席的分支，含席位乱序、警长、撤徽、部分候选与 PK', () => {
  const seats = [10, 3, 12, 6, 9];
  for (const sheriffSeat of [null, 10, 3, 12, 9]) {
    for (const [targets, pk] of [[seats, false], [[12, 6, 9], false], [[12, 6], true]]) {
      for (const abstain of [true, false]) {
        const view = viewFor({ seats, targets, pk, abstain, sheriffSeat });
        const choices = abstain ? [...targets, null] : targets;
        for (const known of [{}, { 3: 6 }, { 3: 6, 9: abstain ? null : 12 }]) {
          const results = analyzeBallot(view, known, targets);
          assert.deepEqual([...results.keys()], choices);
          const before = brute(view, targets, choices, known, null).exile;
          for (const [own, result] of results) {
            assert.deepEqual(result.branches, brute(view, targets, choices, known, own));
            assert.deepEqual(result.withoutOwnExile, before);
          }
        }
      }
    }
  }
});

test('警选记录不占用放逐票，实投、超时、预测、未知及复投候选分别校验', () => {
  const events = [
    { type: 'sheriffVote', day: 3, round: 1, seat: 10, target: 6 },
    { type: 'missedVote', day: 3, round: 1, seat: 12, sheriff: true },
    { type: 'missedVote', day: 3, round: 1, seat: 6, sheriff: false, outcome: 'timeout' },
    { type: 'vote', day: 3, round: 1, seat: 10, target: 2 },
  ];
  const view = viewFor({ seats: alive, targets: alive, abstain: true, sheriffSeat: 10, events });
  const result = analyzeBallot(view, {}, alive).get(12);
  assert.deepEqual(result.cast, { 10: 2 });
  assert.deepEqual(result.missed, [6]);
  assert.deepEqual(result.unknown, [12]);
  assert.equal(result.highest, 1.5);
  assert.deepEqual(result.leaders, [2]);
  assert.equal(result.branches.total, 5);
  assert.throws(() => analyzeBallot(view, { 6: 2 }, alive), /重复/);
  const pk = viewFor({ seats: alive, targets: [6, 12], pk: true, sheriffSeat: 2, events });
  assert.equal(analyzeBallot(pk, {}, pk.pkSeats).get(6).highest, 1.5);
  assert.throws(() => analyzeBallot({ ...pk, pkSeats: [10, 12] }, {}, [6, 12]), /契约/);
  assert.throws(() => analyzeBallot({ ...pk, selfSeat: 6 }, {}, [6, 12]), /越权/);
});

test('十二人满场 11 张未定票的分支精确守恒，警长权重只影响放逐结果', () => {
  for (const sheriffSeat of [null, 1, 11]) {
    const view = viewFor({ seats: twelveSeats, targets: twelveSeats, abstain: true, sheriffSeat });
    const results = analyzeBallot(view, {}, twelveSeats);
    assert.equal(results.size, 13);
    for (const [target, { branches: b }] of results) {
      assert.equal(b.total, 13 ** 11);
      assert.equal(b.repeatTie, 0);
      assert.equal(b.allTied, target && !sheriffSeat ? 39916800 : 0);
      assert.equal(b.noVotes, target === null ? 1 : 0);
      assert.equal(Object.values(b.exile).reduce((sum, n) => sum + n) + b.noVotes + b.allTied + b.pk, b.total);
      const rest = twelveSeats.filter(s => s !== target).map(s => b.exile[s]);
      assert.equal(new Set(rest).size, 1);
    }
  }
});
