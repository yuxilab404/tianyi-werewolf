import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight } from '../core/board.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { createDecider, decide, twelveVersions } from '../core/engine.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { rankWolfMajority } from '../evaluation/wolf-majority.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const compare = createDecider({ ...twelveVersions, strategyVersion: 'offline-majority-v1', rank: rankWolfMajority });
const history = [
  '### 公开事件时间线',
  '- 第1天警长竞选报名：上警1号', '- 第1天警长竞选结果：1号当选警长',
  '- 第1天3号公开身份为猎人', '- 第4天全员弃票，无人出局',
  '### 公开死亡与放逐时间线',
  '- 第1天公布死亡：3号', '- 3号猎人选择不开枪', '- 第1天投票放逐：4号',
  '- 第2天公布死亡：5号', '- 第2天投票放逐：7号', '- 第3天公布死亡：8号',
  '- 第3天投票放逐：10号', '- 第4天公布死亡：11号', '- 第5天公布死亡：12号',
].join('\n');
const alive = [1, 2, 6, 9];
const dead = [3, 4, 5, 7, 8, 10, 11, 12];

function view(selfSeat) {
  const person = { selfSeat, role: 'WOLF', teammates: [1, 2, 4, 7].filter(s => s !== selfSeat) };
  const actions = { DAY_VOTE: alive, DAY_VOTE_ABSTAIN: [] };
  return parseTask(turn(person, '第5天白天投票', actions, { history, dead }), parseTask(opening(person)).brief).view;
}

const ballot = (play, input) => play(input).action.actionData.targetSeat;

test('只余一神一民，狼警长和同伴独立决策时按同一规则投票，覆盖全部好人投法', () => {
  const votes = play => [1, 2].map(s => ballot(play, view(s)));
  const { counts } = view(1);
  const settle = ([a, b], x, y) => resolveBallot({ alive, targets: alive, sheriffSeat: 1,
    counts, ballots: { 1: a, 2: b, 6: x, 9: y } });
  const before = votes(decide);
  assert.deepEqual(before, [6, 9]);
  assert.equal(settle(before, 2, 2).exile, 2);
  const after = votes(compare);
  assert.deepEqual(after, [6, 6]);
  const choices = [...alive, null];
  for (const x of choices) for (const y of choices) assert.equal(settle(after, x, y).exile, 6);
  // 只有一席改动时，队友恰好投另一人就会倒退。不能据此更换单席默认策略。
  assert.equal(settle([9, before[1]], 2, 2).exile, 9);
  assert.equal(settle([9, after[1]], 2, 2).exile, 2);
});

test('无严格多数、身份信息不齐、PK、非共同目标和发言均沿用原排序', () => {
  const source = { ...view(2), events: [] };
  const vote = targets => [{ actionType: 'DAY_VOTE', targets }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }];
  for (const change of [
    { sheriffSeat: null }, { sheriffSeat: 6 },
    { role: 'VILLAGER', privateInfo: { checks: [], teammates: [] } },
    { counts: standardEight, sheriffSeat: null, alive: [1, 2, 6, 8], options: vote([1, 2, 6, 8]),
      privateInfo: { checks: [], teammates: [1] } },
    { pk: true, round: 2, pkSeats: [6, 9], options: vote([6, 9]) },
    { options: vote([1, 2, 9]) },
    { privateInfo: { ...source.privateInfo, teammates: [1, 4] } },
    { options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 120 } },
  ]) {
    const input = { ...source, ...change };
    assert.deepEqual(compare(input).audit.selected, decide(input).audit.selected);
  }
});

test('两人均必然屠边时，按同一规则选择合法目标，不按声称的身份或票意猜队友是否配合', () => {
  for (const seat of [1, 2]) {
    const v = view(seat);
    v.events.push({ type: 'speech', seat: 9, day: 5, round: 1, text: '我是预言家。' });
    v.options[0].targets.reverse();
    const result = compare(v);
    assert.equal(result.action.actionData.targetSeat, 6);
    assert.equal(result.audit.roleCertainty[6].wolfFinish, true);
    assert.equal(result.audit.roleCertainty[9].wolfFinish, true);
  }
});
