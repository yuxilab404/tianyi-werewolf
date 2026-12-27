import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { isWolf, twelveSeats } from '../core/board.mjs';
import { baselineDecide as decide } from '../core/engine.mjs';
import { wrapKing } from '../core/twelve-king-election.mjs';
import { dealTwelve, runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePressure } from './twelve-council.mjs';
import { createDayKing } from './twelve-king-day.mjs';
import { createElectionKing } from './twelve-king-election.mjs';
import { createTwelveWild } from './twelve-wild.mjs';

const pools = ['pressure', 'anchor', 'shift'];
const policies = { A: decide, R: createDayKing({ enabled: true }),
  E: createElectionKing({ mode: 'main' }), P: createElectionKing({ mode: 'probe' }), C: wrapKing(decide) };
const trials = ['R', 'E', 'P', 'C'];
const explode = 'WOLF_KING_EXPLODE';

function play(config, policy) {
  const attempts = [];
  const game = runTwelveArena({ ...config, decider(view) {
    const result = policy(view);
    const { action, audit } = result;
    assert.equal(audit.selected.actionType, action.actionType);
    assert.deepEqual(audit.selected.actionData, action.actionData);
    if (action.actionType === explode) {
      assert.equal(audit.plan.audience, 'skill');
      assert.ok(audit.delivery.speech.verified);
      const first = view.options[0].actionType;
      const election = first === 'SHERIFF_SPEAK' || !!view.windowKey?.startsWith('sheriff-');
      attempts.push({ day: view.day, round: view.round, election, merged: first !== 'WOLF_KING_PASS',
        target: action.actionData.targetSeat });
    }
    return result;
  } });
  return { game, attempts };
}

// 目标身份和结局只在两臂各自走完后核对。命中暗死的尝试不等于生效，毒药动作也不等于毒死。
function outcome({ game, attempts }) {
  const { winner, gap, events, roles, actions, selfSeat } = game;
  assert.ok(winner ? !gap && ['GOOD', 'WOLF', 'DRAW'].includes(winner) : !!gap);
  const deaths = cause => events.filter(e => e.type === 'death' && e.cause === cause);
  const effective = deaths('explode');
  assert.ok(effective.length <= 1 && effective.every(e =>
    attempts.some(a => a.day === e.day && a.target === e.seat) &&
    deaths('selfDestruct').some(d => d.day === e.day && d.seat === selfSeat)));
  const swallowed = events.some(e => e.type === 'sheriffResult' && e.reason === 'EXPLODE_SWALLOWED');
  const exiles = deaths('exile');
  const poisons = actions.filter(a => a.action.actionType === 'WITCH_POISON');
  return { winner, gap, attempts: attempts.length, campaignAttempts: attempts.filter(a => a.election).length,
    effective: effective.length, swallowed: Number(swallowed), seersTaken: effective.filter(e => roles[e.seat] === 'SEER').length,
    exiles: exiles.length, wolfExiles: exiles.filter(e => isWolf(roles[e.seat])).length,
    poisons: poisons.length, wolfPoisons: poisons.filter(a => isWolf(roles[a.action.actionData.targetSeat])).length };
}

// 同一天比较放逐和随后一夜的毒药动作。未进入下一夜时单列，不能按女巫主动留毒解释。
function around(game, day) {
  const exile = game.events.find(e => e.day === day && e.type === 'death' && e.cause === 'exile')?.seat ?? null;
  const poison = game.actions.find(a => a.day === day + 1 && a.action.actionType === 'WITCH_POISON')
    ?.action.actionData.targetSeat ?? null;
  return { exile, wolfExile: isWolf(game.roles[exile]), nextNight: game.days > day,
    poison, wolfPoison: isWolf(game.roles[poison]) };
}

// 一副一桌，各臂共用角色、行为种子与裁判开关，只替换白狼王。相同动作序列必须走到同一结果。
export function compareKing(seed, pool) {
  assert.ok(pools.includes(pool), '未知的合成桌型');
  const roles = dealTwelve(seed), behaviorSeed = (Math.imul(37, seed) + 97) >>> 0;
  const selfSeat = twelveSeats.find(s => roles[s] === 'WHITE_WOLF_KING');
  const opponentFactory = pool === 'pressure' ? () => createTwelvePressure(behaviorSeed) :
    () => createTwelveWild(behaviorSeed, pool);
  const config = { seed, behaviorSeed, selfSeat, opponentFactory, campaignExplosions: true, randomCampaignStart: true };
  const base = play(config, policies.A);
  assert.deepEqual(base.game.roles, roles);
  const row = { seed, behaviorSeed, selfSeat, pool, A: outcome(base) };
  for (const arm of trials) {
    const trial = play(config, policies[arm]);
    assert.deepEqual(trial.game.roles, roles);
    const at = base.game.actions.findIndex((a, i) => !isDeepStrictEqual(a, trial.game.actions[i]));
    let change = null;
    if (at < 0) {
      assert.deepEqual(trial, base);
    } else {
      const before = base.game.actions[at], after = trial.game.actions[at];
      assert.equal(before.seat, selfSeat);
      assert.equal(after.seat, selfSeat);
      assert.equal(after.action.actionType, explode);
      assert.notEqual(before.action.actionType, explode);
      const first = trial.attempts[0];
      if (arm !== 'C') assert.equal(first.election, arm !== 'R');
      change = { ...first, from: before.action.actionType,
        base: around(base.game, first.day), trial: around(trial.game, first.day) };
    }
    row[arm] = { ...outcome(trial), change };
  }
  return row;
}

