import assert from 'node:assert/strict';
import test from 'node:test';
import { continuityFor } from '../core/continuity.mjs';
import { readTable } from '../core/evidence.mjs';
import { deliver } from '../core/speech.mjs';
import { questionsFor } from '../core/questions.mjs';
import { eightSeats } from '../core/board.mjs';

const speech = (seat, text, day = 1, round = 1) => ({ type: 'speech', seat, text, day, round });
const vote = (target, round = 1, seat = 3) => ({ type: 'vote', day: 1, round, seat, target });
const asked = text => speech(2, '3号，' + text, 2);
const said = (text, plan, day = 1) => ({ day, action: { actionType: 'DAY_SPEAK', speech: text },
  audit: { plan } });
function run(events, prior = [], plan = {}, params = {}) {
  const view = { selfSeat: 3, day: 2, phase: 'day', round: 1, alive: eightSeats, events, prior,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], ...params };
  const evidence = readTable(view);
  return continuityFor(view, { actionType: 'DAY_SPEAK', questions: questionsFor(view, evidence), ...plan }, evidence);
}

test('首投和复投分开核对，按实际轮次澄清错误前提，不能从换人倒推原因', () => {
  const records = [vote(2), vote(6, 2)];
  const result = run([...records, asked('你昨天复投为什么投2号？')]);
  assert.match(result.history[0], /回应2号，第1天首投我投了2号。第1天复投我投了6号。.*和记录不符/);
  assert.deepEqual(result.requests[0].ballotEventIndices, [0, 1]);
  assert.doesNotMatch(result.history[0], /不在复投候选|合票|身份/);
  const both = run([vote(null), vote(6, 2), asked('昨天首投和复投各投谁？')]);
  assert.match(both.history[0], /首投我弃票。.*复投我投了6号/);
  assert.equal(both.correction, undefined);
});

test('仅按当时实际候选解释复投变化，私人理由不公开', () => {
  const records = [vote(4), vote(6, 2), asked('昨天首投和复投各投谁？为什么换人？')];
  const attempt = (targetSeat, round = 1) => ({ day: 1, round, action: { actionType: 'DAY_VOTE', actionData: { targetSeat },
    voteReason: '只给本席看' }, audit: { alternatives: [{ target: 6 }, { target: 7 }] } });
  const result = run(records, [attempt(4), attempt(6, 2)]);
  assert.match(result.history[0], /4号不在复投候选/);
  assert.doesNotMatch(JSON.stringify(result), /只给本席看/);
  assert.doesNotMatch(run(records, [attempt(4), attempt(7, 2)]).history[0], /候选/);
});

test('缺失、私有和越过当前窗口的票均不能代答，重复输入只保留一条', () => {
  const events = [{ ...vote(7, 2), private: true }, vote(2), vote(2), { ...vote(6), day: 2 },
    asked('昨天首投和复投各投谁？')];
  const result = run(events);
  assert.match(result.history[0], /首投我投了2号。.*复投没有可核对的投票记录/);
  assert.deepEqual(result.requests[0].ballotEventIndices, [1]);
  assert.deepEqual(result.requests[0].missing, [2]);
  assert.doesNotMatch(result.history[0], /投了[67]号/);
  const yesterday = run([vote(4), speech(2, '3号，你上轮投给谁了？', 3)], [], {}, { day: 3 });
  assert.match(yesterday.history[0], /没有可核对/);
  assert.equal(run([vote(4)], [], { actionType: 'WOLF_KILL' }).history, undefined);
});

const words = '【行动计划】我投4号。';
const pledge = said(words, { committed: true, target: 4, fields: { 行动计划: ['我投4号。'] } });
const change = { from: 4, to: 6, wasProbe: false, reason: 'candidate-removed' };
const decision = { day: 1, round: 1, action: { actionType: 'DAY_VOTE', actionData: { targetSeat: 6 }, voteReason: '私有标签' },
  audit: { change, alternatives: [{ target: 6 }, { target: 7 }] } };

test('失约须核对实际交付、同轮承诺和实投，改票说明公开后才关闭', () => {
  const events = [speech(3, words), vote(6)];
  const prior = [pledge, decision];
  const first = run(events, prior);
  assert.match(first.correction[0], /说投4号，首投实际投了6号。.*候选/);
  assert.doesNotMatch(first.correction[0], /私有标签/);
  const text = '【改票说明】' + first.correction[0];
  const next = [...prior, said(text, { correction: first.change, fields: { 改票说明: first.correction } }, 2)];
  assert.deepEqual(run(events, next).correction, first.correction);
  const explained = run([...events, speech(3, text, 2)], next, {}, { day: 3 });
  assert.equal(explained.commitments[0].status, 'explained');
  assert.equal(explained.correction, undefined);
  assert.equal(run([events[0], vote(4), vote(6, 2)], prior).commitments[0].status, 'fulfilled');
  assert.equal(run([events[0], vote(6, 2)], prior).correction, undefined);
  assert.equal(run([events[0]], prior).commitments[0].status, 'unverified');
  assert.equal(run([speech(3, words, 1, 2), vote(6)], prior).correction, undefined);
  assert.equal(run([speech(3, '我还没定票。'), vote(6)], prior).correction, undefined);
  assert.equal(run(events, [decision]).correction, undefined);
});

