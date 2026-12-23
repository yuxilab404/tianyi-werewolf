import assert from 'node:assert/strict';
import test from 'node:test';
import { readTable, predictVotes } from '../core/evidence.mjs';
import { evaluateCandidates, rankCandidates } from '../core/candidates.mjs';
import { planSpeech } from '../core/plans.mjs';
import { express } from '../core/speech.mjs';
import { decide } from '../core/engine.mjs';

const alive = [1, 2, 3, 4, 5, 6, 7, 8];
const view = {
  day: 1, selfSeat: 1, role: 'VILLAGER', alive,
  counts: { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 },
  events: [], prior: [], privateInfo: { teammates: [], checks: [], victim: null, proposal: null },
  limits: { speech: 210 }, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
};

test('复投预测只取有投票权的座位，新的直接意向优先', () => {
  const events = [
    ...[2, 3, 4, 5, 6].map(seat => ({ type: 'vote', seat, day: 1, round: 1, target: seat === 3 ? 2 : 3 })),
    { type: 'speech', seat: 4, text: '我改投2号。', day: 1, round: 2 },
    { type: 'speech', seat: 5, text: '我弃票。', day: 1, round: 2 },
  ];
  const state = { ...view, events, pk: true };
  const table = readTable(state);
  assert.deepEqual(predictVotes(state, table, [2, 3]), { 4: 2, 6: 3 });
  assert.deepEqual(predictVotes(state, table, []), {});
});

test('平票自辩争取有效票，不给本席虚构一票', () => {
  const events = [{ type: 'speech', seat: 4, text: '我投3号。', day: 1 }];
  const result = decide({ ...view, events, pk: true, pkSeats: [1, 3] });
  assert.deepEqual(result.action.actionData, {});
  assert.equal(result.audit.plan.target, 3);
  assert.equal(result.audit.alternatives[0].highest, 1);
  assert.match(result.action.speech, /留下.*3号/);
  assert.doesNotMatch(result.action.speech, /我投/);
  const missing = decide({ ...view, events, pk: true });
  assert.equal(missing.audit.plan.target, null);
  assert.deepEqual(missing.audit.votePredictions, {});
});

test('局面得分分开记录出局收益和票数，同分排序确定且不改输入', () => {
  const state = { ...view, options: [{ actionType: 'DAY_VOTE', targets: [2, 3] }] };
  const estimates = {
    2: { wolf: 0.5, goodFinish: 0.5, wolfFinish: 0 },
    3: { wolf: 0.5, goodFinish: 0, wolfFinish: 0.5 },
  };
  const candidates = evaluateCandidates(state, { 4: 2, 5: 3 }, estimates, [2, 3]);
  assert.deepEqual(candidates[0].leaders, [2]);
  assert.equal(candidates[0].highest, 2);
  assert.equal(candidates[0].goodFinish, 0.5);
  assert.equal(candidates[1].wolfFinish, 0.5);
  assert.ok(candidates[0].score > candidates[1].score);
  const tied = candidates.map(c => ({ ...c, score: 0 }));
  const reverse = tied.toReversed();
  assert.deepEqual(rankCandidates(tied, state), rankCandidates(reverse, state));
  assert.equal(reverse[0].target, 3);
});

test('只有本轮主动披露的验人能进入语言生成', () => {
  const state = { ...view, role: 'SEER', privateInfo: { note: '不可见短语' } };
  const chosen = { actionType: 'DAY_SPEAK', target: 3, score: 2 };
  const checks = [{ day: 1, seat: 2, wolf: false }];
  const table = readTable(state);
  const plan = planSpeech(state, chosen, table, checks, null);
  assert.equal(plan.audience, 'table');
  assert.equal(plan.committed, false);
  assert.deepEqual(plan.required, ['身份声明', '查验结果']);
  assert.match(express(plan, 210), /我是预言家。.*查验结果.*验2号是好人/);
  assert.doesNotMatch(express(plan, 210), /不可见|我投3号/);
  const hit = { day: 2, seat: 3, wolf: true };
  const reveal = planSpeech({ ...state, day: 2 }, chosen, table, [...checks, hit], null);
  assert.deepEqual(reveal.report, hit);
  assert.match(express({ fields: reveal.fields, required: reveal.required }, 210), /【身份声明】.*验3号是狼/);
  assert.doesNotMatch(JSON.stringify(reveal), /不可见|privateInfo|checks|score/);
});