const sum = (xs, metric) => xs.reduce((n, x) => n + Number(metric(x)), 0);
const win = result => result.winner === 'WOLF';

function totals(rows, arm) {
  const games = rows.map(r => r[arm]);
  const fields = ['attempts', 'campaignAttempts', 'effective', 'swallowed', 'seersTaken',
    'exiles', 'wolfExiles', 'poisons', 'wolfPoisons'];
  const reasons = games.map(g => g.gap).filter(Boolean);
  const gapReasons = Object.fromEntries([...new Set(reasons)].map(key => [key, sum(reasons, r => r === key)]));
  return { wins: sum(games, win), draws: sum(games, g => g.winner === 'DRAW'), gaps: reasons.length, gapReasons,
    ...Object.fromEntries(fields.map(key => [key, sum(games, g => g[key])])) };
}

// 狼胜指标中平局单列且不计胜。同轨未决计零差，分叉未决分别取最不利和最有利结果，保留全部对子。
export function kingSummary(deals) {
  assert.ok(deals.length && deals.every(d => d.length && d.length === deals[0].length &&
    d.every((r, i) => r.seed === d[0].seed && r.pool === deals[0][i].pool)), '请按整副发牌、相同桌序配对');
  assert.equal(new Set(deals.map(d => d[0].seed)).size, deals.length, '不可重复计入同一副牌');
  assert.equal(new Set(deals[0].map(r => r.pool)).size, deals[0].length, '不可重复计入同一桌');
  const rows = deals.flat();
  // 旧探针只记录三支候选，缺失的组合策略不能补计零差。
  const arms = Object.hasOwn(rows[0], 'C') ? trials : trials.filter(arm => arm !== 'C');
  assert.ok(rows.every(r => trials.every(k => Object.hasOwn(r, k) === arms.includes(k))), '请用相同的策略组配对');
  const A = totals(rows, 'A');
  const compare = arm => {
    const trial = totals(rows, arm);
    const resolved = r => !r.A.gap && !r[arm].gap;
    const gain = r => resolved(r) && win(r[arm]) && !win(r.A);
    const loss = r => resolved(r) && !win(r[arm]) && win(r.A);
    const netByDeal = deals.map(d => sum(d, gain) - sum(d, loss));
    const known = trial.wins - A.wins;
    // compareKing 已核验 change 为 null 时两局完全相同，未知胜方也不能造成配对差。
    const common = sum(rows, r => !!r.A.gap && r.A.gap === r[arm].gap && r[arm].change === null);
    const boundsPP = [known - A.gaps + common, known + trial.gaps - common].map(n => 100 * n / rows.length);
    const changes = rows.map(r => r[arm].change).filter(Boolean);
    const immediate = key => ({ exiles: sum(changes, c => c[key].exile !== null),
      wolfExiles: sum(changes, c => c[key].wolfExile), nextNights: sum(changes, c => c[key].nextNight),
      poisons: sum(changes, c => c[key].poison !== null), wolfPoisons: sum(changes, c => c[key].wolfPoison) });
    return { ...trial, changed: changes.length, immediate: { base: immediate('base'), trial: immediate('trial') },
      resolved: sum(rows, resolved),
      gain: sum(rows, gain), loss: sum(rows, loss), netByDeal, boundsPP };
  };
  return { deals: deals.length, pairs: rows.length, A, ...Object.fromEntries(arms.map(k => [k, compare(k)])) };
}

export function probeKings({ start = 31641, deals = 1 } = {}) {
  assert.ok(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(deals) && deals > 0 &&
    start + deals <= 2 ** 32, '发牌范围无效');
  const groups = Array.from({ length: deals }, (_, i) => pools.map(pool => compareKing(start + i, pool)));
  const byPool = Object.fromEntries(pools.map((pool, i) => [pool, kingSummary(groups.map(d => [d[i]]))]));
  return { start, deals, campaignExplosions: true, randomCampaignStart: true, all: kingSummary(groups), byPool };
}

if (import.meta.main) {
  const [count = '1', first = '31641'] = process.argv.slice(2);
  console.log(JSON.stringify(probeKings({ start: Number(first), deals: Number(count) }), null, 2));
}