test('失约可核实但私下理由不能查证时保留未知，撤回或附条件不登记为定票', () => {
  const actual = [speech(3, words), vote(6)];
  const reports = [{ day: 1, seat: 4, wolf: true }, { day: 1, seat: 6, wolf: true }];
  const checked = { ...decision, audit: { change: { ...change, reason: 'another-check' } } };
  assert.doesNotMatch(run(actual, [pledge, checked]).correction[0], /查杀/);
  assert.match(run(actual, [pledge, checked], { identity: 'SEER', reports }, { role: 'SEER' }).correction[0], /两席.*查杀/);
  assert.match(run(actual, [pledge]).correction[0], /说不准/);
  assert.equal(run([actual[0], speech(3, '我撤回投4号。'), vote(6)], [pledge, decision]).correction, undefined);
  const conditional = '如果他不解释，我投4号。';
  assert.equal(run([speech(3, conditional), vote(6)],
    [said(conditional, pledge.audit.plan), decision]).correction, undefined);
});

const probe = '6号，你最怀疑谁？哪句发言让你这么判断？';
const inquiry = { actor: 6, kind: 'suspicion', target: null };
const ask = said('【追问】' + probe, { outreach: { inquiry }, fields: { 追问: [probe] } });
const opening = speech(3, ask.action.speech);

test('核对本席确实问过的问题，答复只引用可举证的本人立场，过期和已跟进的停止复述', () => {
  const answer = speech(6, '我怀疑4号，因为他改了票。');
  const result = run([opening, answer], [ask]);
  assert.equal(result.inquiries[0].status, 'answered');
  assert.match(result.followup[0], /6号.*怀疑4号/);
  const afterVote = [opening, answer, ...eightSeats.map(s => vote(null, 1, s))];
  assert.match(run(afterVote, [ask]).followup[0], /6号.*怀疑4号/);
  assert.equal(run([...afterVote, speech(6, '我相信4号。', 2)], [ask]).followup, undefined);
  assert.equal(run([...afterVote, speech(6, '撤回对4号的怀疑。', 2)], [ask]).followup, undefined);
  assert.doesNotMatch(result.followup[0], /改了票/);
  assert.equal(run([opening, answer, speech(6, '我相信4号。', 2)], [ask]).followup, undefined);
  const text = '【跟进】' + result.followup[0];
  const later = said(text, { fields: { 跟进: result.followup } }, 2);
  assert.equal(run([opening, answer, speech(3, text, 2)], [ask, later]).followup, undefined);
  assert.deepEqual(run([speech(3, '过。'), answer], [ask]).inquiries, []);
  assert.deepEqual(run([opening, answer], []).inquiries, []);
});

test('只答对象、答非所问、尚待回应与失去机会分别记录，不把沉默写成故意回避', () => {
  const status = (extra = [], params = {}) => run([opening, ...extra], [ask], {}, params).inquiries[0].status;
  assert.equal(status([speech(6, '我怀疑5号。')]), 'partial');
  assert.equal(status([speech(6, '2号说我怀疑5号。')]), 'unresolved');
  assert.equal(status([speech(6, '我是平民。')]), 'unresolved');
  assert.equal(status([speech(6, '我怀疑5号。', 1, 2)]), 'no-opportunity');
  assert.equal(status([], { day: 1 }), 'pending');
  assert.equal(status(), 'no-opportunity');
});

test('同一改票疑点不重复追问，新一天独立的票型可以重新问', () => {
  const point = { kind: 'switch', day: 1, round: 1, from: 4, to: 5 };
  const question = '6号，你为什么改投5号？';
  const prior = [said(question, { fields: { 追问: [question] }, target: 6, point }, 2)];
  const events = [speech(6, '我投4号。'), vote(5, 1, 6), speech(3, question, 2), speech(6, '我投了5号。', 2)];
  const audit = run(events, prior, { target: 6, point }, { day: 3 });
  assert.equal(audit.suppressProbe, true);
  assert.match(audit.followup[0], /首投相符.*原因还得另核/);
  assert.equal(run(events, prior, { target: 6, point: { ...point, day: 2 } }, { day: 3 }).suppressProbe, false);
});

