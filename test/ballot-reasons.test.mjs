import test from 'node:test';
import assert from 'node:assert/strict';
import { planSpeech } from '../core/plans.mjs';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { decide, createDecider, versions } from '../core/engine.mjs';

const say = (seat, text, day = 2) => ({ type: 'speech', seat, text, day, round: 1 });
const cast = (target, round = 1) => ({ type: 'vote', seat: 3, day: 1, round, target });
const events = [say(4, '我投5号。', 1), say(5, '我是平民。', 1)];
const position = counts => ({ day: 1, phase: 'day', round: 1, pk: false, selfSeat: 3, counts,
  alive: seatsFor(counts), role: 'VILLAGER', sheriffSeat: null, privateInfo: {}, events,
  options: [{ actionType: 'DAY_VOTE', targets: [4, 5, 6] }], limits: { voteReason: 100 } });
const respond = (before, current, prior = [], limit = 210, run = decide) => run({ ...before,
  day: 2, events: current, prior, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: limit } });
const answers = (reply, actor = 2) => Object.fromEntries(reply.audit.delivery.speech.answers
  .filter(a => a.actor === actor).map(a => [a.topic, a.delivered]));
const why = target => say(2, '3号，昨天首投为什么投' + target + '号？');
const priorVote = (view, run = decide) => ({ day: view.day, round: view.round, ...run(view) });
const unknown = { ballot: true, history: true, basis: false };

for (const counts of [standardEight, standardTwelve]) {
  const size = seatsFor(counts).length;
  test(size + ' 人按投票当时的取舍解释，无需事先说出关注对象，后来的证据不回填', () => {
    const view = position(counts);
    const vote = priorVote(view);
    vote.action.voteReason = '私下记事';
    const seat = vote.action.actionData.targetSeat;
    const answer = more => respond(view, [...events, cast(seat), ...more, why(seat)], [vote]);
    const first = answer([]);
    const updated = answer([say(7, '我验' + seat + '号是查杀。')]);
    for (const r of [first, updated]) {
      assert.equal(answers(r).basis, true);
      assert.equal(r.audit.plan.continuity.requests[0].voteIndex, 0);
      assert.match(r.action.speech, /当时.*狼面/);
      assert.doesNotMatch(r.audit.plan.continuity.history[0], /说不准|公开关注|私下记事|查杀|平民|预言家/);
    }
    assert.deepEqual(first.audit.plan.continuity.history, updated.audit.plan.continuity.history);
  });

  test(size + ' 人实投、错轮、错对象、意见和缺证分开，不拿未采用的理由销账', () => {
    const view = position(counts);
    const vote = priorVote(view);
    const seat = vote.action.actionData.targetSeat;
    const ask = [...events, cast(seat), why(seat)];
    const wrong = structuredClone(vote);
    wrong.audit.selected.target = 8;
    for (const prior of [[], [{ ...vote, round: 2 }], [vote, vote], [wrong],
      [{ ...vote, action: { actionType: 'DAY_SPEAK', speech: '我打算投' + seat + '号。' } }]]) {
      assert.deepEqual(answers(respond(view, ask, prior)), unknown);
    }
    const wrongObject = respond(view, [cast(seat), why(8)], [vote]);
    assert.deepEqual(answers(wrongObject), unknown);
    assert.doesNotMatch(wrongObject.audit.plan.continuity.history[0], /狼面|投了8号/);
    const absent = respond(view, [why(seat)], [vote]);
    assert.ok(Object.values(answers(absent)).every(v => !v));
  });
}

test('同席同日两轮各用原票，答复变短后如实核销票向与理由', () => {
  const view = position(standardEight);
  const vote = priorVote(view);
  const seat = vote.action.actionData.targetSeat;
  const current = [...events, cast(seat), cast(5, 2), why(seat), say(7, '3号，昨天复投为什么投5号？')];
  const full = respond(view, current, [vote]);
  assert.equal(answers(full).basis, true);
  assert.deepEqual(answers(full, 7), unknown);
  const replies = [10, 35, 55, 90, 180].map(n => respond(view, current, [vote], n));
  for (const r of replies) {
    assert.equal(answers(r).basis, r.action.speech.includes('狼面'));
    assert.equal(answers(r, 7).basis, false);
  }
});

test('预测票可以影响选择但不能当作实投或定狼，替换排序时不编造默认动机', () => {
  const view = { ...position(standardEight), events: [] };
  const predicted = createDecider({ ...versions, predict: () => ({ 2: 5 }) });
  const vote = priorVote(view, predicted);
  const seat = vote.action.actionData.targetSeat;
  const reply = respond(view, [cast(seat), why(seat)], [vote]);
  assert.match(reply.audit.plan.continuity.history[0], /预计.*合票/);
  assert.doesNotMatch(reply.audit.plan.continuity.history[0], /2号投|最怀疑/);
  const customized = createDecider({ ...versions, rank: candidates => candidates });
  const other = priorVote(view, customized);
  const target = other.action.actionData.targetSeat;
  assert.deepEqual(answers(respond(view, [cast(target), why(target)], [other])), unknown);
});

