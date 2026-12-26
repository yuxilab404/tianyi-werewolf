import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { isWolf, twelveSeats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';
import { createTwelvePool } from './twelve-pool.mjs';

export function pairedDeal(i) {
  return { seed: 3517001 + i, behaviorSeed: (75431 + 101 * i) >>> 0,
    wolfPool: i % 4 < 2 ? 'original' : 'mixed' };
}

export const controls = ['original', 'mixed', 'control'];
export const treatments = ['council', 'newOriginal', 'newMixed', 'noCheckLink', 'noHistory', 'noRally',
  'noLastWords', 'noDisclosure', 'noStrikeFollow', 'SEER', 'VILLAGER', 'WITCH', 'HUNTER', 'GUARD'];

export function score(game) {
  const { roles, events, actions, days, strikes, winner, gap } = game;
  const wolf = seat => isWolf(roles[seat]);
  const stats = { days };
  const add = (key, x = 1) => { stats[key] = (stats[key] ?? 0) + x; };
  if (winner === 'WOLF') add(game.alive.some(s => roles[s] === 'VILLAGER') ? 'cleanGods' : 'cleanTown');
  for (const s of game.alive) add('survive_' + roles[s]);
  for (const e of events) {
    if (e.type === 'death') {
      add(e.cause);
      add(e.cause + '_' + roles[e.seat]);
      if (wolf(e.seat)) add(e.cause + 'Wolf');
      if (e.day === 1 && e.cause === 'exile') add(wolf(e.seat) ? 'firstWolf' : 'firstGood');
      if (e.cause === 'night' && roles[e.seat] === 'SEER' && e.day === 2) add('d2SeerDeath');
    }
    if (e.lastWord && e.type === 'speech') add('words');
    if (e.type === 'vote' && e.round === 1) {
      const role = roles[e.seat];
      for (const kind of [role, wolf(e.seat) ? 'Wolf' : 'Good', (wolf(e.seat) ? 'Wolf' : 'Good') + (e.day === 1 ? '1' : 'Later')]) {
        add(kind + 'Votes');
        if (wolf(e.target)) add(kind + 'VsWolf');
      }
    }
    if (e.type === 'sheriffResult' && e.seat) add('sheriff_' + roles[e.seat]);
  }
  for (const { action, day } of actions) {
    const key = action.actionType, s = action.actionData.targetSeat;
    if (['SEER_CHECK', 'HUNTER_SHOOT', 'WITCH_POISON', 'GUARD_ACT', 'WITCH_SAVE'].includes(key)) {
      add(key);
      if (wolf(s)) add(key + 'Wolf');
      if (key === 'GUARD_ACT' && s === strikes[day - 1]) add('guarded');
    }
  }
  for (let day = 1; day <= days; day++) {
    const first = events.filter(e => e.type === 'vote' && e.round === 1 && e.day === day);
    for (const faction of [false, true]) {
      const voters = first.filter(e => wolf(e.seat) === faction);
      if (!voters.length) continue;
      const label = faction ? 'wolf' : 'good';
      const peak = Math.max(...twelveSeats.map(s => voters.filter(e => e.target === s).length));
      add(label + 'Rounds');
      add(label + 'Focus', peak / voters.length);
    }
    const strikesToday = actions.filter(a => a.day === day && a.action.actionType === 'WOLF_STRIKE');
    const later = strikesToday.filter(a => a.round === 2);
    if (later.length) {
      add('strikeRunoff');
      if (new Set(later.map(a => a.action.actionData.targetSeat)).size === 1) add('strikeUnified');
    }
    if (day === 2 && roles[strikes[day - 1]] === 'SEER') add('d2SeerStrike');
  }
  return { winner, gap, stats };
}

// 各席只从裁判接收当时的视图。分组由局前条件确定，严禁把发牌表交给工厂。
function run(i, variant, make, engine = false) {
  const { seed, behaviorSeed, wolfPool } = pairedDeal(i);
  const choose = () => {
    const original = createTwelveOpponent(behaviorSeed), mixed = createTwelvePool(behaviorSeed);
    if (variant === 'original') return original;
    if (variant === 'mixed') return mixed;
    const wolves = variant === 'newOriginal' ? 'original' : variant === 'newMixed' ? 'mixed' : wolfPool;
    const options = { wolves, omit: variant };
    const council = variant === 'control' ? null : make(behaviorSeed, options);
    return view => {
      if (variant === 'control') return isWolf(view.role) && wolves === 'original' ? original(view) : mixed(view);
      if (view.role === variant) return mixed(view);
      return council(view);
    };
  };
  const selfSeat = 1 + i % 12;
  const game = runTwelveArena({ seed, behaviorSeed, selfSeat, decider: engine ? decide : choose(), opponentFactory: choose });
  return { i, variant, self: game.roles[selfSeat], deck: Object.values(game.roles).join('/'), ...score(game) };
}

export async function probe(section = 'all', emit = row => process.stdout.write(JSON.stringify(row) + '\n')) {
  assert(['controls', 'treatments', 'all', 'engine'].includes(section));
  const engine = section === 'engine';
  const make = section === 'controls' ? null : (await import('./twelve-council.mjs')).createTwelveCouncil;
  const variants = section === 'controls' ? controls : section === 'treatments' ? treatments :
    engine ? [...controls, 'council'] : [...controls, ...treatments];
  for (let i = 0; i < (engine ? 24 : 192); i++) {
    let first, previous;
    for (const variant of variants) {
      const row = run(i, variant, make, engine);
      if (first) assert.equal(first.deck, row.deck);
      else first = row;
      if (!engine && variant === 'control' && pairedDeal(i).wolfPool === 'mixed') {
        // 此层 mixed 与 control 配置相同，专门复跑以核查确定性。
        assert.equal(row.winner, previous.winner);
        assert.deepEqual(row.stats, previous.stats);
      }
      emit(row);
      previous = row;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await probe(process.argv[2]);
