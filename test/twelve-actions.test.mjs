import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';
import { createDecider, decide, twelveVersions, versions } from '../core/engine.mjs';
import { loadPlayer } from '../adapters/dsh/local-model.mjs';
import { scoreTwelve, twelveCandidates } from '../core/twelve-actions.mjs';
import { twelvePlan } from '../core/twelve-plans.mjs';
import { express } from '../core/speech.mjs';
import { validateAction } from '../adapters/dsh/contract.mjs';

const option = (actionType, targets = [], extra = {}, required = targets.length ? ['targetSeat'] : []) => ({
  actionType, targets, actionDataSchema: {
    type: 'object', additionalProperties: false, required,
    properties: { ...(targets.length && { targetSeat: { type: 'integer', enum: targets } }), ...extra },
  },
});
const sheriffSpeech = option('SHERIFF_SPEAK', [], { withdraw: { type: 'boolean' } }, ['withdraw']);
const selfSeat = 12;
const pack = { teammates: [1, 4, 7] };
const others = twelveSeats.filter(s => s !== selfSeat);
const king = 'WHITE_WOLF_KING';

function play(role, options, { privateInfo, ...changes } = {}, choose = decide) {
  const view = {
    selfSeat, role, counts: standardTwelve, alive: twelveSeats, events: [], day: 1, phase: 'day',
    round: 1, options, limits: { speech: 210 }, privateInfo: {
      checks: [], teammates: [], proposal: null, victim: null, ...privateInfo,
    }, ...changes,
  };
  const result = choose(view);
  validateAction(view, result.action);
  return result;
}

test('八人不接入十二人专属动作，通用窗口交还原候选器', () => {
  assert.equal(twelveCandidates({ counts: standardEight, options: [option('DAY_SPEAK')] }), undefined);
  assert.throws(() => twelveCandidates({ counts: standardEight, options: [option('GUARD_PASS')] }), /配置/);
});

test('分项语义按合法菜单启用，调换顺序、只剩放弃、合并王爆都保持原路径', () => {
  const events = [{ type: 'speech', day: 1, round: 1, seat: 2, text: '我是预言家，3号是查杀。' }];
  const cases = [
    ['both', 'WOLF', [option('WOLF_STRIKE', others)]],
    ['both', king, [option('WOLF_STRIKE', others)]],
    ['both', 'HUNTER', [option('HUNTER_SHOOT', others), option('HUNTER_PASS')]],
    ['both', 'HUNTER', [option('HUNTER_PASS')]],
    ['skills', 'SEER', [option('SEER_CHECK', others), option('SEER_SKIP_CHECK')]],
    ['skills', 'GUARD', [option('GUARD_ACT', others), option('GUARD_PASS')]],
    ['skills', 'GUARD', [option('GUARD_PASS')]],
    ['skills', 'WITCH', [option('WITCH_SAVE', [3]), option('WITCH_SKIP_SAVE')]],
    ['skills', 'WITCH', [option('WITCH_SKIP_SAVE')]],
    ['skills', 'WITCH', [option('WITCH_POISON', others), option('WITCH_SKIP_POISON')]],
    ['skills', king, [option('WOLF_KING_PASS'), option('WOLF_KING_EXPLODE', others)]],
    ['rules', king, [option('DAY_SPEAK'), option('WOLF_KING_EXPLODE', others)]],
    ['rules', king, [sheriffSpeech, option('WOLF_KING_EXPLODE', others)]],
    ['rules', 'GUARD', [option('DAY_SPEAK')]],
    ['rules', 'GUARD', [option('DAY_VOTE', others), option('DAY_VOTE_ABSTAIN')]],
    ['rules', 'GUARD', [option('SHERIFF_VOTE', [2, 3])]],
    ['rules', 'GUARD', [option('LAST_WORD')]],
  ];
  let calls = 0;
  const model = { ...twelveVersions, semanticVersion: 'synthetic', classify() { calls++; return []; } };
  const full = createDecider(model);
  for (const semanticScope of ['skills-v1', 'strike-shot-v1']) {
    const scoped = createDecider({ ...model, semanticScope });
    for (const [mode, role, menu] of cases) {
      const active = mode === 'both' || (mode === 'skills' && semanticScope === 'skills-v1');
      for (const options of menu.length === 1 ? [menu] : [menu, menu.toReversed()]) {
        const night = options.some(o => /^(WOLF_STRIKE|GUARD_|WITCH_|SEER_)/.test(o.actionType));
        const changes = { events, day: 2, phase: night ? 'night' : 'day', sheriffSeat: null,
          privateInfo: [king, 'WOLF'].includes(role) ? pack : role === 'WITCH' ? { victim: 3 } : {} };
        const reference = play(role, options, changes, active ? full : decide);
        calls = 0;
        const { action, audit } = play(role, options, changes, scoped);
        const { semanticActive, semanticScope: scope, ...rest } = audit;
        assert.equal(scope, semanticScope);
        assert.equal(semanticActive, active);
        assert.equal(calls, Number(active));
        assert.deepEqual({ action, audit: rest }, reference);
      }
    }
  }
  const config = { ...model, semanticScope: 'skills-v1' };
  for (const invalid of [{ ...config, ...versions }, { ...twelveVersions, semanticScope: 'skills-v1' },
    { ...config, semanticScope: 'any' }]) assert.throws(() => createDecider(invalid), /作用域/);
  assert.throws(() => createDecider(config)({ counts: standardEight }), /作用域/);
});

