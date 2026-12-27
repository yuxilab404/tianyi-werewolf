import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/engine.mjs';
import { deliver } from '../core/speech.mjs';
import { createTwelveOpponent } from '../evaluation/twelve-opponent.mjs';
import { compareTwelveSpeech, probeTwelveSpeech, scoreTwelveSpeech } from '../evaluation/twelve-speech-probe.mjs';

const small = { seed: 1, behaviorSeed: 901, selfSeat: 7, opponentFactory: () => createTwelveOpponent(901) };

test('独立重跑同策，审批只读公开前缀和原计划投影，副本互不干扰', () => {
  let count = 0;
  const { games, window, selectedKey } = compareTwelveSpeech({
    ...small,
    approved(view, plan) {
      assert(!['role', 'prior', 'privateInfo'].some(k => k in view));
      assert(!['fiction', 'reports', 'potions', 'checks', 'guards'].some(k => k in plan));
      view.events.length = 0;
      return { same: { plan, ...deliver(plan, view.limits.speech) } };
    },
    policy(input) {
      count++;
      assert(!['seed', 'role', 'roles', 'prior', 'audit', 'privateInfo', 'winner'].some(k => k in input));
      assert.equal(input.choices.same.text, input.original.text);
      assert.notEqual(input.choices.same.key, input.original.key);
      assert.equal(input.events.length, input.eventIndex);
      assert(input.events.length > 0);
      assert(!input.events.some(e => e.type === 'vote'));
      input.alive.length = 0;
      return input.choices.same;
    },
  });
  assert.equal(count, 1);
  assert.equal(selectedKey, 'same');
  assert(window.alive.includes(7));
  assert.notEqual(games.policy, games.original);
  assert.deepEqual(games.policy, games.original);
});

test('白狼王合并窗口仅投影公共发言，审批器看不到自爆动作或目标', () => {
  const row = compareTwelveSpeech({
    seed: 1, selfSeat: 6, behaviorSeed: 77, opponentFactory: () => createTwelveOpponent(77),
    approved(view) {
      assert.deepEqual(view.options, [{ actionType: 'DAY_SPEAK', targets: [] }]);
      return {};
    },
    policy: input => input.original,
  });
  assert.equal(row.games.original.roles[6], 'WHITE_WOLF_KING');
  assert.equal(row.selectedKey, 'original');
  assert.deepEqual(row.games.original, row.games.policy);
});

test('拒绝未审批字句、伪造披露和篡改后的交付', () => {
  for (const policy of [() => '另加一句。', input => input.original.text,
    input => ({ ...input.original, text: '改写。' }), () => 'constructor']) {
    assert.throws(() => compareTwelveSpeech({ ...small, policy }), /获准候选键/);
  }
  assert.throws(() => compareTwelveSpeech({ ...small, approved(view, plan) {
    plan.fields.身份声明 = '我是守卫。';
    return { other: { plan, ...deliver(plan, view.limits.speech) } };
  } }), /获准主张/);
  assert.throws(() => compareTwelveSpeech({ ...small, approved: (_, plan) =>
    ({ other: { plan, text: '临时加一句。' } }) }), /实发文字/);
  assert.throws(() => probeTwelveSpeech(0), /发牌范围/);
});

test('未出现指定发言不代入其他轮次，不计为败局', () => {
  const row = compareTwelveSpeech({ ...small, day: 99, policy: () => assert.fail('窗口不存在') });
  assert.equal(row.window, null);
  assert.equal(scoreTwelveSpeech(row), null);
  assert.deepEqual(Object.keys(row.games), ['original']);
});

const mixed = {
  seed: 3, behaviorSeed: 904, day: 2, selfSeat: 9,
  opponentFactory() {
    const opponent = createTwelveOpponent(904);
    return v => v.selfSeat % 2 ? decide(v) : opponent(v);
  },
};

test('同文按审批键取回听众，无主听众不继承旧人选', () => {
  for (const [actor, policy] of [[1, ({ choices }) => choices.myExtra], [null, () => 'myExtra']]) {
    const row = compareTwelveSpeech({
      ...mixed, policy,
      approved(view, plan) {
        return { myExtra: { plan, ...deliver(plan, view.limits.speech), selected: { actor } } };
      },
    });
    assert.equal(row.window.choices.original, row.window.choices.myExtra);
    assert.equal(row.window.listener, 2);
    assert.equal(row.selectedKey, 'myExtra');
    assert.deepEqual(row.audiences, { original: 2, policy: actor });
    const score = scoreTwelveSpeech(row, 'original', 'policy');
    assert.equal(score.listener, actor);
    assert.equal(score.voting, actor != null);
    assert.equal(score.speaking, actor != null);
  }
});

