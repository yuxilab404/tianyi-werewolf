import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { isWolf, twelveSeats as seats } from '../core/board.mjs';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { compareTwelveOpening } from '../evaluation/twelve-arena-probe.mjs';

const roles = {
  1: 'VILLAGER', 2: 'VILLAGER', 3: 'VILLAGER', 4: 'VILLAGER',
  5: 'WOLF', 6: 'WOLF', 7: 'WOLF', 8: 'WHITE_WOLF_KING',
  9: 'WITCH', 10: 'HUNTER', 11: 'SEER', 12: 'GUARD',
};

function submit(v, actionType, data = {}, text = '核对本轮公开信息。') {
  const actionData = typeof data === 'number' ? { targetSeat: data } : data;
  const fields = Object.fromEntries(Object.keys(v.limits).map(key => [key, text]));
  return { action: { actionType, actionData, ...fields } };
}

// 固定合成选择，不看其他人的身份、同轮票型或未来。只在感兴趣的窗口替换此策略。
function defaults(v) {
  const { options: [{ actionType, targets }] } = v;
  switch (actionType) {
    case 'GUARD_ACT': return submit(v, 'GUARD_PASS');
    case 'WOLF_STRIKE': return submit(v, actionType, targets[0]);
    case 'WITCH_SAVE': return submit(v, 'WITCH_SKIP_SAVE');
    case 'WITCH_POISON': return submit(v, 'WITCH_SKIP_POISON');
    case 'SEER_CHECK': return submit(v, 'SEER_SKIP_CHECK');
    case 'SHERIFF_JOIN': return submit(v, 'SHERIFF_DECLINE');
    case 'DAY_VOTE': return submit(v, 'DAY_VOTE_ABSTAIN');
    case 'HUNTER_SHOOT': return submit(v, 'HUNTER_PASS');
    case 'SHERIFF_ORDER': return submit(v, actionType, { direction: 'LEFT' });
    case 'SHERIFF_BADGE': return submit(v, actionType, { destroyBadge: true });
    default: return submit(v, actionType);
  }
}

function fixture(control) {
  const player = v => {
    const result = control(v, v.options[0].actionType) ?? defaults(v);
    validateAction(v, result.action);
    return result;
  };
  return runTwelveArena({ roles, selfSeat: 1, decider: player, opponentFactory: () => player });
}

test('首夜警选先于死讯，夜死逐次判胜，屠民后立即结束', () => {
  const game = fixture((v, type) => {
    if (type === 'SHERIFF_JOIN') {
      assert.deepEqual(v.alive, seats);
      assert.deepEqual(v.events, []);
    }
  });
  assert.equal(game.winner, 'WOLF');
  assert.equal(game.days, 4);
  assert.deepEqual(game.events.filter(e => e.type === 'death').map(e => e.seat), [1, 2, 3, 4]);
  assert.deepEqual(game.events.filter(e => e.lastWord).map(e => e.seat), [1]);
  assert.equal(game.events.at(-1).type, 'death');
});

test('警选退水不恢复票权，警选 PK 胜者的半票能放逐猎人，开枪和遗言后才交徽', () => {
  const game = fixture((v, type) => {
    const { selfSeat: s, events } = v;
    if (type === 'SHERIFF_JOIN' && [6, 7, 9, 10].includes(s)) return submit(v, type);
    if (type === 'SHERIFF_SPEAK') {
      if (v.sheriffPk) {
        assert.deepEqual(v.sheriffCandidates, [6, 7]);
        assert.equal(events.filter(e => e.type === 'sheriffVote').length, 8);
        return submit(v, type);
      }
      return submit(v, type, { withdraw: s >= 9 });
    }
    if (type === 'SHERIFF_VOTE') {
      assert(![6, 7, 9, 10].includes(s));
      assert.deepEqual(v.options[0].targets, [6, 7]);
      assert(!events.some(e => e.type === 'sheriffVote' && e.round === v.round));
      assert(!events.some(e => e.type === 'death'));
      return submit(v, type, v.sheriffPk || s > 4 ? 7 : 6);
    }
    if (v.day !== 1 && type !== 'SHERIFF_BADGE') return;
    if (type === 'DAY_VOTE' && (s === 2 || s === 7)) return submit(v, type, s === 7 ? 10 : 5);
    if (type === 'HUNTER_SHOOT') {
      assert.equal(events.at(-1).role, 'HUNTER');
      return submit(v, type, 7);
    }
    if (type === 'SHERIFF_BADGE') {
      assert.equal(s, 7);
      assert.equal(v.day, null);
      assert.equal(v.phase, null);
      assert.deepEqual(events.filter(e => e.lastWord).map(e => e.seat), [1, 10, 7]);
      assert(!v.options[0].targets.some(t => t === 7 || t === 10));
      return submit(v, type, 11);
    }
  });
  const today = game.events.filter(e => e.day === 1);
  assert.equal(today.find(e => e.type === 'sheriffResult').seat, 7);
  assert.equal(today.filter(e => e.type === 'speech' && !e.sheriff && !e.lastWord).at(-1).seat, 7);
  assert.deepEqual(today.filter(e => e.type === 'death').map(e => e.cause), ['night', 'exile', 'shot']);
  assert.equal(today.at(-1).target, 11);
  assert.equal(game.events.find(e => e.day === 2 && e.type === 'sheriffOrder').seat, 11);
});