test('估计舍入到边界时，警投理由仍区分倾向与已知身份', () => {
  const candidate = { actionType: 'SHERIFF_VOTE', target: 10 };
  const view = { role: 'VILLAGER' };
  const choice = scoreTwelve(candidate, view, {}, { 10: {
    wolf: Number.MIN_VALUE, seer: 0.1, certain: { wolf: null },
  } });
  assert.equal(choice.trust, 1);
  assert.equal(choice.knownAlly, false);
  const reason = express(twelvePlan(view, { ...candidate, ...choice }), 210);
  assert.match(reason, /判断/);
  assert.doesNotMatch(reason, /与我同阵营/);
});

test('方向枚举顺序变化不影响同分选择，且不修改平台数组', () => {
  const directions = ['RIGHT', 'LEFT'];
  const list = values => twelveCandidates({ counts: standardTwelve, options: [
    option('SHERIFF_ORDER', [], { direction: { type: 'string', enum: values } }, ['direction']),
  ] });
  assert.deepEqual(list(directions), list(directions.toReversed()));
  assert.deepEqual(directions, ['RIGHT', 'LEFT']);
});

test('守卫首夜避开同守同救，后续只从本轮目标中选择，兼容只能空守', () => {
  const guard = option('GUARD_ACT', [3, 12]);
  const pass = option('GUARD_PASS');
  const phase = 'night';
  const first = play('GUARD', [guard, pass], { phase });
  assert.equal(first.action.actionType, 'GUARD_PASS');
  assert.match(first.action.speech, /同守同救/);
  const next = play('GUARD', [option('GUARD_ACT', [12]), pass], {
    phase, day: 2, privateInfo: { guards: [{ day: 1, seat: 3 }] },
  });
  assert.deepEqual(next.action.actionData, { targetSeat: 12 });
  assert.match(next.action.speech, /自守/);
  const only = play('GUARD', [pass], { phase, day: 3 });
  assert.deepEqual(only.action.actionData, {});
  assert.match(only.action.speech, /只能空守/);
  const restricted = play('GUARD', [option('GUARD_ACT', [11])], { phase, day: 3 });
  assert.deepEqual(restricted.action.actionData, { targetSeat: 11 });
});

test('狼刀不选自己和同伴，协商时回应上一条提议，按同伴提案合刀', () => {
  const phase = 'night';
  const options = [option('WOLF_STRIKE', twelveSeats)];
  for (const role of ['WOLF', king]) {
    const first = play(role, options, { phase, privateInfo: pack });
    assert.ok(![selfSeat, ...pack.teammates].includes(first.action.actionData.targetSeat));
    assert.doesNotMatch(first.action.speech, /上轮|查验|发言/);
    const proposals = [{ seat: 1, target: 10 }, { seat: 4, target: 10 }, { seat: 7, target: 11 },
      { seat: selfSeat, target: 11 }];
    const second = play(role, options, { phase, round: 2, privateInfo: { ...pack, proposal: 11, proposals } });
    assert.equal(second.action.actionData.targetSeat, 10);
    assert.match(second.action.speech, /11号.*不同意.*10号/);
    const late = play(role, options, { phase, day: 2, round: 2, privateInfo: { ...pack, proposal: 10 } });
    assert.match(late.action.speech, /10号.*同意/);
  }
});

