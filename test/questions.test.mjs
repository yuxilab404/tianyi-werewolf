import assert from 'node:assert/strict';
import test from 'node:test';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';

const say = (text, seat = 2) => ({ type: 'speech', day: 3, round: 1, seat, text });
const cast = (day, round, target) => ({ type: 'vote', seat: 3, day, round, target });
function questions(events, overrides = {}) {
  const view = { selfSeat: 3, day: 3, phase: 'day', round: 1, events, ...overrides };
  const table = readTable(view);
  return questionsFor(view, table);
}
const ask = text => questions([say(text)]);

test('点名、并列听众和多个子问共用发言出处，讨论对象不成为听众', () => {
  const text = '我说完了。三号、５号，请分别说出你最怀疑谁、凭什么，今天投不投４号？';
  const [q] = ask(text);
  assert.deepEqual(q.addressees, [3, 5]);
  assert.deepEqual(q.topics, ['suspicion', 'basis', 'plan']);
  assert.equal(q.actor, 2);
  assert.equal(q.mode, 'imperative');
  assert.equal(text.slice(q.span.start, q.span.end), text.slice(5));
  assert.deepEqual(ask('我想问3和4号，你们准备投谁？')[0].addressees, [3, 4]);
  assert.deepEqual(ask('先说到这里，我再问3号，最疑谁？为什么？投不投？')[0].topics,
    ['suspicion', 'basis', 'plan']);
  assert.deepEqual(ask('4号，请说出身份；3号，报一下验人结果。')[0].topics, ['checks']);
  assert.deepEqual(ask('3号，你是什么身份？4号，你准备投谁？')[0].topics, ['identity']);
});

test('请求后的条件施压和本人陈述不扩充或撤销前面的请求', () => {
  for (const [text, topics] of [
    ['3号请报最怀疑谁和依据，若不说我就考虑投3号。', ['suspicion', 'basis']],
    ['3号收尾，请直接说最怀疑谁，票投谁，不给方向我会重新考虑。', ['suspicion', 'plan']],
    ['3号，请报身份，我投5号。', ['identity']],
    ['3号，请讲出你最怀疑谁，4号说他打算投我。', ['suspicion']],
    ['3号，请报身份和验人结果。', ['identity', 'checks']],
  ]) {
    const [q] = ask(text);
    assert.deepEqual(q.topics, topics, text);
    assert.doesNotMatch(text.slice(q.span.start, q.span.end), /若不说|不给方向|我投|4号说/);
  }
  const text = '3号说出身份，4号你先过，3号再报验人。';
  const rows = ask(text);
  assert.deepEqual(rows.map(q => text.slice(q.span.start, q.span.end)), ['3号说出身份', '3号再报验人。']);
  assert.equal(new Set(rows.map(q => q.id)).size, 2);
});

test('复核合成对照中的直接问题，施压和提问可以同时存在', () => {
  for (let seat = 1; seat <= 8; seat++) {
    const actor = seat % 8 + 1;
    const other = actor % 8 + 1;
    for (const [text, topics] of [
      [seat + '号，你是什么身份？', ['identity']],
      [seat + '号，你准备投谁？', ['plan']],
      [seat + '号，你验了谁？', ['checks']],
      [seat + '号，你最怀疑谁，为什么？', ['suspicion', 'basis']],
      ['我的意见说完了。' + seat + '号，你准备投谁？', ['plan']],
      [seat + '号请讲出你怀疑的对象和依据。', ['suspicion', 'basis']],
    ]) {
      const [q] = questions([say('我怀疑' + seat + '号。', other), say(text, actor)], { selfSeat: seat });
      assert.equal(q.actor, actor);
      assert.deepEqual(q.topics, topics);
      assert.equal(q.eventIndex, 1);
    }
  }
});

test('引语、否认、条件、转述及提及他人均不建立本席答复义务', () => {
  for (const text of [
    '有人问“3号，你准备投谁？”', '他刚才说：「她问‘3号，你验了谁？’」',
    '4号问：3号，你最怀疑谁？', '我转述一下，3号你准备投谁？', '听说有人问3号准备投谁。',
    '我没有问3号你准备投谁？', '若3号不回应，我再问他投谁。', '如果进入平票，3号你准备投谁？',
    '3号，如果他是狼，你投谁？', '3号不回答，我就投他。', '3号，不用告诉我你投谁。',
    '3号问我投谁。', '3号，你知道他验了谁？', '3号，4号昨天投了谁？', '3号，你觉得7号是什么身份？',
    '3号，你听到“5号，你上轮投给谁？”了吗？', '4号，为什么投3号？', '13号，你准备投谁？',
    '3号，我已经说过了。4号，你验了谁？', '3号，你的投票依据是什么？', '3号，请投5号。',
    '3号，你准备投谁？刚才的问题我收回。', '3号，你验了谁？算了，不问了。',
    '3号，你说你是预言家。', '3号，你的身份不用回答。', '3号，你今晚准备验谁？',
    '3号，你不是说过他投谁了吗？', '有人问过：\n3号，你准备投谁？',
    '3号，你听说了吗？4号已经投我了。', '3号，我想问的是4号准备投谁？',
  ]) assert.deepEqual(ask(text), [], text);
  assert.deepEqual(ask('有人问“3号，你验了谁？”我想问3号，你最怀疑谁？')[0].topics, ['suspicion']);
  assert.deepEqual(ask('3号，别报身份，请说出怀疑对象和依据。')[0].topics, ['suspicion', 'basis']);
});

