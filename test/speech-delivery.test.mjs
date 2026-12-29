import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { planSpeech } from '../core/plans.mjs';
import { eightSeats as alive, standardEight as counts } from '../core/board.mjs';

const say = (seat, text) => ({ type: 'speech', seat, text, round: 1, day: 1 });
const day = { selfSeat: 3, role: 'VILLAGER', day: 1, phase: 'day', round: 1, counts, alive,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 }, privateInfo: { checks: [] } };

test('收回查杀不能迫使女巫披露身份和用药或继续号召针对报验人的投票', () => {
  const view = { ...day, role: 'WITCH', privateInfo: { potions: [{ day: 1, kind: 'save', seat: 5 }] } };
  for (const events of [
    [say(1, '我验3号是狼。我撤回对3号的查杀。')],
    [say(1, '我验3号是狼。'), say(1, '这次报验作废。')],
  ]) {
    const { action, audit } = decide({ ...view, events });
    assert.doesNotMatch(action.speech, /女巫|用药|解药|救了|查杀|争票/);
    assert.equal(audit.plan.committed, false);
  }
  assert.match(decide({ ...view, events: [say(1, '我验3号是狼。')] }).action.speech, /女巫.*用药.*报我查杀/);
});

test('狼人照平民的习惯点名怀疑，单列为虚构，不点同伴也不透露收益', () => {
  const view = { ...day, role: 'WOLF', privateInfo: { teammates: [8] },
    events: [say(1, '我是预言家。3号，你最怀疑谁？'), say(2, '我验1号是狼。')] };
  const { action, audit } = decide(view);
  assert.equal(audit.roleCertainty[1].wolf, false);
  assert.match(action.speech, /我更怀疑1号/);
  assert.deepEqual(audit.plan.stance.fiction, { kind: 'suspicion', seat: 1 });
  assert.doesNotMatch(action.speech, /怀疑8号|投8号|队友|屠边|收益/);
  assert.match(action.speech, /回应1号/);
});

test('两名查杀并存时改票条件先于争票', () => {
  const checks = [{ day: 1, seat: 4, wolf: true }, { day: 2, seat: 5, wolf: true }];
  const view = { ...day, day: 2, role: 'SEER', events: [], privateInfo: { checks }, limits: { speech: 50 } };
  const { action, audit } = decide(view);
  assert.ok(audit.plan.otherHit);
  assert.match(action.speech, /若.*另一.*查杀.*合票/);
  assert.ok([...action.speech].length <= 50);
});

test('自辩时已验狼不在候选里，分开回答怀疑对象和复投建议', () => {
  const checks = [{ day: 1, seat: 5, wolf: true }];
  const view = { ...day, role: 'SEER', pk: true, pkSeats: [3, 1], round: 2,
    events: [{ ...say(1, '3号，你准备投谁？你怀疑谁？'), round: 2 }], privateInfo: { checks } };
  const { action, audit } = decide(view);
  assert.deepEqual(audit.plan.questions.flatMap(q => q.topics), ['plan', 'suspicion']);
  assert.match(action.speech, /验5号是狼.*建议出1号/);
  assert.doesNotMatch(action.speech, /还分不出|我投|我会投/);
  assert.equal(audit.plan.committed, false);
});

test('复投建议和指定对象的理由各有出处，不能拿另一人的查验算已答', () => {
  const checks = [{ day: 1, seat: 5, wolf: true }];
  const run = text => decide({ ...day, role: 'SEER', pk: true, pkSeats: [3, 1], round: 2,
    events: [{ ...say(1, text), round: 2 }], privateInfo: { checks } });
  const next = run('3号，你准备投谁？为什么？');
  assert.match(next.action.speech, /复投.*我和1号.*留下/);
  const basis = next.audit.delivery.speech.answers.find(a => a.topic === 'basis');
  assert.equal(basis.field, '判断依据');
  assert.equal(basis.delivered, true);
  const named = run('3号，你为什么怀疑1号？');
  assert.deepEqual(named.audit.plan.questions[0].about, [1]);
  assert.doesNotMatch(named.action.speech, /回应1号。我第1晚验5号|我怀疑1号/);
  assert.ok(named.audit.delivery.speech.answers.every(a => a.field !== '查验结果'));
  const other = run('3号，你为什么怀疑7号？');
  assert.ok(other.audit.delivery.speech.answers.every(a => !a.delivered));
  const checked = run('3号，你为什么怀疑5号？');
  assert.ok(checked.audit.delivery.speech.answers.every(a => a.delivered && a.field === '查验结果'));
});

