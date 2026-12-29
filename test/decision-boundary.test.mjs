import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecider, decide, readWindow } from '../core/engine.mjs';
import { planSpeech } from '../core/plans.mjs';
import { express } from '../core/speech.mjs';

const versions = { algorithmVersion: 'control-2', strategyVersion: 'sample-1' };
const ballot = {
  day: 1, selfSeat: 1, role: 'VILLAGER', round: 1, phase: 'day',
  counts: { WOLF: 2, SEER: 1, HUNTER: 1, WITCH: 1, VILLAGER: 3 },
  alive: [1, 2, 3, 4, 5, 6, 7, 8],
  options: [{ actionType: 'DAY_VOTE', targets: [2, 3] }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
  events: [], privateInfo: { checks: [], teammates: [] }, prior: [], limits: { voteReason: 120 },
};

test('候选估值、排序可以独立替换，排序无法新增、遗漏或篡改合法选项', () => {
  const sample = structuredClone(ballot);
  const value = ({ target }, input) => {
    input.options[0].targets.length = 0;
    return target === 2 ? 10 : target === 3 ? 9 : -1;
  };
  const altered = createDecider({ ...versions, value })(sample);
  assert.equal(altered.action.actionData.targetSeat, 2);
  assert.equal(altered.audit.alternatives[0].score, 10);
  const rank = items => items.sort((a, b) => Number(b.target === 3) - Number(a.target === 3));
  const chosen = createDecider({ ...versions, value, rank })(sample);
  assert.equal(chosen.action.actionData.targetSeat, 3);
  assert.equal(chosen.audit.alternatives[0].score, 9);
  assert.deepEqual(chosen.audit.selected, { actionType: 'DAY_VOTE', target: 3 });
  assert.equal(chosen.action.voteReason, express(chosen.audit.plan, sample.limits.voteReason));
  assert.deepEqual(sample, ballot);
  for (const rank of [
    () => [], choices => choices.map(() => choices[0]),
    choices => [{ ...choices[0], target: 8 }, ...choices.slice(1)],
  ]) assert.throws(() => createDecider({ ...versions, rank })(sample), /排序/);
  const rewrite = choices => { choices[0].target = 8; return choices; };
  assert.notEqual(createDecider({ ...versions, rank: rewrite })(sample).action.actionData.targetSeat, 8);
});

test('预测附原事件下标，事实与估计分开，弃票只按契约允许', () => {
  const events = [
    { day: 1, round: 2, seat: 4, type: 'vote', target: 3 },
    { day: 1, seat: 2, type: 'reveal', role: 'SEER' },
    { day: 1, round: 1, seat: 5, type: 'speech', text: '我投3号。' },
    { day: 1, round: 1, seat: 6, type: 'vote', target: 2 },
  ];
  const { audit } = decide({ ...ballot, events });
  assert.equal(audit.constraints.find(c => c.source === 'reveal').eventIndex, 1);
  assert.equal(audit.roleCertainty[2].wolf, false);
  assert.deepEqual(audit.votePredictions, { 5: 3 });
  assert.equal(audit.voteReasons[5].eventIndex, 2);
  assert.equal(audit.voteReasons[6], undefined);
  assert.deepEqual(audit, decide({ ...ballot, events: events.slice(0, -1) }).audit);
  assert.equal(audit.evidence.statements[0].eventIndex, 2);
  assert.equal(audit.evidence.statements[0].source, undefined);
  const abstain = createDecider({ ...versions, predict: () => ({ 4: null }) });
  assert.deepEqual(abstain(ballot).audit.votePredictions, { 4: null });
  assert.throws(() => abstain({ ...ballot, options: ballot.options.slice(0, 1) }), /票向/);
  const partial = { ...ballot, events: [{ ...events[3], round: 2 }], pk: true, pkSeats: [2, 3], round: 2 };
  assert.equal(decide(partial).audit.voteReasons[6].source, 'current-ballot');
  assert.throws(() => createDecider({ ...versions, predict: () => ({ 6: 3 }) })(partial), /票向/);
});

test('替换方法只能看到当前本席视图，验人前看不到同夜结果', () => {
  const night = { ...ballot, phase: 'night', role: 'SEER',
    options: [{ actionType: 'SEER_CHECK', targets: [2, 4] }], limits: { speech: 100 } };
  const later = { ...night, result: { winner: 'WOLF' }, labels: { roles: { 4: 'WOLF' } },
    prior: [{ day: 2, action: {}, audit: { winner: 'WOLF' } }],
    events: [{ type: 'vote', day: 2, round: 1, seat: 2, target: 4 }],
    privateInfo: { ...night.privateInfo, checks: [{ day: 1, seat: 4, wolf: true }] } };
  const value = ({ target }, input) => {
    assert.deepEqual(input.events, []);
    assert.deepEqual(input.prior, []);
    assert.deepEqual(input.privateInfo.checks, []);
    assert.ok(!('result' in input) && !('labels' in input));
    return target;
  };
  const testDecide = createDecider({ ...versions, value });
  assert.deepEqual(testDecide(later), testDecide(night));
  assert.deepEqual(decide(later), decide(night));
});

test('三人夜局已知一名好人时另一席必为狼，不再重复查验，不取当日后续发言或死讯', () => {
  const night = { ...ballot, day: 3, phase: 'night', role: 'SEER', alive: [1, 2, 3],
    options: [{ actionType: 'SEER_CHECK', targets: [2, 3] }, { actionType: 'SEER_SKIP_CHECK', targets: [] }],
    privateInfo: { checks: [{ day: 2, seat: 2, wolf: false }] }, limits: { speech: 100 } };
  const result = decide(night);
  assert.equal(result.action.actionType, 'SEER_SKIP_CHECK');
  assert.equal(result.audit.roleCertainty[3].wolf, true);
  assert.equal(result.audit.roleCertainty[2].villager, true);
  const events = [{ type: 'death', day: 3, seat: 1, cause: 'night' },
    { type: 'speech', day: 3, seat: 3, text: '我是女巫。' },
    { type: 'vote', day: 3, seat: 2, round: 1, target: 3 }];
  assert.deepEqual(decide({ ...night, events }), result);
});

test('天亮的猎人和首夜遗言看不到稍后的白天发言与放逐', () => {
  const death = { type: 'death', day: 1, seat: 1, cause: 'night' };
  const events = [death, { type: 'speech', seat: 2, day: 1, round: 1, text: '我投3号。' },
    { ...death, seat: 4, cause: 'exile' }];
  for (const [phase, actionType] of [['night', 'LAST_WORD'], ['day', 'HUNTER_PASS']]) {
    const view = { ...ballot, phase, role: 'HUNTER', alive: ballot.alive.slice(1),
      options: [{ actionType, targets: [] }], limits: actionType === 'LAST_WORD' ? { speech: 160 } : {} };
    assert.deepEqual(decide({ ...view, events }), decide({ ...view, events: [death] }));
  }
});

test('狼刀已经决定胜负时毒药不再虚报制胜，未公开刀口不猜测', () => {
  const night = { ...ballot, day: 3, phase: 'night', role: 'WITCH', alive: [1, 2, 3],
    options: [{ actionType: 'WITCH_POISON', targets: [2, 3] }, { actionType: 'WITCH_SKIP_POISON', targets: [] }],
    // 用翻牌固定末民，隔离身份估值变化。刀口不公开时仍有明确的末狼可毒。
    events: [{ type: 'reveal', seat: 2, day: 1, role: 'VILLAGER' }],
    privateInfo: { victim: 2 }, limits: { speech: 100 } };
  const known = decide(night);
  const poison = known.audit.alternatives.find(a => a.target === 3);
  assert.equal(poison.goodFinish, 0);
  assert.equal(poison.wolfFinish, 0);
  assert.equal(poison.poisonEffective, 0);
  assert.equal(known.action.actionType, 'WITCH_SKIP_POISON');
  const hidden = decide({ ...night, privateInfo: {} });
  assert.equal(hidden.action.actionType, 'WITCH_POISON');
  assert.equal(hidden.audit.alternatives[0].poisonEffective, undefined);
  assert.equal(hidden.action.actionData.targetSeat, 3);
  // 仅有一方自称技能身份时，仍要按两种身份组合评估。
  const soft = decide({ ...night, privateInfo: {}, events: [{ type: 'speech', seat: 3, day: 1, text: '我是预言家。' }] });
  assert.equal(soft.audit.roleCertainty[3].wolf, null);
  assert.equal(soft.audit.alternatives.find(a => a.target === 3).poisonEffective, undefined);
});

test('外部规划不能更改候选、估计、公开依据及原字数契约', () => {
  const sample = structuredClone(ballot);
  const original = decide(sample);
  const tamper = (view, chosen, evidence, checks, change, sources) => {
    view.limits.voteReason = 200;
    chosen.target = chosen.target === 2 ? 3 : 2;
    sources.estimate(3).wolf = 9;
    return planSpeech(view, chosen, evidence, checks, change, sources);
  };
  assert.throws(() => createDecider({ ...versions, plan: tamper })(sample), /规划|read only/);
  assert.deepEqual(sample, ballot);
  const keep = (view, chosen, evidence, checks, change, sources) => {
    sources.estimate(3).wolf = 9;
    sources.consequences().score = 999;
    evidence.signals.push({ kind: 'suspect', actor: 7, target: 6 });
    return planSpeech(view, chosen, evidence, checks, change, sources);
  };
  const changed = createDecider({ ...versions, plan: keep })(sample);
  assert.deepEqual(changed.audit.alternatives, original.audit.alternatives);
  assert.deepEqual(changed.audit.evidence, original.audit.evidence);
  assert.deepEqual(changed.audit.wolfProbabilities, original.audit.wolfProbabilities);
});

test('候选后果和明确承诺可由同一规划器按需读取', () => {
  const sample = { ...ballot, options: [{ actionType: 'DAY_VOTE', targets: [4] }],
    events: [{ type: 'speech', day: 1, round: 1, seat: 3, text: '我投4号。' }] };
  const { audit } = decide(sample);
  assert.deepEqual(audit.plan.outlook, { actor: 3, tied: false });
});

test('放逐枪前保留晨间遗言，隔离枪后遗言、传徽及枪杀', () => {
  const view = { ...ballot, role: 'HUNTER', alive: ballot.alive.slice(2), publicHunter: true, limits: {},
    options: [{ actionType: 'HUNTER_SHOOT', targets: [3, 4] }, { actionType: 'HUNTER_PASS', targets: [] }],
    events: [
      { type: 'death', seat: 2, day: 1, cause: 'night' },
      { type: 'speech', seat: 2, day: 1, lastWord: true, phase: 'night', text: '我是女巫。' },
      { type: 'death', seat: 1, day: 1, cause: 'exile' },
      { type: 'reveal', seat: 1, day: 1, role: 'HUNTER' },
    ] };
  const clean = decide(view);
  assert.equal(clean.audit.evidence.statements.length, 1);
  const later = [
    { type: 'death', seat: 3, day: 1, cause: 'shot' },
    { type: 'speech', seat: 1, day: 1, lastWord: true, phase: 'day', text: '我是猎人。' },
    { type: 'speech', seat: 3, day: 1, lastWord: true, text: '我是预言家。昨晚查验4号为查杀。' },
  ];
  assert.deepEqual(decide({ ...view, events: [...view.events, ...later] }), clean);
});

test('十二人放逐枪可用晨间传徽，本次枪窗之后才交出的警徽不可见', () => {
  const { counts, ...rest } = ballot;
  const view = { ...rest, role: 'HUNTER', publicHunter: true, sheriffSeat: 1, limits: {},
    counts: { ...counts, WOLF: 3, WHITE_WOLF_KING: 1, GUARD: 1, VILLAGER: 4 },
    alive: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    options: [{ actionType: 'HUNTER_PASS', targets: [] }], events: [
      { type: 'death', seat: 2, day: 1, cause: 'night' },
      { type: 'sheriffBadge', seat: 2, day: 1, target: 1 },
      { type: 'death', seat: 1, day: 1, cause: 'exile' },
      { type: 'reveal', seat: 1, day: 1, role: 'HUNTER' },
      { type: 'sheriffBadge', seat: 1, day: 1, target: 4 },
    ] };
  assert.deepEqual(readWindow(view).view.events, view.events.slice(0, -1));
});