test('同一人分轮追问，不能从今天或后来一天借票，也不把两轮的问题合为一题', () => {
  const view = position(standardEight);
  const vote = priorVote(view);
  const target = vote.action.actionData.targetSeat;
  const text = '3号，第一天首投为什么投' + target + '号，复投为什么投5号？';
  const eventsNow = [...events, cast(target), cast(5, 2), { ...cast(5, 2), day: 2 }, say(2, text, 3)];
  const r = decide({ ...view, day: 3, events: eventsNow, prior: [vote],
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 200 } });
  assert.deepEqual(r.audit.plan.continuity.requests.map(q => [q.day, q.rounds]), [[1, [1]], [1, [2]]]);
  assert.deepEqual(r.audit.delivery.speech.answers.filter(a => a.topic === 'basis').map(a => a.delivered),
    [true, false]);
});

test('并列、弃票、被问他人和错误前提都不能硬套身份判断', () => {
  const view = { ...position(standardEight), events: [] };
  const vote = priorVote(view);
  const target = vote.action.actionData.targetSeat;
  const ask = text => respond(view, [cast(target), say(2, text)], [vote]);
  const tied = ask('3号，昨天首投为什么投' + target + '号？');
  assert.equal(answers(tied).basis, true);
  assert.match(tied.audit.plan.continuity.history[0], /打平/);
  assert.deepEqual(answers(ask('3号，昨天为什么没投' + target + '号？')), unknown);
  assert.deepEqual(answers(ask('3号，昨天为什么投4号或5号？')), unknown);
  assert.equal(ask('8号，昨天首投为什么投4号？').audit.plan.continuity.requests.length, 0);
  const abstain = { ...view, options: [{ actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] };
  const reply = respond(view, [cast(null), say(2, '3号，昨天为什么弃票？')], [priorVote(abstain)]);
  assert.deepEqual(answers(reply), { ballot: true, history: true, basis: true });
  assert.match(reply.audit.plan.continuity.history[0], /弃票.*只有这一种/);
});

test('追问主动弃票时不从系统未投、同日警选票或待投计划推断动机', () => {
  const view = position(standardTwelve);
  const vote = priorVote(view);
  const target = vote.action.actionData.targetSeat;
  const simple = respond(view, [{ ...cast(target), type: 'sheriffVote' }, cast(null),
    say(2, '3号，昨天警长竞选为什么投' + target + '号？')], [vote]);
  assert.deepEqual(answers(simple), unknown);
  const missed = respond(view, [{ type: 'missedVote', seat: 3, day: 1, round: 1, sheriff: false,
    outcome: 'timeout' }, say(2, '3号，昨天为什么弃票？')], [vote]);
  assert.deepEqual(answers(missed), { ballot: false, history: true, basis: false });
  assert.match(missed.audit.plan.continuity.history[0], /超时未投票/);
});

test('只在过去投票确实采用可解释的默认策略时引用比较，不公开私下理由和确定身份', () => {
  const view = position(standardEight);
  const vote = priorVote(view);
  const seat = vote.action.actionData.targetSeat;
  const ask = row => respond(view, [cast(seat), why(seat)], [row]);
  const old = structuredClone(vote);
  delete old.audit.ballotMethod;
  assert.equal(answers(ask(old)).basis, true);
  for (const mutate of [
    r => { r.round = undefined; },
    r => { r.audit.strategyVersion = 'other'; },
    r => { r.audit.roleCertainty[seat].wolf = true; },
    r => { r.audit.alternatives[0].own = null; },
    r => { r.audit.plan.target = 8; },
  ]) {
    const x = structuredClone(vote);
    mutate(x);
    assert.deepEqual(answers(ask(x)), unknown);
  }
});

test('选择器去掉理由后只核销票向，重新排序变体时仍由实际获准文字决定', () => {
  const view = position(standardEight);
  const vote = priorVote(view);
  const seat = vote.action.actionData.targetSeat;
  const select = retain => createDecider({ ...versions, plan: (...args) => {
    const plan = planSpeech(...args);
    const field = plan.fields.回应质疑;
    plan.fields.回应质疑 = [retain ? field[1] : field.at(-1)];
    return plan;
  } });
  for (const retain of [true, false]) {
    const result = respond(view, [cast(seat), why(seat)], [vote], 200, select(retain));
    assert.equal(answers(result).basis, retain);
    assert.equal(answers(result).history, true);
    assert.equal(result.action.speech.includes('狼面'), retain);
  }
});
