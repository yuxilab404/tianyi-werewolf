import assert from 'node:assert/strict';
import test from 'node:test';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { compareTwelveSeat, pairedSummary, pairedTwelve } from '../evaluation/twelve-paired.mjs';

test('一副牌在三桌换同一席，分叉前同轮票不可见，逆序与安慰剂可复演', () => {
  let calls = 0;
  const candidate = view => {
    calls++;
    assert.equal(view.selfSeat, 8);
    assert.equal(view.options[0].actionType, 'DAY_VOTE');
    assert.equal(view.pk, false);
    assert.ok(!view.events.some(e => e.type === 'vote' && e.day === view.day));
    for (const key of ['roles', 'winner', 'seed', 'behaviorSeed']) assert.ok(!Object.hasOwn(view, key));
    return decide(view);
  };
  for (const table of ['council', 'anchor', 'shift']) {
    const row = compareTwelveSeat({ id: 1, selfSeat: 8, table, candidate, verify: true });
    assert.deepEqual([row.seed, row.behaviorSeed], [4267395758, 425968433]);
    assert.deepEqual(row.base, row.trial);
    assert.deepEqual(row.later?.changes ?? [], []);
  }
  assert.ok(calls > 0 && calls % 2 === 0);
});

test('只改一票，投中狼而放逐相同，仍可能改变后续票簿和胜方', () => {
  // 同一副牌保留原七号对照。新增身份声明后，两种票向都由好人获胜。
  const original = compareTwelveSeat({ id: 1, selfSeat: 7, table: 'shift', verify: true });
  assert.deepEqual([original.base.vote.target, original.trial.vote.target], [1, 11]);
  assert.deepEqual([original.base.vote.hit, original.trial.vote.hit], [false, true]);
  assert.deepEqual([original.base.vote.exile, original.trial.vote.exile], [1, 1]);
  assert.deepEqual([original.base.winner, original.trial.winner], ['GOOD', 'GOOD']);
  assert.deepEqual(original.later.changes, []);

  // 只干预三号首张普通放逐票。固定目标仅供重放这条合成反例，后续仍用原策略。
  const candidate = createDecider({ ...twelveVersions,
    rank: rows => rows.toSorted((a, b) => Number(b.target === 2) - Number(a.target === 2)) });
  const row = compareTwelveSeat({ id: 1, selfSeat: 3, table: 'shift', candidate, verify: true });
  assert.equal(row.side, 'GOOD');
  assert.deepEqual([row.base.vote.target, row.trial.vote.target], [1, 2]);
  assert.deepEqual([row.base.vote.hit, row.trial.vote.hit], [false, true]);
  assert.deepEqual([row.base.vote.exile, row.trial.vote.exile], [1, 1]);
  assert.deepEqual([row.base.winner, row.trial.winner], ['GOOD', 'WOLF']);
  assert.ok(row.later.changes.some(e => e.day === 3 && e.seat === 11 && e.from === 3 && e.to === 6));
  const absent = compareTwelveSeat({ id: 1, selfSeat: 7, table: 'council' });
  assert.deepEqual([absent.base.vote, absent.trial.vote], [null, null]);
  const result = pairedSummary([[row, absent]]);
  assert.deepEqual([result.deals, result.pairs, result.voted, result.resolved, result.lateFlips], [1, 2, 1, 2, 1]);
  assert.equal(result.deltaPP, -50);
  assert.equal(result.ci95PP, undefined);
});

test('每副一并重抽，平局和待判不记为负局', () => {
  const record = (won, winner, gap = null) => ({ won, winner, gap, vote: null });
  const win = record(true, 'GOOD'), loss = record(false, 'WOLF');
  const up = { base: loss, trial: win }, down = { base: win, trial: loss };
  const same = { base: win, trial: win };
  const report = pairedSummary([[up, down], [same, same]]);
  assert.deepEqual(report.netByDeal, [0, 0]);
  assert.deepEqual(report.ci95PP, [0, 0]);
  const unknown = pairedSummary([[up], [{ base: record(null, 'DRAW'), trial: record(null, null, '未判胜') }]]);
  assert.deepEqual([unknown.resolved, unknown.draws.base, unknown.gaps.trial, unknown.deltaPP], [1, 1, 1, 100]);
  assert.equal(unknown.ci95PP, undefined);
  assert.throws(() => pairedTwelve({ start: 2 ** 32 }));
  assert.throws(() => pairedTwelve({ deals: 0 }));
  assert.throws(() => compareTwelveSeat({ id: 1, selfSeat: 1, table: 'missing' }));
});
