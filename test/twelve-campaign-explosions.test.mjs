import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';

const roles = {
  1: 'VILLAGER', 2: 'VILLAGER', 3: 'VILLAGER', 4: 'VILLAGER',
  5: 'WOLF', 6: 'WOLF', 7: 'WOLF', 8: 'WHITE_WOLF_KING',
  9: 'WITCH', 10: 'HUNTER', 11: 'SEER', 12: 'GUARD',
};

function campaign({ entrants = [3, 6], knife = 1, target, trigger = 'sheriff-2', pk = false,
  behaviorSeed = 0, withdraw = false, shot, poison, save = false, guard,
  campaignExplosions = true, randomCampaignStart = false } = {}) {
  const seen = [], speeches = [], votes = [], windows = [], guns = [];
  const player = v => {
    const { day, selfSeat, options: [choice], windowKey, sheriffPk, events } = v;
    const type = choice.actionType;
    const reply = (actionType, data = {}) => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const fields = Object.fromEntries(Object.keys(v.limits).map(k => [k,
        actionType === 'WOLF_KING_EXPLODE' ? '仅本席理由' : '核对此轮。']));
      const action = { actionType, actionData, ...fields };
      validateAction(v, action);
      return { action };
    };
    if (selfSeat === 8 && (windowKey?.startsWith('sheriff-') || type === 'SHERIFF_SPEAK')) {
      windows.push(v);
      const menu = v.options.find(o => o.actionType === 'WOLF_KING_EXPLODE');
      if (menu) {
        const publicSpeech = events.filter(e => e.type === 'speech' && e.sheriff && e.round === v.round);
        assert.equal(v.alive.length, 12);
        assert.deepEqual(menu.targets, v.alive.filter(s => s !== selfSeat));
        assert(!events.some(e => ['death', 'sheriffResult'].includes(e.type)));
        assert(!events.some(e => e.type === 'sheriffVote' && e.round === v.round));
        assert.equal(day, 1);
        if (windowKey) assert.equal(windowKey, 'sheriff-' + publicSpeech.length);
        seen.push([v.round, windowKey ?? '合并']);
        if (target && pk === sheriffPk && trigger === (windowKey ?? '合并')) {
          return reply('WOLF_KING_EXPLODE', target);
        }
      }
    }
    switch (type) {
      case 'GUARD_ACT': return guard && day === 1 ? reply(type, guard) : reply('GUARD_PASS');
      case 'WOLF_STRIKE': return reply(type, day === 1 ? knife : choice.targets[0]);
      case 'WITCH_SAVE': return save && day === 1 ? reply(type, knife) : reply('WITCH_SKIP_SAVE');
      case 'WITCH_POISON': return poison && day === 1 ? reply(type, poison) : reply('WITCH_SKIP_POISON');
      case 'SEER_CHECK': return reply('SEER_SKIP_CHECK');
      case 'SHERIFF_JOIN': return reply(entrants.includes(selfSeat) ? type : 'SHERIFF_DECLINE');
      case 'SHERIFF_SPEAK':
        speeches.push(selfSeat);
        return reply(type, sheriffPk ? {} : { withdraw: withdraw && selfSeat === entrants[0] });
      case 'SHERIFF_VOTE':
        votes.push(v.round);
        if (pk && !sheriffPk && selfSeat > 2) return reply(type);
        return reply(type, choice.targets[Number(pk && !sheriffPk && selfSeat === 2)]);
      case 'SHERIFF_ORDER': return reply(type, { direction: 'LEFT' });
      case 'SHERIFF_BADGE': return reply(type, { destroyBadge: true });
      case 'HUNTER_SHOOT':
        guns.push(v);
        return shot ? reply(type, shot) : reply('HUNTER_PASS');
      case 'DAY_VOTE': return reply('DAY_VOTE_ABSTAIN');
      default: return reply(type);
    }
  };
  const game = runTwelveArena({ roles, decider: player, opponentFactory: () => player,
    campaignExplosions, randomCampaignStart, behaviorSeed });
  assert(!JSON.stringify(game.events).includes('仅本席理由'));
  return { game, seen, speeches, votes, windows, guns };
}

