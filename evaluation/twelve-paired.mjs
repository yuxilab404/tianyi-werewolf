import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isWolf, twelveSeats } from '../core/board.mjs';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { scoreTableAction } from './table-vote.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { drawFor } from './twelve-opponent.mjs';
import { createTwelvePressure } from './twelve-council.mjs';
import { createTwelveWild } from './twelve-wild.mjs';

const tables = ['council', 'anchor', 'shift'];
const withoutForecast = createDecider({ ...twelveVersions, predict: () => ({}) });
const camp = role => isWolf(role) ? 'WOLF' : 'GOOD';

// 与跨桌试验使用同一组合成牌。发牌和行为各用独立的域，种子不传给受测席。
function settings(id, table, selfSeat) {
  const draw = label => createHash('sha256').update('wild-pool-v1/' + label + '/' + id).digest().readUInt32LE();
  const behaviorSeed = draw('actor');
  const opponentFactory = table === 'council' ? () => createTwelvePressure(behaviorSeed) :
    () => createTwelveWild(behaviorSeed, table);
  return { seed: draw('deal'), behaviorSeed, selfSeat, opponentFactory };
}

// 整局换策略，或仅在首次普通票调用候选。保持目标时连同原有理由和本席审计一起保留。
function play(config, choose, firstOnly) {
  let opening;
  const game = runTwelveArena({ ...config, decider(view) {
    if (opening || view.pk || view.options[0].actionType !== 'DAY_VOTE') {
      return firstOnly ? decide(view) : choose(view);
    }
    const before = structuredClone(view);
    let decision = choose(view);
    if (firstOnly && choose !== decide) {
      const original = decide(structuredClone(before));
      if (original.audit.selected.target === decision.audit.selected.target) decision = original;
    }
    opening = { view: before, audit: decision.audit };
    return decision;
  } });
  return { game, opening };
}

// 核对实投、警长票权与直接放逐。实际身份与实票只在结算后用于计分。
function score({ game, opening }) {
  const { roles, selfSeat, winner, gap, events } = game;
  const side = camp(roles[selfSeat]);
  const enemy = seat => seat != null && camp(roles[seat]) !== side;
  const end = { winner, gap, won: winner == null || winner === 'DRAW' ? null : winner === side };
  if (!opening) return { ...end, vote: null };
  const { view, audit } = opening;
  const { day } = view;
  const today = events.filter(e => e.day === day);
  const actual = Object.fromEntries(today.filter(e => e.type === 'vote' && e.round === 1).map(e => [e.seat, e.target]));
  const { target, hit, pivotal, exile } = scoreTableAction(view, audit, { roles, actual });
  assert.equal(actual[selfSeat], target);
  const death = today.find(e => e.type === 'death' && e.cause === 'exile');
  assert.equal(exile, death && !death.pk ? death.seat : null);
  return { ...end, vote: { day, target, hit, pivotal, direct: exile, directHit: enemy(exile),
    exile: death?.seat ?? null, exileHit: enemy(death?.seat), runoff: today.some(e => e.type === 'exileRunoff') } };
}

// 只比较后续同日、同轮、同投票人都实际投了的放逐票。另一路消失的窗口不能记作弃票。
function laterVotes(a, b, day) {
  const peers = g => g.events.filter(e => e.type === 'vote' && e.seat !== g.selfSeat &&
    (e.day > day || e.day === day && e.round > 1));
  const index = e => [e.day, e.round, e.seat].join('/');
  const trial = new Map(peers(b).map(e => [index(e), e.target]));
  const shared = peers(a).filter(e => trial.has(index(e)));
  const changes = shared.filter(e => e.target !== trial.get(index(e))).map(e =>
    ({ day: e.day, round: e.round, seat: e.seat, from: e.target, to: trial.get(index(e)) }));
  return { shared: shared.length, changes };
}