test('用完整首投重算复投候选，漏一票或不该有复投时不推断候选变化', () => {
  const before = [5, 5, 7, 6, 6, 5, 6, null].map((target, i) => vote(target, 1, i + 1));
  const after = [vote(5, 2), asked('昨天首投和复投各投谁？为什么换人？')];
  const full = run([...before, ...after]);
  assert.match(full.history[0], /7号不在复投候选里/);
  assert.deepEqual(full.requests[0].tally.leaders, [5, 6]);
  assert.doesNotMatch(run([...before.slice(0, -1), ...after]).history[0], /候选/);
  assert.doesNotMatch(run([...before.slice(0, -1), vote(5, 1, 8), ...after]).history[0], /候选/);
});

test('核对无标签短句及实际入选的栏目，省略的追问不能从别栏同文恢复', () => {
  const delivered = (plan, limit) => {
    const { text, delivery } = deliver(plan, limit);
    return { day: 1, action: { actionType: 'DAY_SPEAK', speech: text },
      audit: { plan, delivery: { speech: delivery } } };
  };
  const short = delivered({ ...pledge.audit.plan, required: ['行动计划'], fields: { 行动计划: ['我投4号。', '投4'] } }, 2);
  assert.equal(short.action.speech, '投4');
  assert.match(run([speech(3, '投4'), vote(6)], [short, decision]).correction[0], /4号.*6号/);
  const omitted = delivered({ ...ask.audit.plan, required: ['当前判断'], fields: { 当前判断: probe, 追问: probe } }, probe.length);
  const result = run([speech(3, omitted.action.speech), speech(6, '我怀疑4号。')], [omitted]);
  assert.deepEqual(result.inquiries, []);
});

test('公开行动栏由签发记录核准，外部语义模型漏读本席承诺不影响履约核对', () => {
  const view = { day: 2, selfSeat: 3, events: [speech(3, words), vote(6)], prior: [pledge, decision] };
  const evidence = readTable(view, () => []).confirmed;
  assert.equal(evidence.ballots[0].promised, null);
  const result = continuityFor(view, { actionType: 'DAY_SPEAK' }, evidence);
  assert.match(result.correction[0], /说投4号，首投实际投了6号/);
  const missing = continuityFor(view, { actionType: 'DAY_SPEAK' }, { events: [] });
  assert.deepEqual(missing.ballots, []);
  assert.equal(missing.correction, undefined);
});

test('兑现公开查票约定，不把履约升格为好人依据', () => {
  const text = '我会对照大家的发言和实际投票。';
  const prior = [said(text, { fields: { 行动计划: text } })];
  const events = [speech(3, text), speech(4, '我投5号。'), vote(5, 1, 4)];
  const result = run(events, prior, { target: 4 });
  assert.deepEqual(result.review, { promiseEventIndex: 0, ballotEventIndices: [2] });
  assert.match(result.followup[0], /第1天首投.*4号说投5号.*实际也投/);
  assert.doesNotMatch(result.followup[0], /好人|狼人/);
  assert.equal(run(events.slice(1), prior).followup, undefined);
  assert.equal(run([events[0], speech(4, '我倾向投5号。'), events[2]], prior).followup, undefined);
});

test('同一票型答多人时合并，短句保留日次、票轮、弃票与两位听众', () => {
  const events = [vote(7), vote(null, 2), asked('昨天首投和复投各投谁？'), speech(4, '3号，你昨天投给谁了？', 2)];
  const result = run(events);
  assert.equal(result.requests.length, 2);
  for (const text of result.history) {
    assert.match(text, /4号、2号.*第1天.*首投.*7号.*复投.*弃票/);
    assert.equal(text.match(/首投/g).length, 1);
  }
  assert.ok(result.history.at(-1).length < result.history[0].length);
});

test('两轮实投相同，先纠正换人的前提', () => {
  for (const target of [4, null]) {
    const result = run([vote(target), vote(target, 2), asked('昨天首投和复投各投谁？为什么换人？')]);
    for (const reply of result.history) {
      assert.match(reply, /两轮实投没有变化/);
      assert.doesNotMatch(reply, /说不准|不在复投候选/);
    }
  }
});

test('曾交代改票事实却没有说出可核对理由，仍需保留未说明状态', () => {
  const events = [speech(3, words), vote(6)];
  const prior = [pledge, { ...decision, audit: { change: { ...change, reason: 'vote-shift' } } }];
  const first = run(events, prior);
  assert.match(first.correction[0], /说不准/);
  const text = '【改票说明】' + first.correction[0];
  const next = [...prior, said(text, { correction: first.change, fields: { 改票说明: first.correction } }, 2)];
  const followup = run([...events, speech(3, text, 2)], next, {}, { day: 3 });
  assert.equal(followup.commitments[0].status, 'changed');
});
