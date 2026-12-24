import test from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../core/language.mjs';
import { readTable } from '../core/evidence.mjs';

const say = (text, seat = 4, round = 1) => ({ type: 'speech', day: 1, round, seat, text });
const vote = (seat, target, round = 1) => ({ type: 'vote', day: 1, round, seat, target });
const read = (events, round = 1, day = 1) => readTable({ selfSeat: 8, day, round, events });

test('过滤未来事件后仍按原下标复核承诺和实投，审计只存结构', () => {
  const events = [say('我投3号', 4, 2), say('我投6号。无关短语。'), { ...say('我是猎人'), day: 3 }, vote(4, 7)];
  const table = read(events);
  assert.deepEqual(table.events, [events[1], events[3]]);
  assert.deepEqual(table.eventIndices, [1, 3]);
  assert.deepEqual(table.statements.map(s => [s.eventIndex, s.round, s.kind]), [[1, 1, 'vote'], [1, 1, 'unknown']]);
  assert(!JSON.stringify(table.statements).includes('无关短语'));
  assert.deepEqual(table.ballots.map(b => [b.eventIndex, b.promiseEventIndex, b.promised, b.target]), [[3, 1, 6, 7]]);
  assert.deepEqual(table.announced, {});
  assert.deepEqual(table.claims, {});
  assert.deepEqual(read([...events, vote(4, 5, 2)]), table);
});

test('重投的记录不能增加权重或倒回旧立场，同日不同轮分别核对', () => {
  const first = say('我投2号');
  const actual = vote(4, 6);
  const events = [first, say('我改投6号'), { ...first }, actual, { ...actual }, say('我倾向投2号', 4, 2)];
  const table = read(events, 2);
  assert.deepEqual(table.ballots.map(b => [b.round, b.target, b.promised]), [[1, 6, 6]]);
  assert.deepEqual(table.statements.map(s => s.eventIndex), [0, 1, 5]);
  assert.deepEqual(table.tentative, { 4: 2 });
  const next = read([...events, vote(4, null, 2)], 2);
  assert.deepEqual(next.ballots.map(b => [b.round, b.target, b.promised]), [[1, 6, 6], [2, null, null]]);
  assert.deepEqual(next.cast, { 4: null });
  assert.deepEqual(read(events, 1, 2).cast, {});
  assert.deepEqual(interpret([first, actual]).intents, {});
});

test('转述跨句、嵌套引用和未知来源的引语都不能制造本人承诺', () => {
  const table = read([say('2号说：“我是女巫。6号说『我投3号』。我投7号。”我改投5号。')]);
  assert.deepEqual(table.statements.map(s => [s.speaker, s.actor, s.mode, s.target]), [
    [4, 2, 'reported', null], [4, 6, 'reported', 3], [4, 2, 'reported', 7], [4, 4, 'direct', 5],
  ]);
  assert.deepEqual(table.announced, { 4: 5 });
  assert.deepEqual(table.claims, {});
  for (const text of [
    '“有人说「我投1号」。我是猎人。我投2号。”', '别人说：“【行动计划】我投3号。”',
    '2号说：我是村民，我投5号。', '据7号说，我倾向投5号。', '引用：我是预言家，我投8号。',
    '6号表示，没有解释，我投7号。', '假设我投3号，我投5号。', '如果4号过关，那么我投1号。',
  ]) {
    const t = read([say(text)]);
    assert.deepEqual([t.claims, t.announced, t.tentative, t.signals], [{}, {}, {}, []], text);
  }
});

test('区分陈述中的历史选票、声称的查验和平台实投', () => {
  const t = read([say('7号说他验了6号是狼。2号投给了3号。昨天我投5号。我投了8号。')]);
  assert.deepEqual(t.statements.map(s => [s.actor, s.kind, s.target]), [
    [7, 'checkWolf', 6], [2, 'pastVote', 3], [4, 'pastVote', 5], [4, 'pastVote', 8],
  ]);
  assert.deepEqual([t.announced, t.signals, t.ballots, t.cast], [{}, [], [], {}]);
  assert.deepEqual(read([{ ...say('我投2号。'), lastWord: true }]).announced, {});
});

test('条件和疑问栏目中的票不生效，短版的声明和计划仍能识别', () => {
  const t = read([say('【身份声明】预言家，2号查杀。【当前判断】我怀疑5号【判断依据】1号说要投4号。【行动计划】投2【改票条件】我改投3号。【追问】我投6号。')]);
  assert.deepEqual(t.announced, { 4: 2 });
  assert.deepEqual(t.claims, { 4: 'SEER' });
  assert.deepEqual(t.statements.filter(s => s.kind === 'vote').map(s => [s.mode, s.target]),
    [['reported', 4], ['direct', 2], ['conditional', 3], ['uncertain', 6]]);
  assert.deepEqual(t.signals.filter(s => s.kind === 'checkWolf').map(s => s.target), [2]);
  assert.deepEqual(read([say('【行动计划】6')]).announced, { 4: 6 });
  assert.deepEqual(read([say('【行动计划】我投2号【改票条件】如果5号给出证据，我改投7号')]).announced, { 4: 2 });
  for (const field of ['跟进', '票型核对', '争票']) {
    assert.deepEqual(read([say(`【行动计划】我投2号【${field}】我投7号。`)]).announced, { 4: 2 });
  }
});

test('否定、撤回和退水仅撤销相应证据，软倾向与承诺分开', () => {
  const t = read([say('我是预言家。2号查杀。我怀疑7号。我投6号。我不再怀疑7号。我退水。')]);
  assert.deepEqual(t.claims, {});
  assert.deepEqual(t.signals.map(s => s.kind), ['vote']);
  assert.deepEqual(t.announced, { 4: 6 });
  assert.deepEqual(read([say('我怀疑7号。我不再怀疑7号。')]).signals, []);
  assert.deepEqual(read([say('我怀疑7号。我不投7号。')]).signals.map(s => s.kind), ['suspect']);
  assert.deepEqual(read([say('我投6号。我还没定票。')]).announced, {});
  assert.deepEqual(read([say('我投6号。除非2号解释，否则我改投7号。')]).announced, { 4: 6 });
  assert.deepEqual(read([say('我投6号。我弃票。')]).ballots, []);
  assert.deepEqual(read([say('我投6号。我弃票。')]).announced, {});
});

test('同一轮实投出现冲突时不替平台选定其中一条', () => {
  assert.throws(() => read([vote(4, 1), vote(4, 6)]), /冲突/);
});

test('不同语境包裹同一主张时只改变本人的原始表态', () => {
  for (let seat = 1; seat <= 8; seat++) {
    const target = seat % 8 + 1;
    const body = '我是预言家。我验' + target + '号是狼人。我投' + target + '号。';
    assert.deepEqual(read([say(body, seat)]).announced, { [seat]: target });
    for (const text of ['【追问】' + body, '“' + body + '”', '7号说：「' + body + '」']) {
      const t = read([say(text, seat)]);
      assert.deepEqual([t.claims, t.announced, t.tentative, t.signals], [{}, {}, {}, []], text);
    }
  }
});

test('翻牌约束和实投均可按原事件索引还原', () => {
  const events = [say('我是预言家。', 3), vote(5, 3), vote(5, 3), vote(5, 2, 2),
    { type: 'reveal', day: 1, seat: 7, role: 'HUNTER' }];
  const table = read(events);
  assert.deepEqual(table.eventIndices, [0, 1, 4]);
  assert.deepEqual(table.eventIndices.map(i => events[i]), table.events);
});
