import assert from 'node:assert/strict';
import test from 'node:test';
import { compareKing, kingSummary, probeKings } from '../evaluation/twelve-king-probe.mjs';

test('单副合成牌在三桌分别配对，保持同一开关，分开核对当天放逐和次夜用毒', () => {
  const { all, byPool, campaignExplosions, randomCampaignStart } = probeKings();
  assert.ok(campaignExplosions && randomCampaignStart);
  assert.deepEqual(Object.keys(byPool), ['pressure', 'anchor', 'shift']);
  assert.equal(all.deals, 1);
  assert.equal(all.pairs, 3);
  for (const key of ['A', 'R', 'E', 'P', 'C']) {
    assert.equal(all[key].gaps, 0);
    for (const field of ['wins', 'attempts', 'effective', 'swallowed', 'exiles', 'poisons']) {
      assert.equal(all[key][field], Object.values(byPool).reduce((sum, table) => sum + table[key][field], 0));
    }
    if (key === 'A') continue;
    assert.equal(all[key].resolved, all.pairs);
    assert.deepEqual(all[key].netByDeal, [all[key].wins - all.A.wins]);
    assert.equal(all[key].gain - all[key].loss, all[key].netByDeal[0]);
  }
  assert.equal(all.E.changed, 0);
  // 偏移桌 7 号“我的身份是预言家”和 12 号构成对跳，普通白天不再有同一自爆机会。
  assert.deepEqual(Object.values(byPool).map(t => t.R.changed), [1, 1, 0]);
  assert.equal(all.R.changed, 2);
  assert.equal(all.R.campaignAttempts, 0);
  assert.equal(all.R.immediate.base.wolfExiles, 2);
  assert.equal(all.R.immediate.trial.exiles, 0);
  assert.equal(all.R.immediate.trial.wolfPoisons, 2);
  assert.equal(all.P.campaignAttempts, 2);
  assert.equal(all.P.swallowed, 2);
  assert.equal(all.C.campaignAttempts, 2);
  assert.equal(all.C.swallowed, 2);
});

test('未决计最坏和最好界，平局不计狼胜。合并发牌和重复桌型不能冒充独立对子', () => {
  const result = winner => ({ winner, gap: winner ? null : '合成未决', attempts: 0, campaignAttempts: 0,
    effective: 0, swallowed: 0, seersTaken: 0, exiles: 0, wolfExiles: 0, poisons: 0, wolfPoisons: 0 });
  const row = (seed, base, trial) => ({ seed, pool: 'pressure',
    A: result(base), R: result(trial), E: result(trial), P: result(trial) });
  const rows = [row(1, null, 'WOLF'), row(2, 'GOOD', null), row(3, 'WOLF', 'DRAW'), row(4, 'GOOD', 'WOLF')];
  const { A, R } = kingSummary(rows.map(r => [r]));
  assert.equal(A.gaps, 1);
  assert.deepEqual(R.gapReasons, { 合成未决: 1 });
  assert.equal(R.draws, 1);
  assert.equal(R.resolved, 2);
  assert.deepEqual(R.netByDeal, [0, 0, -1, 1]);
  assert.deepEqual(R.boundsPP, [0, 50]);
  assert.throws(() => kingSummary([rows]));
  assert.throws(() => kingSummary([[rows[0]], [{ ...rows[1], C: result('GOOD') }]]), /相同的策略组/);
  assert.throws(() => kingSummary([[rows[0]], [rows[0]]]));
  assert.throws(() => kingSummary([[rows[0], rows[0]]]));
});

test('拒绝未定义桌型及非无符号 32 位发牌范围', () => {
  assert.throws(() => compareKing(1, 'unknown'));
  assert.throws(() => compareKing(-1, 'pressure'));
  for (const options of [{ start: -1 }, { deals: 0 }, { deals: 1.5 }, { start: 2 ** 32 - 1, deals: 2 }]) {
    assert.throws(() => probeKings(options));
  }
});

test('两臂无动作分歧且为同一未决分支，保留分母并按零差计界', () => {
  const gap = { winner: null, gap: '末狼自爆同时屠边，胜负顺序未核实', attempts: 1, campaignAttempts: 0,
    effective: 1, swallowed: 0, seersTaken: 0, exiles: 3, wolfExiles: 3, poisons: 0, wolfPoisons: 0 };
  const trial = { ...gap, change: null };
  const { pairs, A, E } = kingSummary([[{ seed: 30, pool: 'anchor', A: gap, R: trial, E: trial, P: trial }]]);
  assert.equal(pairs, 1);
  assert.equal(A.gaps, 1);
  assert.equal(E.gaps, 1);
  assert.equal(E.resolved, 0);
  assert.deepEqual(E.boundsPP, [0, 0]);
});
