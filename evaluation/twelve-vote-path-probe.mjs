// 两组纯合成反例。干预票序列在运行前固定，后续所有席各自按同一策略继续。
// 每题另复演两条完整的本席行动轨迹。不会用发牌结果选择动作。
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePressure } from './twelve-council.mjs';
import { isWolf } from '../core/board.mjs';

const fixtures = [
  { seed: 9137758, behaviorSeed: 529516, selfSeat: 6, day: 3, left: [10, 2, 7, 1, 3], right: [10, 2, 1] },
  { seed: 9137807, behaviorSeed: 533583, selfSeat: 7, day: 1, left: [9, 9, 9, 3, 12, 4], right: [1, 5, 10] },
];
function run({ seed, behaviorSeed, selfSeat, day }, sequence, full, edit) {
  const opponentFactory = () => {
    const choose = createTwelvePressure(behaviorSeed, { seats: 6, distancing: true });
    return view => {
      const result = choose(view);
      if (edit && view.day === edit.day && view.selfSeat === edit.seat && view.round === 1 &&
          view.options[0].actionType === (edit.lastWord ? 'LAST_WORD' : 'DAY_SPEAK')) {
        result.action.speech = edit.text;
        edit.applied++;
      }
      return result;
    };
  };
  const continuePlaying = opponentFactory();
  const decider = view => {
    if (view.options[0].actionType !== 'DAY_VOTE' || view.pk || !full && view.day > day) return continuePlaying(view);
    const targetSeat = sequence[view.day - 1];
    assert(view.options[0].targets.includes(targetSeat));
    assert(!view.events.some(e => e.type === 'vote' && e.day === view.day));
    return { action: { actionType: 'DAY_VOTE', actionData: { targetSeat }, voteReason: '按本席已知信息投票。' } };
  };
  return runTwelveArena({ seed, behaviorSeed, selfSeat, decider, opponentFactory });
}
function compare(fixture, full) {
  const { selfSeat, day, left, right } = fixture;
  const a = run(fixture, left, full);
  const b = run(fixture, right, full);
  assert.deepEqual(a.roles, b.roles);
  assert(!isWolf(a.roles[selfSeat]));
  const before = x => x.events.filter(e => e.day <= day);
  const mine = e => e.type === 'vote' && e.seat === selfSeat && e.day === day && e.round === 1;
  const others = game => game.events.slice(0, game.events.findIndex(e => e.day === day && e.cause === 'exile') + 1)
    .filter(e => !mine(e));
  assert.deepEqual(others(a), others(b));
  const voted = game => before(game).find(mine).target;
  assert.notEqual(voted(a), voted(b));
  const out = game => before(game).find(e => e.day === day && e.cause === 'exile').seat;
  assert.equal(out(a), out(b));
  assert(isWolf(a.roles[out(a)]));
  const first = a.events.findIndex((e, i) => e.day >= day && !mine(e) && !isDeepStrictEqual(e, b.events[i]));
  assert.deepEqual([a.winner, b.winner], ['GOOD', 'WOLF']);
  assert.equal(a.events[first].type, 'speech');
  assert.equal(b.events[first].seat, a.events[first].seat);
  const later = game => {
    const next = game.events.filter(e => e.day === day + 1);
    const votes = next.filter(e => e.type === 'vote' && e.round === 1);
    const exile = next.find(e => e.cause === 'exile')?.seat ?? null;
    const speaker = a.events[first].seat;
    return { winner: game.winner, nextExile: exile, speakerVote: votes.find(e => e.seat === speaker)?.target ?? null };
  };
  const swap = (game, sequence) => {
    // 只交换两条合成轨迹的第一处公开发言差异，检验这句话是否足以解释翻盘。
    const edit = { ...game.events[first], applied: 0 };
    const counter = run(fixture, sequence, false, edit);
    assert.equal(edit.applied, 1);
    assert.deepEqual(others(a), others(counter));
    return later(counter);
  };
  const changed = game => game.events[first] && { day: game.events[first].day, type: game.events[first].type,
    seat: game.events[first].seat, target: game.events[first].target, text: game.events[first].text };
  const results = [a, b].map(game => ({ vote: voted(game), hit: isWolf(game.roles[voted(game)]),
    sameDayExile: out(game), firstLaterDifference: changed(game), ...later(game) }));
  const swapped = full ? undefined : [swap(b, left), swap(a, right)];
  if (swapped) assert.deepEqual(swapped.map(s => s.winner), day === 3 ? ['GOOD', 'WOLF'] : ['WOLF', 'WOLF']);
  return { seed: fixture.seed, selfSeat, day, full, results, swapped };
}
for (const fixture of fixtures) for (const full of [true, false]) console.log(JSON.stringify(compare(fixture, full)));