test('普通放逐的两轮票均隔离，同票复投不让候选再投，重平、全平和弃票均不放逐', () => {
  const game = fixture((v, type) => {
    const { day, round, selfSeat: s, pk, events } = v;
    if (type === 'DAY_VOTE') {
      assert(!events.some(e => e.type === 'vote' && e.day === day && e.round === round));
      if (pk) {
        assert.equal(day, 1);
        assert.equal(events.filter(e => e.type === 'vote').length, 11);
        assert.deepEqual(v.options[0].targets, [5, 6]);
        assert(!v.pkSeats.includes(s));
      }
      if (day === 1 && (s === 2 || s === 3)) return submit(v, type, s + 3);
      if (day === 2) return submit(v, type, s);
    }
  });
  assert.deepEqual(game.events.filter(e => e.type === 'speech' && e.round === 2).map(e => e.seat), [5, 6]);
  assert.equal(game.events.filter(e => e.type === 'vote' && e.round === 2).length, 9);
  assert.deepEqual(game.events.filter(e => e.type === 'noExile').map(e => e.reason), ['tie', 'tie', 'noVotes']);
});

test('夜间同步，守救相撞触发晨枪，毒口压枪，解药用尽后不交付刀口', () => {
  function run(poison) {
    return fixture((v, type) => {
      if (v.day !== 1) {
        if (type === 'GUARD_ACT' && v.day === 2) assert.equal(v.privateInfo.guards[0].seat, 10);
        if (type === 'WITCH_POISON') {
          assert(!poison);
          assert.equal(v.privateInfo.victim, null);
          assert.equal(v.privateInfo.attackReported, true);
        }
        return;
      }
      if (type === 'WOLF_STRIKE' || type === 'GUARD_ACT') return submit(v, type, 10);
      if (type === 'WITCH_SAVE') {
        assert.equal(v.privateInfo.victim, 10);
        if (!poison) return submit(v, type, 10);
      }
      if (type === 'WITCH_POISON') return submit(v, type, 10);
      if (type === 'HUNTER_SHOOT') return submit(v, type, 5);
    });
  }
  const saved = run(false);
  assert.deepEqual(saved.events.filter(e => e.lastWord).map(e => e.seat), [10, 5]);
  assert.equal(saved.events.find(e => e.type === 'hunterResult').target, 5);
  assert(saved.actions.some(e => e.day === 2 && e.action.actionType === 'WITCH_SKIP_POISON'));
  const poisoned = run(true);
  assert.deepEqual(poisoned.events.filter(e => e.lastWord).map(e => e.seat), [10]);
  assert(!poisoned.events.some(e => e.type === 'reveal'));
});

test('刀毒同目标只死一次，猎人被毒不翻牌，女巫非首夜不能自救', () => {
  const game = fixture((v, type) => {
    if (v.day === 1 && ['WOLF_STRIKE', 'WITCH_POISON'].includes(type)) return submit(v, type, 10);
    if (v.day === 2 && type === 'WOLF_STRIKE') return submit(v, type, 9);
    if (v.day === 2 && v.role === 'WITCH') {
      assert.deepEqual(v.options.map(o => o.actionType), ['WITCH_SKIP_SAVE']);
    }
  });
  assert.equal(game.events.filter(e => e.type === 'death' && e.seat === 10).length, 1);
  assert(!game.events.some(e => e.type === 'reveal'));
  assert(game.actions.some(e => e.day === 2 && e.action.actionType === 'WITCH_SKIP_SAVE'));
});

test('首夜不计无死亡轮次，守卫不能连守，连续三次白天到次晨无人出局判和', () => {
  const game = fixture((v, type) => {
    const target = v.day % 2 ? 1 : 2;
    if (type === 'GUARD_ACT' && v.day > 1) {
      assert.deepEqual(v.options[0].targets, seats.filter(s => s !== 3 - target));
    }
    if (['GUARD_ACT', 'WOLF_STRIKE'].includes(type)) return submit(v, type, target);
  });
  assert.equal(game.winner, 'DRAW');
  assert.equal(game.days, 4);
  assert.deepEqual(game.alive, seats);
  assert.equal(game.events.filter(e => e.type === 'noExile').length, 3);
});