for (const pk of [false, true]) {
  test((pk ? '警上 PK ' : '警上') + '最后判断可吞徽，公布夜死并询枪，无遗言和放逐', () => {
    const { game, seen, votes } = campaign({ pk, knife: 10, target: 11, shot: 6 });
    assert.deepEqual(seen, (pk ? [1, 2] : [1]).flatMap(n => [0, 1, 2].map(i => [n, 'sheriff-' + i])));
    assert.deepEqual(votes, pk ? Array(10).fill(1) : []);
    const today = game.events.filter(e => e.day === 1);
    assert.equal(today.find(e => e.type === 'sheriffResult').reason, 'EXPLODE_SWALLOWED');
    assert.deepEqual(today.filter(e => e.type === 'death').map(e => [e.cause, e.seat]),
      [['selfDestruct', 8], ['explode', 11], ['night', 10], ['shot', 6]]);
    assert(!today.some(e => e.type === 'vote' || e.type === 'speech' && !e.sheriff));
    const start = game.actions.findIndex(a => a.action.actionType === 'WOLF_KING_EXPLODE');
    assert.deepEqual(game.actions.slice(start + 1, start + 3).map(a => [a.day, a.action.actionType]),
      [[1, 'HUNTER_SHOOT'], [2, 'GUARD_PASS']]);
  });
}

test('警上非末位合并可自爆，末位合并选择发言不再补问', () => {
  const trials = Array.from({ length: 8 }, (_, behaviorSeed) =>
    campaign({ entrants: [6, 8], behaviorSeed, randomCampaignStart: true }));
  const first = trials.find(r => r.speeches[0] === 8);
  const last = trials.find(r => r.speeches[1] === 8);
  assert.deepEqual(first?.seen, [[1, '合并'], [1, 'sheriff-1'], [1, 'sheriff-2']]);
  assert.deepEqual(last?.seen, [[1, 'sheriff-0'], [1, '合并']]);
  const { game, votes } = campaign({ entrants: [6, 8], trigger: '合并', target: 11 });
  assert.equal(game.events.find(e => e.type === 'sheriffResult').reason, 'EXPLODE_SWALLOWED');
  assert.deepEqual(votes, []);
  assert(!game.events.some(e => e.type === 'speech' && e.seat === 8));
});

test('竞选中夜死王不爆，未公布的夜死目标仍在菜单，选中按不爆处理', () => {
  for (const config of [{ knife: 8 }, { poison: 8 }]) {
    const { seen, speeches } = campaign({ entrants: [6, 8], ...config });
    assert.deepEqual(seen, []);
    assert(speeches.includes(8));
  }
  for (const config of [{ knife: 11 }, { poison: 11 }]) {
    const { game, votes, seen } = campaign({ ...config, trigger: 'sheriff-0', target: 11 });
    assert.equal(seen.length, 3);
    assert.equal(votes.length, 10);
    assert.equal(game.events.find(e => e.type === 'sheriffResult').seat, 3);
    assert(!game.events.some(e => e.cause === 'explode'));
  }
});

test('无人、单人或全员上警均无竞选自爆窗口，退水后保留原发言队列和最终判断', () => {
  for (const entrants of [[], [8], Object.keys(roles).map(Number)]) {
    const { seen, speeches } = campaign({ entrants });
    assert.deepEqual(seen, []);
    assert.deepEqual(speeches, []);
  }
  const { game, seen, votes } = campaign({ withdraw: true, target: 11 });
  assert.deepEqual(seen, [[1, 'sheriff-0'], [1, 'sheriff-1'], [1, 'sheriff-2']]);
  assert.deepEqual(votes, []);
  assert.equal(game.events.find(e => e.type === 'sheriffResult').reason, 'EXPLODE_SWALLOWED');
});