test('已知最后一民与末神的出局后果独立于意见权重', () => {
  const state = {
    ...view, role: 'WOLF', alive: [1, 2, 3, 4], privateInfo: { ...view.privateInfo, teammates: [8] },
    events: ['VILLAGER', 'HUNTER', 'SEER'].map((role, i) => ({ type: 'reveal', day: 1, seat: 2 + i, role })),
    options: [{ actionType: 'WOLF_KILL', targets: [2, 3, 4] }],
  };
  for (const role of ['WITCH', 'VILLAGER']) {
    const events = [...state.events.slice(0, 2), { type: 'reveal', day: 1, seat: 4, role }];
    const result = decide({ ...state, events });
    assert.equal(result.action.actionData.targetSeat, role === 'VILLAGER' ? 3 : 2);
    assert.equal(result.audit.alternatives[0].wolfFinish, 1);
    assert.equal(result.audit.alternatives[1].wolfFinish, 0);
  }
});

test('替换估计函数只影响有分歧的排序，身份硬约束和合法候选不变', async () => {
  const { createDecider } = await import('../core/engine.mjs');
  const events = [{ type: 'reveal', day: 1, seat: 2, role: 'SEER' }];
  const decision = { ...view, events, phase: 'day', round: 1,
    options: [{ actionType: 'DAY_VOTE', targets: [2, 3, 4] }], limits: { voteReason: 100 } };
  const before = decide(decision);
  const sample = structuredClone(decision);
  const changed = createDecider({
    algorithmVersion: 'offline-A', strategyVersion: 'weights-B',
    predict() { return { 4: 3 }; },
    weigh(world) { return world[3] === 'WOLF' ? 11 : 1; },
  })(decision);
  assert.equal(changed.audit.algorithmVersion, 'offline-A');
  assert.equal(changed.audit.strategyVersion, 'weights-B');
  assert.equal(changed.audit.worlds, before.audit.worlds);
  assert.deepEqual(changed.audit.votePredictions, { 4: 3 });
  assert.equal(changed.audit.wolfProbabilities[2], 0);
  assert(changed.audit.wolfProbabilities[3] > before.audit.wolfProbabilities[3]);
  assert.deepEqual(changed.audit.alternatives.map(a => a.target).sort(), [2, 3, 4]);
  assert.deepEqual(decision, sample);
  assert.deepEqual(decide(decision), before);
  const versions = { algorithmVersion: 'test', strategyVersion: 'test' };
  assert.throws(() => createDecider({ ...versions, weigh: () => 0 })(decision), /权重/);
  assert.throws(() => createDecider({ ...versions, predict: () => ({ 4: 5 }) })(decision), /票向/);
  assert.throws(() => createDecider({ predict: () => ({}) }), /版本/);
});

test('首位发言给出自己的判断和可核对的标准，纯提问不算投票承诺', () => {
  const opening = decide(view);
  assert.match(opening.action.speech, /^【身份声明】我是平民。【当前判断】.*没定票/);
  assert.doesNotMatch(opening.action.speech, /平安夜|昨晚|狼人|预言家/);
  assert.match(opening.action.speech, /记录|记下|对照/);
  assert.doesNotMatch(opening.action.speech, /我先看\d号|刀口|女巫救|我投\d号/);
  assert.equal(opening.audit.plan.probe, true);
  const vote = decide({ ...view, prior: [{ day: 1, ...opening }],
    options: [{ actionType: 'DAY_VOTE', targets: [7, 8] }], limits: { voteReason: 120 } });
  assert.doesNotMatch(vote.action.voteReason, /重新想过投|已不在候选|这是我目前的判断/);
});