export function compareTwelveSeat({ id, table, selfSeat, candidate = withoutForecast, firstOnly = true, verify = false }) {
  assert.ok(tables.includes(table) && Number.isSafeInteger(id) && id >= 0 && id < 2 ** 32, '桌型或副号无效');
  const config = settings(id, table, selfSeat);
  const a = play(config, decide, firstOnly);
  const b = play(config, candidate, firstOnly);
  assert.deepEqual(a.game.roles, b.game.roles);
  const at = a.game.actions.findIndex((x, i) => !isDeepStrictEqual(x, b.game.actions[i]));
  if (at < 0) assert.deepEqual(a.game, b.game);
  else {
    assert.equal(a.game.actions[at].seat, selfSeat);
    assert.equal(b.game.actions[at].seat, selfSeat);
  }
  const base = score(a), trial = score(b);
  const comparable = !!(a.opening && b.opening && a.opening.view.day === b.opening.view.day &&
    isDeepStrictEqual(a.opening.view.alive, b.opening.view.alive));
  if (firstOnly) {
    assert.deepEqual(a.opening?.view, b.opening?.view);
    const peers = g => g.events.filter(e => e.type === 'vote' && e.day === base.vote?.day &&
      e.round === 1 && e.seat !== selfSeat);
    assert.deepEqual(peers(a.game), peers(b.game));
    if (base.vote?.target === trial.vote?.target) assert.deepEqual(a.game, b.game);
    else {
      assert.ok(at >= 0);
      assert.equal(a.game.actions[at].day, base.vote.day);
      assert.equal(a.game.actions[at].round, 1);
      assert.ok(a.game.actions[at].action.actionType.startsWith('DAY_VOTE'));
    }
  }
  if (verify) {
    // 先 B 后 A 全局重演，另用独立创建的原策略走同一替换路径。
    assert.deepEqual(play(config, candidate, firstOnly), b);
    assert.deepEqual(play(config, decide, firstOnly), a);
    assert.deepEqual(play(config, createDecider(twelveVersions), firstOnly), a);
  }
  const { seed, behaviorSeed } = config;
  const later = comparable ? laterVotes(a.game, b.game, base.vote.day) : null;
  return { id, seed, behaviorSeed, table, selfSeat, side: camp(a.game.roles[selfSeat]), comparable, base, trial, later };
}

const count = (rows, predicate) => rows.filter(predicate).length;
const counter = (rows, metric) => ({
  base: count(rows, r => metric(r.base)), trial: count(rows, r => metric(r.trial)),
});

function summarize(rows) {
  const voted = rows.filter(r => r.comparable);
  const changed = voted.filter(r => r.base.vote.target !== r.trial.vote.target);
  const resolved = rows.filter(r => r.base.won !== null && r.trial.won !== null);
  const gain = count(resolved, r => r.trial.won && !r.base.won);
  const loss = count(resolved, r => !r.trial.won && r.base.won);
  return {
    pairs: rows.length, voted: voted.length, changed: changed.length,
    hits: counter(voted, g => g.vote.hit), direct: counter(voted, g => g.vote.directHit),
    exiles: counter(voted, g => g.vote.exileHit), changedExile: count(changed, r => r.base.vote.exile !== r.trial.vote.exile),
    laterPeerChanges: count(changed, r => r.later.changes.length > 0),
    resolved: resolved.length, draws: counter(rows, g => g.winner === 'DRAW'), gaps: counter(rows, g => !!g.gap),
    wins: counter(resolved, g => g.won), gain, loss, net: gain - loss,
    lateFlips: count(changed, r => r.base.vote.exile === r.trial.vote.exile &&
      r.base.won !== null && r.trial.won !== null && r.base.won !== r.trial.won),
  };
}

// 完整一副内的 12 席、三桌共用一个抽样下标。胜差只取两边都分出胜负的配对。
export function pairedSummary(groups) {
  assert.ok(groups.length && groups.every(g => g.length && g.length === groups[0].length));
  const all = summarize(groups.flat());
  const blocks = groups.map(summarize);
  const result = { ...all, deals: blocks.length, netByDeal: blocks.map(b => b.net),
    deltaPP: all.resolved ? 100 * all.net / all.resolved : null };
  if (blocks.length < 2 || all.resolved !== all.pairs) return result;
  const samples = [];
  const random = drawFor(26122651, { options: [{ actionType: 'paired-bootstrap' }] });
  for (let i = 0; i < 10000; i++) {
    let total = 0;
    for (let j = 0; j < blocks.length; j++) {
      const draw = random(i * blocks.length + j);
      total += blocks[Math.floor(draw * blocks.length)].net;
    }
    samples.push(100 * total / all.pairs);
  }
  samples.sort((a, b) => a - b);
  return { ...result, ci95PP: [samples[249], samples[9749]] };
}

export function pairedTwelve({ deals = 1, start = 1, candidate = withoutForecast, firstOnly = true, verify = false } = {}) {
  assert.ok(Number.isSafeInteger(deals) && deals >= 1 && Number.isSafeInteger(start) &&
    start >= 0 && start + deals <= 2 ** 32, '需要合法发牌范围');
  const groups = [];
  for (let id = start; id < start + deals; id++) {
    const rows = [];
    for (const table of tables) for (const selfSeat of twelveSeats) {
      rows.push(compareTwelveSeat({ id, table, selfSeat, candidate, firstOnly, verify }));
    }
    groups.push(rows);
  }
  const split = (field, keys) => Object.fromEntries(keys.map(k =>
    [k, pairedSummary(groups.map(g => g.filter(r => r[field] === k)))]));
  return { firstOnly, verify, all: pairedSummary(groups), byTable: split('table', tables),
    byCamp: split('side', ['GOOD', 'WOLF']), rows: groups.flat() };
}