test('狼刀已判胜就不结算毒药，末狼自爆同时屠边则单列未核实', () => {
  function run(knife) {
    return fixture((v, type) => {
      if (v.day < 4) {
        if (type === 'DAY_VOTE') return submit(v, type, v.day + 4);
      } else if (knife) {
        if (type === 'WOLF_STRIKE') return submit(v, type, knife);
        if (type === 'WITCH_POISON') return submit(v, type, knife === 8 ? 4 : 8);
      } else {
        if (type === 'WITCH_SAVE') return submit(v, type, 4);
        if (v.role === 'WHITE_WOLF_KING' && v.phase === 'day') return submit(v, 'WOLF_KING_EXPLODE', 4);
      }
    });
  }
  const good = run(8), wolf = run(4);
  assert.equal(good.winner, 'GOOD');
  assert.equal(wolf.winner, 'WOLF');
  for (const [game, knife, poison] of [[good, 8, 4], [wolf, 4, 8]]) {
    assert.deepEqual(game.events.filter(e => e.day === 4 && e.type === 'death').map(e => e.seat), [knife]);
    assert(game.alive.includes(poison));
  }
  const unresolved = run(null);
  assert.equal(unresolved.winner, null);
  assert.match(unresolved.gap, /末狼自爆/);
});

test('放逐 PK 自爆带走猎人，整条链无遗言、无复投', () => {
  const game = fixture((v, type) => {
    if (v.day !== 1) return;
    if (type === 'DAY_VOTE' && [2, 3].includes(v.selfSeat)) return submit(v, type, v.selfSeat + 3);
    if (v.pk && v.role === 'WHITE_WOLF_KING') return submit(v, 'WOLF_KING_EXPLODE', 10);
    if (type === 'HUNTER_SHOOT') return submit(v, type, 7);
  });
  const today = game.events.filter(e => e.day === 1);
  assert.deepEqual(today.filter(e => e.type === 'death').map(e => e.seat), [1, 8, 10, 7]);
  assert.deepEqual(today.filter(e => e.lastWord).map(e => e.seat), [1]);
  assert(!today.some(e => e.type === 'vote' && e.round === 2));
});

test('两轮狼刀各自同步，只有队友收到提案，个人审计、投票理由和私有技能不跨席', () => {
  let offers = 0;
  const game = fixture((v, type) => {
    const { selfSeat: s, privateInfo: p } = v;
    for (const key of ['roles', 'winner', 'actions', 'seed', 'strikes']) assert(!Object.hasOwn(v, key));
    assert(!JSON.stringify(v.events).includes('仅本席'));
    assert(!v.events.some(e => e.day > v.day));
    assert(v.prior.every(r => r.audit.owner === s));
    assert.equal(p.teammates.length, isWolf(v.role) ? 3 : 0);
    if (v.role !== 'SEER') assert.deepEqual(p.checks, []);
    if (v.role !== 'GUARD') assert(!p.guards);
    if (v.role !== 'WITCH') assert(!p.victim && !p.potions);
    if (type !== 'WOLF_STRIKE' || v.round === 1) assert(!p.proposals?.length && !p.selfProposal && !p.proposal);
    let result = defaults(v);
    if (type === 'WOLF_STRIKE') {
      if (v.round === 2) {
        assert.deepEqual(p.proposals, p.teammates.map(seat => ({ seat, target: seat - 4 })));
        assert.equal(p.selfProposal, s - 4);
        offers++;
      }
      if (v.day === 1) result = submit(v, type, v.round === 1 ? s - 4 : 1, '仅本席狼刀。');
    }
    if (type === 'SEER_CHECK') {
      assert(!p.checks.some(c => c.day >= v.day));
      result = submit(v, type, 8, '仅本席查验。');
    }
    if (type === 'SHERIFF_JOIN' && v.role === 'SEER') {
      assert.deepEqual(p.checks, [{ day: 1, seat: 8, wolf: true }]);
    }
    if (type === 'DAY_VOTE') result = submit(v, 'DAY_VOTE_ABSTAIN', {}, '仅本席票因。');
    return { ...result, audit: { owner: s } };
  });
  assert.equal(offers, 4);
  assert(!JSON.stringify(game.events).includes('仅本席'));
});

test('隐藏刀口和未公开身份调换时，本席的整个投前视图保持相同', () => {
  function capture(deck, knife) {
    const seen = [];
    function own(v) {
      if (v.day === 1) seen.push(structuredClone(v));
      return defaults(v);
    }
    runTwelveArena({ roles: deck, selfSeat: 1, decider: own, opponentFactory: () => v => {
      const type = v.options[0].actionType;
      if (v.day === 1 && type === 'WOLF_STRIKE') return submit(v, type, knife);
      if (v.day === 1 && type === 'WITCH_SAVE') return submit(v, type, v.privateInfo.victim);
      return defaults(v);
    } });
    return seen;
  }
  const original = capture(roles, 2);
  assert(original.some(v => v.options[0].actionType === 'DAY_VOTE'));
  assert.deepEqual(original, capture({ ...roles, 10: 'SEER', 11: 'HUNTER' }, 3));
});

