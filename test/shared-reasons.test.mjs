import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';

const say = (seat, text, day = 2) => ({ type: 'speech', seat, text, day, round: 1 });
const cast = (round = 1) => ({ type: 'vote', seat: 3, day: 2, round, target: 4 });

function game(counts = standardEight, targets = seatsFor(counts), { before = [], after } = {}) {
  const base = { day: 2, phase: 'day', round: 1, selfSeat: 3, counts, sheriffSeat: null, role: 'SEER',
    alive: seatsFor(counts), privateInfo: { checks: [{ day: 1, seat: 4, wolf: true }, { day: 2, seat: 6, wolf: true }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 } };

  const first = { day: 2, round: 1, ...decide({ ...base, events: before, prior: [] }) };
  const others = after ?? base.alive.filter(s => ![3, 4, 6].includes(s)).map(s => say(s, '我投4号。'));
  const events = [...before, say(3, first.action.speech), ...others];
  const vote = { day: 2, round: 1, ...decide({ ...base, events, prior: [first],
    options: [{ actionType: 'DAY_VOTE', targets }], limits: { voteReason: 210 } }) };
  vote.action.voteReason = '私下记事';
  const ballot = { ...cast(), target: vote.action.actionData.targetSeat };
  return { ...base, day: 3, events: [...events, ballot], prior: [first, vote] };
}

const ask = (view, text, speech = 210) => decide({ ...view, limits: { speech },
  events: [...view.events, say(1, '3号，' + text, 3)] });
const basis = r => r.audit.delivery.speech.answers.filter(a => a.topic === 'basis').map(a => a.delivered);
const why = '昨天首投为什么投4号？';

test('同轮承诺和实投已有公开原因，普通提问、改票追问与开放问法共用这份依据', () => {
  const view = game();
  for (const text of [why, '昨天首投为什么改投4号？', '昨天首投投了谁？为什么？']) {
    const result = ask(view, text);
    assert.deepEqual(basis(result), [true]);
    const [request] = result.audit.plan.continuity.requests;
    assert.equal(request.driver, 'another-check');
    assert.equal(request.voteIndex, 1);
    assert.match(result.action.speech, /首投我投了4号。先前说投6号。两席都是我的查杀，当时按票型选择合票/);
    assert.doesNotMatch(result.action.speech, /说不准|【改票说明】|私下记事/);
  }
});

test('两席查杀同分时保留复算出的取舍，不能说成按票型合票', () => {
  const view = game(standardEight, seatsFor(standardEight), {
    before: [say(1, '我投4号。')], after: [say(7, '我投6号。')],
  });
  for (const question of ['昨天首投为什么投6号？', '昨天首投为什么改投6号？']) {
    const result = ask(view, question);
    assert.deepEqual(basis(result), [true]);
    assert.equal(result.audit.plan.continuity.requests[0].driver, 'tie');
    assert.match(result.action.speech, /首投我投了6号。先前说投4号。.*打平/);
    assert.doesNotMatch(result.action.speech, /按票型选择合票|说不准|【改票说明】/);
  }
});

test('只核销已经实发且能从公开原文核对的理由，短稿只交付票向', () => {
  const view = game();
  for (const limit of [40, 210]) {
    const result = ask(view, why, limit);
    const [q] = result.audit.plan.continuity.requests;
    assert.ok(q.correction.proof);
    assert.equal(result.action.speech.includes(q.correction.proof), limit === 210);
    assert.deepEqual(basis(result), [limit === 210]);
    assert.ok(result.audit.delivery.speech.answers.some(a => a.topic === 'history' && a.delivered));
    const next = events => decide({ ...view, day: 4, events,
      prior: [...view.prior, { day: 3, round: 1, ...result }] }).audit.plan.continuity.commitments[0].status;
    assert.equal(next(view.events), 'changed');
    assert.equal(next([...view.events, say(3, result.action.speech, 3)]), limit === 210 ? 'explained' : 'changed');
  }
});

test('同一天两轮投同一人也分别核对，复投不能借首投依据，错误前提不能认领', () => {
  const view = game();
  view.events.push(cast(2));
  const result = ask(view, '昨天首投为什么投4号，复投为什么投4号？');
  assert.deepEqual(basis(result), [true, false]);
  assert.deepEqual(result.audit.plan.continuity.requests.map(q => q.correction?.round), [1, undefined]);
  assert.deepEqual(basis(ask(view, '昨天首投为什么投6号？')), [false]);
});

test('十二人同日同目标，放逐改票说明不能用作警选或票种不明的依据', () => {
  const view = game(standardTwelve);
  view.events.unshift({ ...cast(), type: 'sheriffVote' });
  const exile = ask(view, '昨天放逐首投为什么投4号？');
  assert.deepEqual(basis(exile), [true]);
  assert.match(exile.audit.plan.continuity.history[0], /放逐首投.*按票型选择合票/);
  for (const text of ['昨天警选首投为什么投4号？', why]) {
    const result = ask(view, text);
    assert.deepEqual(basis(result), [false]);
    assert.doesNotMatch(result.audit.plan.continuity.history[0], /先前说投|查杀|合票/);
  }
});

test('候选移除只解释原目标不可投，选新目标要另有依据', () => {
  const view = game(standardEight, [4, 5]);
  for (const text of [why, '昨天首投为什么改投4号？', '昨天首投投了谁？为什么？']) {
    const result = ask(view, text);
    assert.deepEqual(basis(result), [false]);
    assert.match(result.action.speech, /6号已不在候选里。.*为什么选这一票，我说不准/);
    assert.doesNotMatch(result.action.speech, /【改票说明】|私下记事/);
  }
  const only = ask(game(standardEight, [4]), why);
  assert.deepEqual(basis(only), [true]);
  assert.match(only.action.speech, /6号已不在候选里。.*只有这一种合法投法/);
});

test('缺任一席获准查验或无法复算当时的选择时，合票理由不得公开或核销', () => {
  const view = game();
  for (const check of view.privateInfo.checks) {
    const result = ask({ ...view, privateInfo: { checks: [check] } }, why);
    assert.deepEqual(basis(result), [false]);
    assert.doesNotMatch(result.action.speech, /两席都是我的查杀|按票型选择合票|私下记事/);
  }
  view.prior[1].audit.ballotMethod = 'custom';
  const result = ask(view, why);
  assert.deepEqual(basis(result), [false]);
  assert.doesNotMatch(result.action.speech, /按票型选择合票|私下记事/);
  assert.equal(result.audit.plan.continuity.requests[0].correction.proof, undefined);
});
