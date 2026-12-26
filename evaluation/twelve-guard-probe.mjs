import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isTwelve, isWolf, standardTwelve, twelveSeats } from '../core/board.mjs';
import { rankCandidates } from '../core/candidates.mjs';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelveCouncil } from './twelve-council.mjs';
import { createTwelveWild } from './twelve-wild.mjs';

const pools = ['shift', 'council', 'ty'];
const score = { GOOD: 1, DRAW: 0.5, WOLF: 0 };

// 合成发牌只进裁判。守卫收到的仍是本席视图。三桌共用牌和行为种子。
function settings(split, index, pool) {
  assert.ok(pools.includes(pool) || pool === 'anchor');
  const draw = key => createHash('sha256').update(['tyguard01', split, index, key].join('/')).digest().readUInt32LE();
  const deck = Object.entries(standardTwelve).flatMap(([role, n]) => Array(n).fill(role));
  for (let j = deck.length - 1; j; j--) {
    const k = Math.floor(draw(j) * (j + 1) / 2 ** 32);
    [deck[j], deck[k]] = [deck[k], deck[j]];
  }
  const roles = Object.fromEntries(twelveSeats.map(s => [s, deck[s - 1]]));
  const selfSeat = deck.indexOf('GUARD') + 1;
  const behaviorSeed = draw('opponent');
  const opponentFactory = () => {
    if (pool === 'council') return createTwelveCouncil(behaviorSeed);
    if (pool !== 'ty') return createTwelveWild(behaviorSeed, pool);
    const other = createTwelveWild(behaviorSeed, 'anchor');
    return view => view.options[0].actionType === 'WOLF_STRIKE' ? decide(view) : other(view);
  };
  return { roles, selfSeat, behaviorSeed, opponentFactory };
}

// v3 的次夜起守人分去掉 0.5 × 女巫概率。直接用未取整的各项，避免两次取整改动同分。
// 自定义排序只改候选副本，审计中的 score 仍是默认分。保留默认破平和空守。
const adjusted = createDecider({
  ...twelveVersions, strategyVersion: 'guard-self',
  rank(rows, view) {
    for (const c of rows) {
      if (c.actionType !== 'GUARD_ACT' || c.opening) continue;
      const value = 0.25 - c.wolf + 3 * c.wolfFinish + c.seer + (c.sheriff ? 0.3 * (1 - c.wolf) : 0);
      c.score = Math.round(1e6 * value) / 1e6;
    }
    return rankCandidates(rows, view);
  },
});

export function guardTrial(view) {
  const eligible = isTwelve(view.counts) && view.role === 'GUARD' && view.day > 1 &&
    view.options.some(c => c.actionType === 'GUARD_ACT');
  return eligible ? adjusted(view) : decide(view);
}

// 真身份、刀口、用药和终局只用于赛后计分。同守同救、刀毒同中不记为救下一席。
function outcome(game) {
  const { winner, actions, strikes, events, selfSeat, roles } = game;
  const nights = actions.filter(a => a.seat === selfSeat && a.day > 1 && a.action.actionType.startsWith('GUARD_'))
    .map(({ day, action }) => {
      const target = action.actionData.targetSeat ?? null;
      const strike = strikes[day - 1];
      const hit = target === strike;
      const save = actions.some(a => a.day === day && a.action.actionType === 'WITCH_SAVE');
      const poison = actions.find(a => a.day === day && a.action.actionType === 'WITCH_POISON')?.action.actionData.targetSeat;
      const death = events.some(e => e.day === day && e.type === 'death' && e.cause === 'night' && e.seat === strike);
      return { day, target, role: roles[target] ?? null, strike, hit, block: hit && !save && poison !== strike && !death,
        clash: hit && save, self: target === selfSeat, wolf: target !== null && isWolf(roles[target]), victim: roles[strike] };
    });
  return { winner, score: score[winner] ?? null, nights };
}

export function compareGuard(index, pool, split = 'test') {
  const config = settings(split, index, pool);
  const base = runTwelveArena(config);
  const trial = runTwelveArena({ ...config, decider: guardTrial });
  const changed = base.actions.findIndex((a, j) => !isDeepStrictEqual(a, trial.actions[j]));
  let first = null;
  if (changed === -1) {
    assert.deepEqual(base, trial);
  } else {
    const action = trial.actions[changed];
    first = action.day;
    assert.equal(action.seat, config.selfSeat);
    assert.ok(action.action.actionType.startsWith('GUARD_') && first > 1);
    assert.deepEqual(base.strikes.slice(0, first), trial.strikes.slice(0, first));
  }
  return { index, pool, me: config.selfSeat, first, base: outcome(base), trial: outcome(trial) };
}

// 输入按副分组，三桌同进同出。若有未判胜，先输出胜差的最坏和最好界，不填补未知标签。
export function guardSummary(deals) {
  assert.ok(deals.length && deals.every(d => d.length === deals[0].length && d.length));
  const rows = deals.flat();
  const total = (items, fn) => items.reduce((n, x) => n + Number(fn(x)), 0);
  const arm = key => {
    const games = rows.map(r => r[key]);
    const windows = games.flatMap(g => g.nights);
    const count = field => total(windows, w => w[field]);
    const byRole = Object.fromEntries(Object.keys(standardTwelve).map(role => [role, {
      protected: total(windows, w => w.role === role),
      blocked: total(windows, w => w.victim === role && w.block),
    }]));
    return { wins: total(games, g => g.winner === 'GOOD'), draws: total(games, g => g.winner === 'DRAW'),
      unknown: total(games, g => g.score === null), windows: windows.length, self: count('self'), hit: count('hit'),
      block: count('block'), clash: count('clash'), wolf: count('wolf'), byRole };
  };
  const base = arm('base'), trial = arm('trial');
  const result = { decks: deals.length, pairs: rows.length, changed: total(rows, r => r.first !== null), base, trial };
  const pp = n => Math.round(n * 100000) / 1000;
  if (base.unknown || trial.unknown) {
    const bound = x => pp(total(rows, r => (r.trial.score ?? x) - (r.base.score ?? 1 - x)) / rows.length);
    return { ...result, bounds: [bound(0), bound(1)] };
  }
  const diff = r => r.trial.score - r.base.score;
  const deltas = deals.map(d => total(d, diff));
  const samples = [];
  let state = 20186071;
  for (let j = 0; j < 10000; j++) {
    let net = 0;
    for (let i = 0; i < deals.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      net += deltas[Math.floor(state / 2 ** 32 * deals.length)];
    }
    samples.push(pp(net / rows.length));
  }
  samples.sort((a, b) => a - b);
  return { ...result, up: total(rows, r => diff(r) > 0), down: total(rows, r => diff(r) < 0),
    deltaPP: pp(total(rows, diff) / rows.length), ci95PP: [samples[249], samples[9749]] };
}

if (import.meta.main) {
  const n = Number(process.argv[2] ?? 2);
  assert.ok(Number.isInteger(n) && n > 0 && n <= 320, '发牌数取 1 至 320，完整复核用 320');
  const deals = Array.from({ length: n }, (_, i) => pools.map(pool => compareGuard(i, pool)));
  const byPool = Object.fromEntries(pools.map((pool, j) => [pool, guardSummary(deals.map(d => [d[j]]))]));
  console.log(JSON.stringify({ all: guardSummary(deals), ...byPool }, null, 2));
}
