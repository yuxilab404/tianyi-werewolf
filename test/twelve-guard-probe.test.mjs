import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve as counts, twelveSeats as alive } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { compareGuard, guardSummary, guardTrial } from '../evaluation/twelve-guard-probe.mjs';

function window(day, targets = alive) {
  return {
    day, counts, alive, selfSeat: 5, role: 'GUARD', phase: 'night', round: 1, events: [],
    options: [{ actionType: 'GUARD_ACT', targets }, { actionType: 'GUARD_PASS', targets: [] }],
    limits: { speech: 210 }, privateInfo: { teammates: [], checks: [], guards: [], proposal: null, victim: null },
    sheriffSeat: null, prior: [], pk: false, pkSeats: [],
  };
}

test('首夜和非守护窗口继续使用默认牌手', () => {
  const opening = window(1);
  assert.deepEqual(guardTrial(opening), decide(opening));
  assert.equal(guardTrial(opening).action.actionType, 'GUARD_PASS');
  const vote = { ...window(2), phase: 'day', options: [
    { actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] },
  ], limits: { voteReason: 210 } };
  assert.deepEqual(guardTrial(vote), decide(vote));
});

test('只看当前合法集合，不读他席夜间结果和未来翻牌', () => {
  const v = window(2, [7, 10]);
  const result = guardTrial(v);
  assert.ok([null, 7, 10].includes(result.audit.selected.target));
  assert.deepEqual(guardTrial({ ...v,
    events: [{ day: 3, type: 'reveal', seat: 7, role: 'HUNTER' }],
    privateInfo: { ...v.privateInfo, victim: 7, checks: [{ day: 1, seat: 7, wolf: false }],
      teammates: [10], potions: [{ day: 1, seat: 7, kind: 'save' }], guards: [{ day: 2, seat: 10 }] },
  }), result);
});

test('守人改变了下一夜能守谁，第三夜的改守可延至第五夜才影响刀口', () => {
  const { me, first, base, trial } = compareGuard(45, 'anchor', 'screen');
  assert.deepEqual([me, first, base.winner, trial.winner], [5, 3, 'WOLF', 'GOOD']);
  assert.deepEqual(base.nights.map(n => n.target), [10, 4, 5, 4]);
  assert.deepEqual(trial.nights.map(n => n.target), [10, 5, 4, 5]);
  for (const g of [base, trial]) assert.deepEqual(g.nights.map(n => n.strike), [10, 9, 12, 5]);
  assert.ok(!base.nights.at(-1).block && trial.nights.at(-1).block);
});

test('同一副牌的三桌一并重抽，保留平局和未判胜边界', () => {
  const sample = (a, b) => {
    const read = x => ({ winner: x === 1 ? 'GOOD' : x === 0 ? 'WOLF' : x === 0.5 ? 'DRAW' : null, score: x, nights: [] });
    return { first: 2, base: read(a), trial: read(b) };
  };
  const result = guardSummary([[sample(0, 1), sample(1, 0), sample(0.5, 0.5)]]);
  assert.deepEqual([result.deltaPP, result.ci95PP, result.base.draws], [0, [0, 0], 1]);
  const gap = guardSummary([[sample(null, 1), sample(1, 0)]]);
  assert.deepEqual(gap.bounds, [-50, 0]);
  assert.equal(gap.ci95PP, undefined);
});

test('提前自守会失去第四夜自守资格，原本能守住的末神反而死亡', () => {
  const { me, first, base, trial } = compareGuard(20, 'council');
  assert.deepEqual([me, first, base.winner, trial.winner], [10, 3, 'GOOD', 'WOLF']);
  // 守住第四夜后，好人随即在白天取胜，不再有第五夜。
  assert.deepEqual(base.nights.map(n => n.target), [7, 1, 10]);
  assert.deepEqual(trial.nights.map(n => n.target), [7, 10, 1]);
  for (const g of [base, trial]) assert.deepEqual(g.nights.slice(0, 3).map(n => n.strike), [7, 7, 10]);
  assert.ok(base.nights[2].block && !trial.nights[2].block);
});

test('第三夜多守中一次，仍可能把胜局改成败局', () => {
  const { me, first, base, trial } = compareGuard(69, 'council');
  assert.deepEqual([me, first, base.winner, trial.winner], [11, 3, 'GOOD', 'WOLF']);
  assert.deepEqual(base.nights.map(n => n.target), [10, 8]);
  assert.deepEqual(trial.nights.map(n => n.target), [10, 11]);
  assert.ok(!base.nights[1].block && trial.nights[1].block);
});