test('历史实投按日次轮次核对，未知记录不借用最近一票', () => {
  const askVote = text => questions([cast(1, 1, 4), cast(2, 1, 5), cast(2, 2, null), say('3号，' + text)])[0];
  const q = askVote('你昨天复投为什么投我？');
  assert.deepEqual(q.topics, ['ballot', 'history', 'basis']);
  assert.equal(q.timeRef.day, 2);
  assert.equal(q.timeRef.round, 2);
  assert.equal(q.ballot.target, null);
  assert.equal(askVote('你第一天首投投了谁？').ballot.target, 4);
  assert.equal(askVote('你昨天首投投了谁？').ballot.target, 5);
  assert.equal(askVote('你今天首投投了谁？').ballot, undefined);
  assert.equal(askVote('你第1天复投投了谁？').ballot, undefined);
  assert.equal(askVote('你上轮弃票了吗？').timeRef.previous, true);
  assert.deepEqual(askVote('你已经决定投谁了吗？').topics, ['plan']);
  const both = askVote('昨天首投和复投各投谁？为什么换人？');
  assert.equal(both.timeRef.both, true);
  assert.equal(both.timeRef.changed, true);
  assert.equal(both.timeRef.round, null);
  assert.equal(both.ballot, undefined);
  assert.deepEqual(both.topics, ['ballot', 'history', 'basis']);
  assert.equal(askVote('昨天首投投谁？复投呢？').timeRef.both, true);
  const days = ask('3号，第一天首投投谁？第二天复投投谁？');
  assert.deepEqual(days.map(q => [q.timeRef.day, q.timeRef.round]), [[1, 1], [2, 2]]);
  assert.equal(questions([cast(1, 1, 4), say('3号，你上轮弃票了吗？')])[0].ballot, undefined);
});

test('识别仅读取核对后的可见事件，不生成可公开的指控或补充模型证据', () => {
  const view = { selfSeat: 3, day: 3, phase: 'day', round: 1,
    events: [say('3号，你怀疑谁？'), say('3号，请说说你对今天票向的打算。', 5)] };
  const table = readTable(view, () => []);
  const before = structuredClone(table);
  const requests = questionsFor(view, table.confirmed);
  assert.deepEqual(requests.map(r => r.kind), ['address', 'address']);
  assert.deepEqual(table, before);
});

test('只消费可见证据，保留原下标，撤回只影响发问者，竞争请求优先核对实投', () => {
  const hidden = { ...say('3号，你验了谁？'), private: true };
  const events = [hidden, say('3号你昨天投了谁？'), say('3号，请报身份。', 4), say('3号，你最疑谁？', 5)];
  const rows = questions(events);
  assert.deepEqual(rows.map(q => q.eventIndex), [1, 3, 2]);
  assert.equal(new Set(rows.map(q => q.id)).size, 3);
  assert.deepEqual(questions([...events, say('我撤回刚才的问题。')]).map(q => q.actor), [5, 4]);
  assert.deepEqual(questions([...events, say('我说完了。', 3)]), []);
  assert.deepEqual(questions(events, { day: 4 }), []);
  assert.deepEqual(questions(events, { round: 2 }), []);
});

test('按说话人和撤回对象关闭问题，不能用别人的撤回覆盖本席请求', () => {
  const toSelf = '3号你准备投谁？';
  for (const rest of [
    '4号你验了谁？刚才的问题收回。', '我撤回对4号的问题。', '我没有撤回这个问题。', '他撤回了这个问题。',
  ]) assert.deepEqual(ask(toSelf + rest).map(q => q.topics), [['plan']], rest);
  for (const rest of ['4号你验了谁？我撤回对3号的问题。', '我不问这个了。', '不用回复了。']) {
    assert.deepEqual(ask(toSelf + rest), [], rest);
  }
});