test('白狼王仅在自爆后仍有同伴、可直接屠边时发动，发言窗口同时比较自爆', () => {
  const explode = option('WOLF_KING_EXPLODE', others);
  const pass = option('WOLF_KING_PASS');
  const normal = play(king, [pass, explode], { privateInfo: pack });
  assert.deepEqual(normal.action.actionData, {});
  assert.equal(normal.action.actionType, 'WOLF_KING_PASS');
  const speaking = play(king, [option('DAY_SPEAK'), explode], { privateInfo: pack });
  assert.equal(speaking.action.actionType, 'DAY_SPEAK');
  assert.deepEqual(speaking.action.actionData, {});
  assert.doesNotMatch(speaking.action.speech, /狼队|同伴|提案|自爆/);
  const end = { day: 4, alive: [1, 10, 11, 12], privateInfo: pack };
  for (const alternative of [option('DAY_SPEAK'), pass]) {
    const chosen = play(king, [alternative, option('WOLF_KING_EXPLODE', [1, 10, 11])], end);
    assert.equal(chosen.action.actionType, 'WOLF_KING_EXPLODE');
    assert.ok([10, 11].includes(chosen.action.actionData.targetSeat));
  }
  const last = play(king, [pass, option('WOLF_KING_EXPLODE', [10, 11])], { ...end, alive: [10, 11, 12] });
  assert.equal(last.action.actionType, 'WOLF_KING_PASS');
  const uncertain = scoreTwelve({ actionType: 'WOLF_KING_EXPLODE', target: 10 },
    { ...end, selfSeat }, {}, { 10: { wolfFinish: 1, certain: { wolf: false, wolfFinish: null } } });
  assert.ok(uncertain.score < 0);
});

test('报名只选动作，警上报验只含本人已知结果，区分继续竞选和退水', () => {
  const signup = [option('SHERIFF_JOIN'), option('SHERIFF_DECLINE')];
  const checks = [{ day: 1, seat: 11, wolf: true }, { day: 2, seat: 9, wolf: false }];
  assert.deepEqual(play('SEER', signup, { limits: {} }).action, { actionType: 'SHERIFF_JOIN', actionData: {} });
  assert.deepEqual(play('GUARD', signup, { limits: {} }).action, { actionType: 'SHERIFF_DECLINE', actionData: {} });
  const seer = play('SEER', [sheriffSpeech], { privateInfo: { checks } });
  assert.deepEqual(seer.action.actionData, { withdraw: false });
  assert.match(seer.action.speech, /我是预言家.*11号是狼/);
  assert.doesNotMatch(seer.action.speech, /9号|我投/);
  const withdraw = play(king, [sheriffSpeech, option('WOLF_KING_EXPLODE', others)],
    { privateInfo: { ...pack, proposal: 8 } });
  assert.deepEqual(withdraw.action.actionData, { withdraw: true });
  assert.match(withdraw.action.speech, /我退水/);
  assert.doesNotMatch(withdraw.action.speech, /我投|队友|刀|自爆|8号|预言家/);
});

test('警上 PK 省略 withdraw，未发起自爆时不填写自爆参数', () => {
  const options = [option('SHERIFF_SPEAK'), option('WOLF_KING_EXPLODE', others)];
  const { action } = play(king, options, { sheriffPk: true, round: 2, privateInfo: pack });
  assert.equal(action.actionType, 'SHERIFF_SPEAK');
  assert.deepEqual(action.actionData, {});
  assert.doesNotMatch(action.speech, /退水|我投|狼队|同伴|刀|自爆/);
});

test('警下投票和弃票均给出理由，复投仅限新候选', () => {
  const vote = targets => option('SHERIFF_VOTE', targets, {}, []);
  const changes = { limits: { voteReason: 210 }, privateInfo: { checks: [{ day: 1, seat: 10, wolf: false }] } };
  const { action } = play('SEER', [vote([10, 11])], changes);
  assert.deepEqual(action.actionData, { targetSeat: 10 });
  assert.match(action.voteReason, /我投10号/);
  assert.equal(action.speech, undefined);
  const wolf = play(king, [vote([4, 10])], { limits: changes.limits, privateInfo: pack });
  assert.deepEqual(wolf.action.actionData, { targetSeat: 4 });
  assert.doesNotMatch(wolf.action.voteReason, /狼|同伴|队友|阵营|我方|夜聊/);
  const again = play(king, [vote([11, 5])], {
    limits: changes.limits, privateInfo: pack, sheriffPk: true, round: 2,
  });
  assert.deepEqual(again.action.actionData, {});
  assert.match(again.action.voteReason, /弃票/);
});