test('短限不能只交改票条件而丢失条件所依赖的指认', () => {
  const events = [say(1, '我验3号是狼。')];
  for (const speech of [17, 50, 210]) {
    const { action, audit } = decide({ ...day, events, limits: { speech } });
    const selected = audit.delivery.speech.selected.map(item => item.field);
    if (selected.includes('改票条件')) assert.match(action.speech, /1号报我查杀/);
    assert.ok(audit.plan.dependsOn.改票条件.includes('回应质疑'));
  }
});

test('多人明确施压时合并相同质疑，仍回应独立点名的提问', () => {
  const events = [say(1, '我怀疑3号。'), say(2, '我怀疑3号。'), say(4, '我投3号。'), say(5, '3号你是什么身份？')];
  const { action, audit } = decide({ ...day, events });
  assert.match(action.speech, /回应5号。.*平民.*2号、1号怀疑我。.*4号说要投我。/);
  assert.deepEqual(audit.plan.challenges.map(s => s.eventIndex), [1, 0, 2]);
  const answer = decide({ ...day, events: [say(1, '我怀疑3号。'), say(2, '我倾向投3号。')] }).action.speech;
  assert.equal(answer.match(/我不同意/g)?.length, 1);
});

test('请人复核前后的发言与票型须有本席在当时可见的对应记录', () => {
  const vote = { day: 1, round: 1, type: 'vote', seat: 3, target: 5 };
  const statement = say(3, '我看5号。');
  const issue = { ...say(8, '我投3号。'), day: 2 };
  const run = events => decide({ ...day, day: 2, events: [...events, issue] });
  for (const events of [[], [say(2, '我投3号。')], [{ ...statement, hidden: true }],
    [{ ...statement, day: 3 }], [{ ...statement, text: '' }], [{ ...vote, sheriff: true }]]) {
    const { action, audit } = run(events);
    assert.match(action.speech, /8号说要投我/);
    assert.doesNotMatch(action.speech, /前后表态|我的发言和票型/);
    assert.equal(audit.plan.rebuttal, undefined);
  }
  assert.match(run([statement]).action.speech, /前后表态/);
  assert.match(run([vote]).action.speech, /我投过的票/);
  const both = run([statement, vote]);
  assert.match(both.action.speech, /我的发言和票型/);
  assert.deepEqual(both.audit.plan.rebuttal, { speech: 0, ballot: 1 });
});

test('一问多项按实际入选的句式分别核对，短句没答的事项保留原因', () => {
  const events = [say(2, '3号，请说最怀疑谁，为什么？你准备投谁？')];
  const short = decide({ ...day, events, limits: { speech: 3 } });
  const full = decide({ ...day, events });
  const answers = r => Object.fromEntries(r.audit.delivery.speech.answers.map(a => [a.topic, a]));
  assert.equal(answers(short).plan.delivered, true);
  assert.equal(answers(short).suspicion.reason, 'variant');
  assert.equal(answers(short).basis.reason, 'omitted');
  assert.ok(Object.values(answers(full)).every(a => a.delivered && a.actor === 2 && a.eventIndex === 0));
});

test('自定义规划器保留原行动目标却换掉票向文字，或解除争票依据依赖时拒绝', () => {
  const alter = change => createDecider({ ...versions, plan(...args) {
    const plan = planSpeech(...args);
    change(plan);
    return plan;
  } });
  const ballot = { ...day, events: [], options: [{ actionType: 'DAY_VOTE', targets: [4] }], limits: { voteReason: 20 } };
  assert.throws(() => alter(p => { p.fields.行动计划 = '我投7号。'; })(ballot), /未批准/);
  assert.throws(() => alter(p => { p.dependsOn = {}; })({ ...day, events: [say(1, '我验5号是狼。')] }), /未批准/);
});