test('合并时误选隐藏夜死席不传播自爆理由，夜死未公布时不猜被爆猎人枪口', () => {
  const own = campaign({ entrants: [6, 8], trigger: '合并', target: 1 });
  assert.match(own.game.gap, /合并窗口/);
  assert.equal(own.game.winner, null);
  assert(!own.game.events.some(e => e.type === 'sheriffResult'));
  assert(!own.game.events.some(e => e.cause === 'explode'));
  const gun = campaign({ target: 10 });
  assert.match(gun.game.gap, /未公布的夜死/);
  assert.equal(gun.game.winner, null);
  assert.equal(gun.game.events.at(-1).reason, 'EXPLODE_SWALLOWED');
  assert.deepEqual(gun.game.events.filter(e => e.type === 'death').map(e => e.seat), [8, 10]);
  assert(!gun.game.actions.some(a => a.action.actionType.startsWith('HUNTER_')));
});

test('两开关互不依赖，关闭自爆时不增加王窗口，关闭抽签时仍按席号发言', () => {
  for (const bad of [0, 1, null, 'false']) {
    assert.throws(() => runTwelveArena({ campaignExplosions: bad }), /布尔/);
    assert.throws(() => runTwelveArena({ randomCampaignStart: bad }), /布尔/);
  }
  const entrants = [3, 6, 8];
  for (const randomCampaignStart of [false, true]) {
    const off = campaign({ entrants, campaignExplosions: false, randomCampaignStart });
    const on = campaign({ entrants, randomCampaignStart });
    assert.equal(off.seen.length, 0);
    assert.equal(off.windows.length, 1);
    assert.deepEqual(off.windows[0].options.map(o => o.actionType), ['SHERIFF_SPEAK']);
    assert.deepEqual(off.speeches, on.speeches);
    if (!randomCampaignStart) assert.deepEqual(off.speeches, entrants);
    assert.deepEqual(off.game.events, on.game.events);
    const ballot = on.game.actions.findIndex(a => a.action.actionType === 'SHERIFF_VOTE');
    assert(ballot >= 0);
    assert.deepEqual(off.game.actions, on.game.actions.filter((a, i) =>
      i >= ballot || a.action.actionType !== 'WOLF_KING_PASS'));
  }
});

test('首夜结果不写入王的视图，末问选同一席，按刀毒与守救实际效力分流', () => {
  const play = extra => campaign({ knife: 11, target: 11, pk: true, ...extra });
  const dead = play({});
  for (const config of [{ guard: 11 }, { save: true }, { guard: 11, save: true },
    { guard: 11, poison: 11 }, { poison: 10 }]) {
    const trial = play(config);
    assert.deepEqual(trial.windows, dead.windows);
    const hit = Boolean(config.guard) !== Boolean(config.save) && config.poison !== 11;
    assert.equal(trial.game.events.some(e => e.reason === 'EXPLODE_SWALLOWED'), hit);
    assert.equal(trial.game.events.some(e => e.cause === 'explode'), hit);
    assert.equal(trial.votes.length, hit ? 10 : 20);
    assert.equal(trial.game.gap, null);
  }
});

test('白狼王退水仍有警上 PK 判断，首投和候选可见，复投不可见', () => {
  const { windows, game, votes } = campaign({ entrants: [8, 3, 6], withdraw: true, pk: true,
    trigger: 'sheriff-1', target: 11 });
  const last = windows.at(-1);
  assert.deepEqual(last.sheriffEntrants, [3, 6, 8]);
  assert.deepEqual(last.sheriffCandidates, [3, 6]);
  assert.equal(last.sheriffPk, true);
  assert.equal(last.pk, false);
  assert.equal(last.windowKey, 'sheriff-1');
  assert.deepEqual(votes, Array(9).fill(1));
  assert.equal(last.events.filter(e => e.type === 'sheriffVote').length, 9);
  assert(last.events.some(e => e.type === 'sheriffWithdraw' && e.seat === 8));
  assert(!last.events.some(e => e.type === 'sheriffVote' && e.seat === 8));
  assert.equal(game.events.find(e => e.type === 'sheriffResult').reason, 'EXPLODE_SWALLOWED');
});