test('按保留的契约拒绝篡改候选、额外字段、阶段冲突及非法牌组', () => {
  const run = decider => runTwelveArena({ roles, selfSeat: 12, decider, opponentFactory: () => defaults });
  assert.throws(() => run(v => {
    v.options[0].targets.push(13);
    return submit(v, 'GUARD_ACT', 13);
  }), /行动无效/);
  assert.throws(() => run(v => ({ action: { ...defaults(v).action, score: 1 } })), /行动无效/);
  assert.throws(() => run(v => ({ ...defaults(v), audit: { phaseConflict: true } })), /阶段冲突/);
  assert.throws(() => runTwelveArena({ roles: { ...roles, 2: 'WOLF' } }), /牌组/);
  assert.throws(() => runTwelveArena({ seed: -1 }), /种子/);
  assert.deepEqual(run(v => {
    const result = defaults(v);
    v.events.length = v.alive.length = v.prior.length = 0;
    return result;
  }), run(defaults));
});

test('同副牌可轮换受测席，引擎真实行动按契约提交，结果可复现', () => {
  const play = selfSeat => runTwelveArena({ seed: 2, behaviorSeed: 171, selfSeat, decider: v => {
    assert.equal(v.selfSeat, selfSeat);
    const result = decide(v);
    validateAction(v, result.action);
    return result;
  } });
  const first = play(1);
  assert.deepEqual(first, play(1));
  assert.deepEqual(first.roles, play(11).roles);
  assert.notDeepEqual(first.roles, runTwelveArena({ seed: 3, selfSeat: 1 }).roles);
});

test('首日放逐结果相同，第二夜狼队响应公开票线，最终胜方可变', () => {
  // 固定唯一干预，后续策略不读干预值。天弈只对首日 4 号的一票重排合法候选。
  function play(target) {
    const choose = createDecider({
      ...twelveVersions,
      rank: rows => rows.toSorted((a, b) => Number(b.target === target) - Number(a.target === target)),
    });
    const player = v => {
      const { day, options: [{ actionType, targets }] } = v;
      if (actionType === 'WOLF_STRIKE' && day === 2) {
        const ally = s => v.privateInfo.teammates.includes(s) || s === v.selfSeat;
        const voter = v.events.find(e => e.type === 'vote' && ally(e.target) && v.alive.includes(e.target) &&
          !ally(e.seat) && v.alive.includes(e.seat));
        return submit(v, actionType, voter?.seat ?? targets.at(-1));
      }
      if (actionType === 'DAY_VOTE') return submit(v, actionType, day + 4);
      return defaults(v);
    };
    return runTwelveArena({ roles, selfSeat: 4, opponentFactory: () => player, decider: v =>
      v.day === 1 && v.options[0].actionType === 'DAY_VOTE' ? choose(v) : player(v) });
  }
  const vote = play(7), pass = play(null);
  const common = game => game.events.filter(e => e.day === 1 && !(e.type === 'vote' && e.seat === 4));
  assert.deepEqual(common(vote), common(pass));
  assert.equal(common(vote).find(e => e.cause === 'exile').seat, 5);
  assert.equal(vote.strikes[1], 4);
  assert.equal(pass.strikes[1], 12);
  assert.equal(vote.winner, 'WOLF');
  assert.equal(pass.winner, 'GOOD');
});

test('正式策略与单票弃权对照使用同一投前视图，保留实际首日投票', () => {
  // 引擎升级可以改变原票和胜方。只固定牌局、同时投票边界与对照策略。
  const { base, other, target } = compareTwelveOpening({ seed: 13, behaviorSeed: 578, selfSeat: 3 });
  const vote = game => game.events.find(e => e.type === 'vote' && e.day === 1 && e.seat === 3);
  assert.equal(vote(base).target, target);
  assert.equal(vote(other).target, null);
  assert(base.winner && other.winner);
});

test('猎人是末神时先判胜，不再翻牌、开枪、留遗言或交徽', () => {
  const result = fixture((v, type) => {
    if (type === 'WOLF_STRIKE') return submit(v, type, [9, 11, 12, 10][v.day - 1]);
    if (type === 'SHERIFF_JOIN' && v.selfSeat === 10) return submit(v, type);
  });
  assert.equal(result.winner, 'WOLF');
  assert.deepEqual(result.events.filter(e => e.day === 4),
    [{ day: 4, type: 'death', seat: 10, phase: 'night', cause: 'night' }]);
  assert(!result.actions.some(e => e.day === 4 && e.phase === 'day'));
});
