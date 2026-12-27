import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { twelveSeats } from '../core/board.mjs';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { runTwelveArena } from './twelve-arena.mjs';

// 对照只改变首日普通放逐这一票。让核心重做排序、理由和审计，后续回合继续运行原策略。
const abstain = createDecider({
  ...twelveVersions, strategyVersion: 'probe-abstain',
  rank: rows => rows.toSorted((a, b) =>
    Number(b.actionType === 'DAY_VOTE_ABSTAIN') - Number(a.actionType === 'DAY_VOTE_ABSTAIN')),
});

const openingVote = v => v.day === 1 && !v.pk && v.options[0].actionType === 'DAY_VOTE';

export function compareTwelveOpening({ seed, selfSeat, behaviorSeed }) {
  let before, original;
  const play = alternative => runTwelveArena({
    seed, selfSeat, behaviorSeed,
    decider(view) {
      if (!openingVote(view)) return decide(view);
      if (!alternative) {
        before = structuredClone(view);
        original = decide(view);
        return original;
      }
      assert.deepEqual(view, before);
      return original.action.actionType === 'DAY_VOTE_ABSTAIN' ? decide(view) : abstain(view);
    },
  });
  const base = play(false);
  const other = play(true);
  assert.deepEqual(base.roles, other.roles);
  const ballots = game => game.events.filter(e => e.type === 'vote' && e.day === 1 && e.round === 1);
  const peers = game => ballots(game).filter(e => e.seat !== selfSeat);
  assert.deepEqual(peers(base), peers(other));
  const target = ballots(base).find(e => e.seat === selfSeat)?.target;
  if (target != null) {
    const i = base.actions.findIndex(a => a.seat === selfSeat && a.action.actionType === 'DAY_VOTE');
    assert.deepEqual(base.actions.slice(0, i), other.actions.slice(0, i));
    assert.equal(other.actions[i].action.actionType, 'DAY_VOTE_ABSTAIN');
  } else assert.deepEqual(base, other);
  return { base, other, target };
}

// 每副牌轮换 12 席，不能把同牌不同席算成独立发牌。合成对手仅用于验证反应和结算。
export function probeTwelveArena(deals = 2) {
  if (!Number.isInteger(deals) || deals < 1 || deals >= 2 ** 32) throw new Error('发牌数无效');
  const result = { deals, pairs: 0, changed: 0, differentDeaths: 0, unresolved: 0, winnerChanges: [] };
  const deaths = game => game.events.filter(e => e.type === 'death');
  for (let seed = 1; seed <= deals; seed++) {
    const behaviorSeed = (seed * 37 + 97) >>> 0;
    for (const selfSeat of twelveSeats) {
      const settings = { seed, behaviorSeed, selfSeat };
      const { base, other, target } = compareTwelveOpening(settings);
      result.pairs++;
      if (target != null) result.changed++;
      if (!isDeepStrictEqual(deaths(base), deaths(other))) result.differentDeaths++;
      if (base.gap || other.gap) result.unresolved++;
      else if (base.winner !== other.winner) {
        result.winnerChanges.push({ ...settings, target, base: base.winner, abstain: other.winner });
      }
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(probeTwelveArena(Number(process.argv[2] ?? 2)), null, 2));
}
