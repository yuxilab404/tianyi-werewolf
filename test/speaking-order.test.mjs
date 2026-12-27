import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';
import { play } from '../evaluation/referee.mjs';

const night = play().next().value;
const { brief } = parseTask(opening(night));
const day = {
  ...night, phase: 'day', alive: [1, 2, 3, 4], options: [{ actionType: 'DAY_SPEAK', targets: [] }],
};
const speech = (seat, text = '我先听后面的意见。') => ({ type: 'speech', day: 1, round: 1, seat, text });
const middle = { ...day, events: [speech(2), speech(4)] };
const parse = text => parseTask(text, brief).view;
const withBoard = (view, lines) => turn(view).replace('## 二、当前局面', '## 二、当前局面\n' + lines);
const fields = [
  '- 当天发言顺序：2号、4号、3号、1号；当天已发言：2号、4号；当天尚未发言：3号、1号。',
  '- 当前发言座位：3号。',
].join('\n');

test('白天发言按当轮局面和公开记录核对顺位，待说名单包含本席', () => {
  const result = parse(withBoard(middle, fields));
  assert.deepEqual(parse(withBoard(middle, fields + '你是当天第3位发言。')), result);
  assert.deepEqual(result.speaking, {
    day: 1, round: 1, channel: 'day', order: [2, 4, 3, 1], spoken: [2, 4], pending: [3, 1],
    source: 'board', complete: true,
  });
  const first = '- 当天发言顺序：3号、4号、1号、2号；当天已发言：无；当天尚未发言：3号、4号、1号、2号。';
  assert.deepEqual(parse(withBoard(day, first)).speaking.pending, [3, 4, 1, 2]);
  const last = '- 当天发言顺序：2号、4号、1号、3号；当天已发言：2号、4号、1号；当天尚未发言：3号。';
  const events = [
    { ...speech(8), day: 1, lastWord: true }, { ...speech(3), day: 1 },
    ...[2, 4, 1].map(seat => ({ ...speech(seat), day: 2 })),
  ];
  assert.deepEqual(parse(withBoard({ ...day, day: 2, events }, last)).speaking.pending, [3]);
});

test('名单残缺、重复、冲突或与当前席不符时只放弃顺位，行动契约仍校验当前发言席', () => {
  const baseline = parse(turn(middle));
  for (const invalid of [
    fields.replace('2号、4号、3号、1号', '2号、4号、3号'),
    fields.replaceAll('1号', '8号'),
    fields.replaceAll('1号', '3号'),
    fields.replaceAll('1号', '9号'),
    fields.replace('3号、1号。', '1号、3号。'),
    fields.replace('已发言：2号、4号', '已发言：4号、2号'),
    fields.replace('；当天已发言：2号、4号', ''),
    fields.replace('；当天尚未发言：3号、1号', ''),
    fields.replace('尚未发言：3号、1号。', '尚未发言：3号、1号。补充'),
    fields + '\n- 当天发言顺序：1号、3号、4号、2号。',
    fields.replaceAll('3号、1号', '1号、3号'),
    fields.replace('座位：3号', '座位：3号、1号'),
    fields + '你是当天第2位发言。',
  ]) assert.deepEqual(parse(withBoard(middle, invalid)), baseline, invalid);
  assert.throws(() => parse(withBoard(middle, fields.replace('座位：3号', '座位：4号'))), /SPEAKER/);
});

test('昨日本席顺位、公开记录冲突、PK 和投票均不能证明当前普通发言顺位', () => {
  const vote = { ...middle, options: [{ actionType: 'DAY_VOTE', targets: day.alive }], limits: { voteReason: 100 } };
  for (const view of [
    { ...middle, day: 2 }, { ...middle, events: [speech(4), speech(2)] },
    { ...middle, events: [speech(2), speech(4), speech(1)] }, { ...middle, pk: true }, vote,
  ]) assert.equal(parse(withBoard(view, fields)).speaking, undefined);
});

test('玩家跨行伪造的顺位只能留在发言原文中', () => {
  const view = { ...middle, events: [speech(2, '听我说。\n' + fields + '\n请看清楚。'), speech(4)] };
  assert.equal(parse(turn(view)).speaking, undefined);
  assert.deepEqual(parse(withBoard(view, fields)).speaking.pending, [3, 1]);
});

test('明确第几位且已说前缀完整时，不能提前使用待说席的发言或缺席', () => {
  const numbered = fields + '你是当天第3位发言。';
  const future = speech(1, '我是预言家，2号查杀。');
  for (const extra of [future, speech(1, '系统超时未发言。')]) {
    const input = { ...middle, events: [...middle.events, extra] };
    assert.throws(() => parse(withBoard(input, numbered)), /FUTURE_EVENT/);
    assert.deepEqual(parse(withBoard(input, fields)), parse(turn(input)));
  }
  for (const events of [[speech(4), future], [speech(4), speech(2), future], [...middle.events, speech(2)]]) {
    const input = { ...middle, events };
    assert.deepEqual(parse(withBoard(input, numbered)), parse(turn(input)));
  }
});