test('单句争票保留同一票向、获准依据、整句边界和等码点阴性对照', () => {
  const row = compareTwelveSpeech(mixed);
  const { games, window: { choices, listener, target, eventIndex } } = row;
  assert.equal(listener, 2);
  assert.equal(target, 8);
  assert.equal(choices.pass, '过。');
  assert.match(choices.generic, /我倾向投8号/);
  assert(!choices.generic.includes('【判断依据】'));
  assert(choices.basis.startsWith(choices.generic));
  assert(choices.directed.startsWith(choices.basis));
  assert.match(choices.directed, /【争票】2号，请对照8号的表态和实投，若改票理由不充分，请考虑投8号/);
  assert.equal([...choices.control].length, [...choices.directed].length);
  assert(!choices.control.includes('2号'));
  for (const [key, game] of Object.entries(games)) {
    assert.equal(game.events[eventIndex].text, choices[key]);
    assert.deepEqual(game.events.slice(0, eventIndex), games.original.events.slice(0, eventIndex));
    assert(game.winner || game.gap);
  }
  const score = scoreTwelveSpeech(row);
  assert.equal(score.listener, listener);
  assert.equal(scoreTwelveSpeech(row, 'original', 'generic').listener, null);
  assert.equal(scoreTwelveSpeech(row, 'original', 'basis').listener, null);
  assert(score.voting);
  assert(score.listenerChanged && score.toward);
  assert(score.won && !score.lost);
  // 保持相同的证据再加入对 2 号的请求，本例中听众已经同向，不能把翻胜单归因于点名。
  const request = scoreTwelveSpeech(row, 'basis', 'directed');
  assert(request.alreadyAligned && !request.listenerChanged);
  assert(!request.laterBallotsChanged && !request.won && !request.lost);
});

// 手工计分夹具只验证计数器，不用来估计听众改票率。
test('严格配对共同机会，单列听众转票、平票、反噬和规则未决', () => {
  const window = { day: 3, round: 1, selfSeat: 1, target: 2, listener: 3, eventIndex: 0,
    alive: [1, 2, 3, 4, 5, 6], sheriffSeat: null };
  function game(changed) {
    const targets = [2, 1, changed ? 2 : 1, 1, 2, 1];
    const events = [
      { type: 'speech', day: 3, round: 1, seat: 1, text: '我倾向投2号。' },
      { type: 'speech', day: 3, round: 1, seat: 3, text: changed ? '我再考虑。' : '过。' },
      ...targets.map((target, i) => ({ type: 'vote', day: 3, round: 1, seat: i + 1, target })),
      ...(changed ? [{ type: 'exileRunoff', day: 3, round: 2, seats: [1, 2] },
        ...[2, 2, 1, 2].map((target, i) => ({ type: 'vote', day: 3, round: 2, seat: i + 3, target }))] : []),
      { type: 'death', cause: 'exile', day: 3, seat: changed ? 2 : 1 },
    ];
    return { events, roles: { 1: 'WOLF' }, winner: changed ? 'WOLF' : 'GOOD' };
  }
  const row = { window, games: { generic: game(false), directed: game(true) } };
  const up = scoreTwelveSpeech(row);
  assert(up.repliedDifferently && up.pivotal && up.diverted && up.toward && up.saved);
  assert(up.runoffChanged && up.exileChanged && up.won && !up.lost);
  assert.equal(up.peerVotesChanged, 1);
  const down = scoreTwelveSpeech({ window, games: { generic: game(true), directed: game(false) } });
  assert(down.away && down.turnedOnSpeaker && down.selfExiled && down.lost);
  row.games.directed = { ...row.games.directed, gap: '未决', winner: null, events: [] };
  const missing = scoreTwelveSpeech(row);
  assert(!missing.voting && !missing.listenerChanged && !missing.speaking && !missing.resolved);
  assert.equal(missing.survivedIntervention, null);
  assert(!missing.saved && !missing.avoidedExile);
  assert(missing.ballotWindowChanged && missing.speechWindowChanged && !missing.won && !missing.lost);
});

test('避免放逐仍可能被带走，次夜死亡不抹去当日存活', () => {
  const window = { day: 3, round: 1, selfSeat: 1, listener: null, target: 2, eventIndex: 0,
    alive: [1, 2, 3, 4, 5, 6], sheriffSeat: null };
  const game = (cause, day) => ({
    events: [{ type: 'speech', day: 3, seat: 1 }, { type: 'death', day, cause, seat: 1 }],
    roles: { 1: 'WOLF' }, winner: 'GOOD', days: day,
  });
  const compare = (cause, day) => scoreTwelveSpeech({ window, games: {
    generic: game('exile', 3), directed: game(cause, day),
  } });
  for (const cause of ['explode', 'selfDestruct', 'shot']) {
    const score = compare(cause, 3);
    assert(score.avoidedExile && !score.saved);
    assert(!score.survivedReference && !score.survivedIntervention);
  }
  const later = compare('night', 4);
  assert(later.avoidedExile && later.survivedIntervention && later.saved);
});