test('警上 PK 合并只能发言或自爆，不能退水，末位不再补问', () => {
  for (const target of [undefined, 11, 1]) {
    const { seen, windows, votes, game } = campaign({ entrants: [6, 8], pk: true, trigger: '合并', target });
    assert.deepEqual(seen, [[1, 'sheriff-0'], [1, '合并'], [2, 'sheriff-0'], [2, '合并']]);
    const last = windows.at(-1);
    assert.deepEqual(last.options.map(o => o.actionType), ['SHERIFF_SPEAK', 'WOLF_KING_EXPLODE']);
    assert.deepEqual(last.options[0].actionDataSchema.properties, {});
    assert.equal(votes.length, target ? 10 : 20);
    assert.equal(game.events.some(e => e.type === 'speech' && e.round === 2 && e.seat === 8), !target);
    assert.equal(game.events.some(e => e.reason === 'EXPLODE_SWALLOWED'), target === 11);
    assert.equal(Boolean(game.gap), target === 1);
  }
});

test('白狼王被刀时守或救可恢复发动资格，同守同救仍夜死且可投警长票', () => {
  for (const config of [{}, { guard: 8 }, { save: true }, { guard: 8, save: true }]) {
    const { seen, game } = campaign({ knife: 8, target: 11, ...config });
    const eligible = Boolean(config.guard) !== Boolean(config.save);
    assert.equal(Boolean(seen.length), eligible);
    assert.equal(game.events.some(e => e.reason === 'EXPLODE_SWALLOWED'), eligible);
    assert.equal(game.events.some(e => e.type === 'sheriffVote' && e.seat === 8), !eligible);
    assert.equal(game.events.some(e => e.cause === 'night' && e.seat === 8), !eligible);
  }
});

test('首夜毒猎人或刀毒同中，吞徽仍公布死讯，不翻牌、问枪或留遗言', () => {
  for (const knife of [1, 10]) {
    const { guns, game } = campaign({ knife, poison: 10, target: 11 });
    const today = game.events.filter(e => e.day === 1);
    assert.equal(guns.length, 0);
    assert.equal(today.filter(e => e.cause === 'night' && e.seat === 10).length, 1);
    assert(!today.some(e => e.role === 'HUNTER' || e.lastWord || e.type === 'vote'));
    assert.equal(today.find(e => e.type === 'sheriffResult').reason, 'EXPLODE_SWALLOWED');
    assert.equal(game.gap, null);
  }
});

test('平安夜警选带猎人，枪口只看已公布的出局，吞徽和天亮信息尚不可见', () => {
  for (const pk of [false, true]) {
    const { guns: [view], game } = campaign({ pk, target: 10, save: true, shot: 5 });
    assert.deepEqual(view.reportedAlive, Object.keys(roles).map(Number));
    assert.deepEqual(view.alive, view.reportedAlive.filter(s => s !== 8 && s !== 10));
    assert.deepEqual(view.options[0].targets, view.alive);
    assert.equal(view.sheriffSeat, undefined);
    assert.deepEqual(view.events.filter(e => e.type === 'death').map(e => e.seat), [8, 10]);
    assert(!view.events.some(e => ['peacefulNight', 'sheriffResult', 'hunterResult'].includes(e.type)));
    assert.deepEqual(game.events.filter(e => e.day === 1).slice(-4).map(e => e.type),
      ['hunterResult', 'death', 'sheriffResult', 'peacefulNight']);
    assert(!game.events.some(e => e.day === 1 && (e.lastWord || e.type === 'vote')));
    assert.equal(game.gap, null);
  }
});
