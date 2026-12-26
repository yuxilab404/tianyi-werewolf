import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { dealTwelve, runTwelveArena } from '../evaluation/twelve-arena.mjs';

const roles = {
  1: 'VILLAGER', 2: 'VILLAGER', 3: 'VILLAGER', 4: 'VILLAGER',
  5: 'WOLF', 6: 'WOLF', 7: 'WOLF', 8: 'WHITE_WOLF_KING',
  9: 'WITCH', 10: 'HUNTER', 11: 'SEER', 12: 'GUARD',
};

test('单席配对使用裁判原发牌顺序，各策略没有共享可写的身份表', () => {
  for (const seed of [0, 713, 2 ** 32 - 1]) {
    const cards = dealTwelve(seed);
    const copy = dealTwelve(seed);
    assert.deepEqual(copy, cards);
    assert.deepEqual(Object.values(cards).sort(), Object.values(roles).sort());
    cards[1] = '更改';
    assert.deepEqual(dealTwelve(seed), copy);
    assert.deepEqual(runTwelveArena({ seed }).roles, copy);
  }
  for (const invalid of [-1, 2 ** 32, 3.5, '4', undefined]) {
    assert.throws(() => dealTwelve(invalid), /种子/);
  }
});

// 前两天各刀一民、放逐一狼。第三天只在当前轮最后一席的公开发言出现后尝试自爆。
function play({ pair, sheriff, explode } = {}) {
  const windows = [];
  const player = v => {
    const { day, selfSeat, pk, options, events } = v;
    const type = options[0].actionType;
    const reply = (actionType, data = {}) => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const fields = Object.fromEntries(Object.keys(v.limits).map(k => [k, '核对此轮。']));
      const action = { actionType, actionData, ...fields };
      validateAction(v, action);
      return { action };
    };
    switch (type) {
      case 'GUARD_ACT': return day === 4 ? reply(type, 4) : reply('GUARD_PASS');
      case 'WOLF_STRIKE': return reply(type, options[0].targets[0]);
      case 'WITCH_SAVE': return reply('WITCH_SKIP_SAVE');
      case 'WITCH_POISON': return reply('WITCH_SKIP_POISON');
      case 'SEER_CHECK': return reply('SEER_SKIP_CHECK');
      case 'SHERIFF_JOIN': return reply(selfSeat === sheriff ? type : 'SHERIFF_DECLINE');
      case 'SHERIFF_ORDER': return reply(type, { direction: 'LEFT' });
      case 'SHERIFF_BADGE': return reply(type, 11);
      case 'HUNTER_SHOOT': return reply(type, 9);
      case 'DAY_VOTE':
        if (day === 3 && pair && !pk) {
          if (selfSeat === 4 || selfSeat === 7) return reply(type, pair[Number(selfSeat === 7)]);
          return reply('DAY_VOTE_ABSTAIN');
        }
        if (pk) return reply(type, v.pkSeats.includes(8) ? 8 : v.pkSeats.at(-1));
        return reply(type, day < 3 ? day + 4 : day === 3 ? 8 : 7);
      case 'WOLF_KING_PASS':
      case 'DAY_SPEAK': {
        if (day !== 3 || selfSeat !== 8) return reply(type);
        const spoken = events.filter(e => e.day === day && e.type === 'speech' && !e.lastWord &&
          !e.sheriff && e.round === v.round).map(e => e.seat);
        windows.push({ pk, key: v.windowKey ?? '合并', spoken });
        assert(!events.some(e => e.day === day && e.type === 'vote' && e.round === v.round));
        assert.deepEqual(options.map(o => o.actionType), [type, 'WOLF_KING_EXPLODE']);
        if (explode && pk === !!pair && spoken.length === (pk ? v.pkSeats : v.alive).length) {
          return reply('WOLF_KING_EXPLODE', explode);
        }
        return reply(type);
      }
      default: return reply(type);
    }
  };
  const game = runTwelveArena({ roles, decider: player, opponentFactory: () => player });
  return { game, windows };
}

for (const pair of [undefined, [8, 10]]) {
  test((pair ? '放逐 PK ' : '普通白天') + '末席说完后王能改选自爆屠边，未爆则进入投票', () => {
    const pass = play({ pair });
    const blast = play({ pair, explode: 4 });
    const { game, windows } = blast;
    assert.deepEqual(windows, pass.windows);
    const spoken = pair ?? [4, 7, 8, 9, 10, 11, 12];
    assert.deepEqual(windows.at(-1), { pk: !!pair, key: 'day-' + spoken.length, spoken });
    assert.equal(pass.game.winner, 'GOOD');
    assert.equal(game.winner, 'WOLF');
    assert.equal(game.days, 3);
    assert.equal(game.actions.at(-1).action.actionType, 'WOLF_KING_EXPLODE');
    assert.deepEqual(game.actions.slice(0, -1), pass.game.actions.slice(0, game.actions.length - 1));
    assert.equal(pass.game.actions[game.actions.length - 1].action.actionType, 'WOLF_KING_PASS');
    assert.equal(pass.game.actions[game.actions.length].action.actionType, 'DAY_VOTE');
  });
}

test('警长是王，普通轮和放逐 PK 均在末位合并过，不再补问', () => {
  const { windows } = play({ sheriff: 8, pair: [7, 8] });
  assert.deepEqual(windows.map(w => w.key),
    ['day-0', 'day-1', 'day-2', 'day-3', 'day-4', 'day-5', '合并', 'day-0', '合并']);
});

test('王不在 PK 台也能听完再爆，枪杀警长后交徽，跳过遗言和复投', () => {
  const { game, windows } = play({ sheriff: 9, pair: [9, 11], explode: 10 });
  assert.deepEqual(windows.filter(w => w.pk).map(w => w.key), ['day-0', 'day-1', 'day-2']);
  const start = game.actions.findIndex(a => a.action.actionType === 'WOLF_KING_EXPLODE');
  assert(start >= 0);
  const next = game.actions.slice(start + 1, start + 4);
  assert.deepEqual(next.map(a => [a.seat, a.action.actionType]),
    [[10, 'HUNTER_SHOOT'], [9, 'SHERIFF_BADGE'], [12, 'GUARD_ACT']]);
  assert.equal(next[2].day, 4);
  assert(!game.events.some(e => e.day === 3 && (e.lastWord || e.type === 'vote' && e.round === 2)));
});