test('警长定向按存活席绕行，跳过已出局席，归票者最后发言', () => {
  const options = [option('SHERIFF_ORDER', [], { direction: { type: 'string', enum: ['RIGHT', 'LEFT'] } }, ['direction'])];
  const settings = { alive: [2, 4, 10, 11, 12], sheriffSeat: 12, limits: {} };
  for (const [seat, direction] of [[2, 'LEFT'], [11, 'RIGHT']]) {
    const { action, audit } = play('SEER', options, {
      ...settings, privateInfo: { checks: [{ day: 1, seat, wolf: true }] },
    });
    assert.deepEqual(action, { actionType: 'SHERIFF_ORDER', actionData: { direction } });
    assert.equal(audit.alternatives[0].order[0], seat);
    assert.equal(audit.alternatives[0].order.at(-1), selfSeat);
  }
});

test('警徽窗口不补日期，明确传给可信席，否则撕徽，两个选择都无顶层台词', () => {
  const options = [option('SHERIFF_BADGE', [2, 10], {
    destroyBadge: { type: 'boolean' }, reason: { type: 'string', maxLength: 120 },
  }, [])];
  const changes = { day: null, phase: null, alive: others, limits: {}, sheriffSeat: selfSeat,
    events: [{ day: 1, seat: selfSeat, type: 'death', cause: 'exile' }] };
  assert.deepEqual(play('VILLAGER', options, changes).action,
    { actionType: 'SHERIFF_BADGE', actionData: { destroyBadge: true } });
  const trusted = play('WOLF', options, { ...changes, privateInfo: { teammates: [2, 3, 4] } });
  assert.deepEqual(trusted.action, { actionType: 'SHERIFF_BADGE', actionData: { targetSeat: 2 } });
  const verified = play('SEER', options, {
    ...changes, privateInfo: { checks: [{ day: 1, seat: 10, wolf: false }] },
  });
  assert.deepEqual(verified.action, { actionType: 'SHERIFF_BADGE', actionData: { targetSeat: 10 } });
  const future = play('SEER', options, {
    ...changes, privateInfo: { checks: [{ day: 2, seat: 10, wolf: false }] },
  });
  assert.deepEqual(future.action.actionData, { destroyBadge: true });
});

test('显式启用协调时两名在场狼同分不再交换刀口，只把平台明列的本席提案计一次', () => {
  const player = loadPlayer({ TIANYI_TWELVE_COORDINATION: 'shared-v1' });
  assert.equal(player.forBoard(standardTwelve).versions.coordinationVersion, 'shared-v1');
  assert.equal(player.forBoard(standardEight).versions.coordinationVersion, undefined);
  assert.throws(() => loadPlayer({ TIANYI_TWELVE_COORDINATION: 'yes' }), /COORDINATION_CONFIG/);
  const alive = twelveSeats.filter(s => ![10, 12].includes(s));
  const options = [option('WOLF_STRIKE', alive)];
  function strike(seat, mine, other, reverse = false, choose = player.decide) {
    const teammate = seat === 1 ? 5 : 1;
    const teammates = [teammate, 10, 12];
    const privateInfo = { teammates: reverse ? teammates.toReversed() : teammates,
      ...(other && { proposals: [{ seat: teammate, target: other }], proposal: other }),
      ...(mine && { selfProposal: mine }) };
    return play('WOLF', options, { phase: 'night', day: 3, alive, selfSeat: seat,
      events: [12, 10].map((s, i) => ({ day: i + 1, type: 'death', seat: s, phase: 'day', cause: 'exile' })),
      round: other ? 2 : 1, privateInfo, coordinateStrike: true }, choose);
  }
  const pick = (...args) => strike(...args).action.actionData.targetSeat;
  assert.equal(pick(1, 4, 8, false, decide), 8);
  assert.equal(pick(5, 8, 4, false, decide), 4);
  assert.equal(pick(1), pick(5));
  assert.equal(pick(1), pick(1, 4, null, true));
  assert.equal(pick(1, 4, 8), pick(5, 8, 4, true));
  const { audit, action } = strike(1, 4, 8);
  assert.equal(audit.coordinationVersion, 'shared-v1');
  assert.equal(audit.alternatives.find(a => a.target === 4).support, 0);
  assert.equal(audit.alternatives.find(a => a.target === 8).support, 1);
  assert.match(action.speech, /上轮提议刀8号/);
  assert.equal(pick(1, undefined, 8), 8);
  assert.equal(pick(1, 5, 8), 8);
});
