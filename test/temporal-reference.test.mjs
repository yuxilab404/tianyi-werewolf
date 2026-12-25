import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';

const vote = (day, round, target, type = 'vote') => ({ type, seat: 3, day, round, target });
const say = (day, text, round = 1) => ({ type: 'speech', day, seat: 2, round, text });
function afterVotes(counts, days) {
  const alive = seatsFor(counts);
  const view = { phase: 'day', round: 1, pk: false, selfSeat: 3, counts, alive, role: 'VILLAGER',
    sheriffSeat: null, privateInfo: {}, events: [], prior: [] };
  for (const [i, targets] of days.entries()) {
    const day = i + 1;
    const options = [{ actionType: 'DAY_VOTE', targets: targets ?? alive }];
    if (!targets) options.push({ actionType: 'DAY_VOTE_ABSTAIN', targets: [] });
    const result = decide({ ...view, day, options, limits: { voteReason: 100 } });
    view.events.push(vote(day, 1, result.action.actionData?.targetSeat ?? null));
    view.prior.push({ day, round: 1, ...result });
  }
  const day = days.length + 1;
  return text => decide({ ...view, day, events: [...view.events, say(day, text)],
    limits: { speech: 250 }, options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
}

for (const counts of [standardEight, standardTwelve]) {
  test(seatsFor(counts).length + ' 人首投前追问当轮意向，昨天投过同一人也不能算作已答依据', () => {
    const reply = afterVotes(counts, [[6]]);
    for (const body of ['这轮首投你为什么要投6号', '本轮，首投你打算投6号吗', '今天首投为什么要投6号']) {
      const { action, audit } = reply('3号，' + body + '？');
      const [question] = audit.plan.questions;
      assert.equal(question.topic, 'plan', body);
      assert.deepEqual(question.about, [6], body);
      assert.deepEqual(audit.plan.continuity.requests, []);
      assert.doesNotMatch(action.speech, /第1天|只有这一种合法投法/);
      if (body.includes('为什么')) {
        assert.equal(audit.delivery.speech.answers.find(a => a.topic === 'basis').delivered, false);
      }
    }
    const history = reply('3号，昨天首投你为什么要投6号？');
    assert.equal(history.audit.plan.continuity.requests[0].voteIndex, 0);
  });
}

test('十二人追问第一天的放逐理由只取第一天的决定，第二天改变票向不会反驳正确前提', () => {
  const reply = afterVotes(standardTwelve, [null, null]);
  const { action, audit } = reply('3号，第一天放逐投给谁？当时为什么投了4号？');
  assert.deepEqual(audit.evidence.ballots.map(b => b.target), [4, 5]);
  const reason = audit.plan.questions.find(q => q.topics.includes('basis'));
  assert.deepEqual([reason.timeRef.ballot, reason.timeRef.day, reason.ballot.target], ['exile', 1, 4]);
  assert.equal(audit.plan.continuity.requests.find(r => r.id === reason.id).voteIndex, 0);
  assert.ok(audit.delivery.speech.answers.every(a => a.delivered));
  assert.equal(action.speech.match(/第1天放逐/g)?.length, 1);
  assert.doesNotMatch(action.speech, /第2天|记录不符/);
});

function ask(text, round = 1) {
  const events = [vote(1, 1, 10, 'sheriffVote'), vote(1, 2, 11, 'sheriffVote'),
    vote(1, 1, 4), vote(1, 2, 5), vote(2, 1, 6), say(3, text, round)];
  const view = { counts: standardTwelve, selfSeat: 3, day: 3, phase: 'day', round, events };
  return questionsFor(view, readTable(view));
}

test('省略日期、票种和轮次的追问沿用同一张票，错误目标只作待核对前提', () => {
  for (const [kind, ballot, target] of [['警选', 'sheriff', 10], ['放逐', 'exile', 4]]) {
    for (const word of ['当时为什么投了', '为何投', '你为什么投给']) {
      const [q] = ask('3号，第一天' + kind + '首投投谁？' + word + '11号？').filter(q => q.topics.includes('basis'));
      assert.deepEqual([q.timeRef.ballot, q.timeRef.day, q.timeRef.round, q.timeRef.target, q.ballot?.target],
        [ballot, 1, 1, 11, target], word);
    }
  }
});

test('切换日期、轮次、票种、听众和当前计划后不沿用旧窗口', () => {
  const follow = part => ask('3号，第一天警选首投投谁？' + part).at(-1);
  assert.equal(follow('第二天为什么投了6号？').ballot.target, 6);
  assert.equal(follow('复投为什么投了11号？').ballot.target, 11);
  assert.equal(follow('第一天放逐复投为什么投了5号？').ballot.target, 5);
  assert.equal(follow('这轮首投你准备投谁？').topic, 'plan');
  assert.equal(follow('4号，当时为什么投了10号？').topics.includes('basis'), false);
  assert.deepEqual(ask('4号，第一天警选首投投谁？3号，当时为什么投了10号？'), []);
  assert.equal(ask('4号，第一天警选首投投谁，3号，第二天为什么投了6号？')[0].ballot.target, 6);
  assert.equal(ask('3号，第一天警选首投投谁，今天首投你准备投谁？').at(-1).topic, 'plan');
  assert.equal(ask('3号，这轮首投你投了谁？')[0].timeRef.day, 3);
  assert.equal(ask('3号，这轮首投你投了谁？')[0].ballot, undefined);
  assert.equal(ask('3号，这轮复投你为什么要投4号？', 2)[0].topic, 'plan');
});

test('十二人首日询问本轮已投时不能借用更早的警选结果', () => {
  const view = { counts: standardTwelve, selfSeat: 3, day: 1, phase: 'day', round: 1,
    events: [vote(1, 1, 10, 'sheriffVote'), say(1, '3号，这轮首投你投了谁？')] };
  const [question] = questionsFor(view, readTable(view));
  assert.equal(question.timeRef.ballot, 'exile');
  assert.equal(question.ballot, undefined);
});

test('同一听众切换警选与放逐只共享明示日期，不把警选默认日期或轮次外推', () => {
  const history = [vote(1, 1, 10, 'sheriffVote'), vote(1, 1, 4), vote(2, 1, 6)];
  const text = '3号，第一天，警选首投投谁，放逐首投为什么投了4号？';
  const { action, audit } = decide({ counts: standardTwelve, alive: seatsFor(standardTwelve),
    selfSeat: 3, role: 'VILLAGER', privateInfo: {}, sheriffSeat: null, day: 3, phase: 'day', round: 1,
    events: [...history, say(3, text)], options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 250 } });
  assert.deepEqual(audit.plan.continuity.requests.map(q => q.ballotEventIndices), [[0], [1]]);
  assert.match(action.speech, /第1天警长竞选首投我投了10号.*第1天放逐首投我投了4号/);
  assert.doesNotMatch(action.speech, /第2天|记录不符/);
  for (const [first, next, day, round, target] of [
    ['第一天警选复投', '放逐首投', 1, 1, 4],
    ['第一天放逐首投', '警选复投', 1, 2, 11],
    ['第一天警选复投', '放逐', 1, null, undefined],
    ['警选复投', '放逐首投', null, 1, 6],
    ['第一天警选首投', '昨天放逐首投', 2, 1, 6],
  ]) {
    const [election, q] = ask('3号，' + first + '投谁，' + next + '投了谁？');
    assert.equal(election.timeRef.day, 1);
    assert.deepEqual([q.timeRef.day, q.timeRef.round, q.ballot?.target], [day, round, target]);
  }
});

for (const counts of [standardEight, standardTwelve]) {
  test(seatsFor(counts).length + ' 人追问本轮投票理由，查杀只能解释匹配的目标或开放的票向提问', () => {
    const reply = body => decide({ counts, alive: seatsFor(counts), selfSeat: 3, role: 'SEER',
      privateInfo: { checks: [{ day: 1, seat: 6, wolf: true }] }, sheriffSeat: null, day: 1, phase: 'day', round: 1,
      events: [say(1, '3号，' + body)], options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 250 } });
    for (const [body, expected] of [
      ['本轮你为何弃票？', false], ['今天你为什么想投4号或5号？', false],
      ['今天你为什么想投6号或5号？', false], ['今天你为什么想投6号，5号？', false], ['这轮为何投他？', false],
      ['今天为什么投4号？', false], ['今天想弃票吗？为什么？', false],
      ['今天想投6号吗？为什么？', true], ['这轮投给谁？为什么？', true],
      ['你今天为什么想投6号？', true], ['你打算投谁，依据呢？', true], ['你今天票向呢？为什么？', true],
    ]) {
      const { action, audit } = reply(body);
      assert.match(action.speech, /验6号是狼.*我投6号/);
      assert.equal(audit.delivery.speech.answers.find(a => a.topic === 'basis')?.delivered, expected, body);
    }
    const { audit } = reply('今天你为何弃票？今天你为什么想投4号或5号？今天想投谁？为什么？');
    const [abstain, ambiguous, open] = audit.plan.questions;
    assert.equal(abstain.timeRef.target, null);
    assert.equal(ambiguous.timeRef.ambiguous, true);
    assert.ok(!Object.hasOwn(open.timeRef, 'target') && !open.timeRef.ambiguous);
    assert.deepEqual(audit.delivery.speech.answers.filter(a => a.topic === 'basis').map(a => a.delivered),
      [false, false, true]);
  });
}
