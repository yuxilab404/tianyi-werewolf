import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask } from '../adapters/dsh/task.mjs';
import { decide } from '../core/engine.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const before = '- 第1天投票放逐：12号';
const sameNight = '- 第2天公布死亡：12号';

for (const [role, record, spoken] of [
  ['SEER', '查验12号为狼人', '我第2晚验12号是狼'],
  ['GUARD', '你守护了12号', '第2晚我守护了12号'],
  ['WITCH', '你使用解药救了12号', '第2晚我用解药救了12号'],
  ['WITCH', '你使用毒药毒了12号', '第2晚我用毒药毒了12号'],
]) {
  const person = { selfSeat: 11, role };
  const { brief } = parseTask(opening(person));
  const hidden = `- 你此前的记录：第2夜${record}。`;
  const earlier = () => parseTask(turn(person, '第2天白天发言', { DAY_SPEAK: [] }, {
    hidden, dead: [12],
  }), brief).view;
  const words = (previous, death, excerpt = '') => parseTask(turn(person, '第2天白天出局遗言',
    { LAST_WORD: [] }, {
      hidden: excerpt, dead: [11, 12], board: '- 当前发表遗言：11号。',
      history: ['### 公开死亡与放逐时间线', death, '- 第2天投票放逐：11号'].join('\n'),
    }), brief, previous).view;

  test(`第 1 天放逐 12 号，遗言不能沿用“第 2 夜${record}”`, () => {
    const previous = earlier();
    assert.throws(() => words(previous, before, hidden), /DEATH_CONFLICT/);
    assert.throws(() => words(previous, before), /DEATH_CONFLICT/);
  });

  test(`12 号同夜死亡或仅列为已出局，遗言保留“第 2 夜${record}”`, () => {
    const previous = earlier();
    for (const death of [sameNight, '']) {
      const view = words(previous, death);
      assert.deepEqual(view.privateInfo, words(previous, death, hidden).privateInfo);
      assert.ok(decide(view).action.speech.includes(spoken));
    }
  });
}

test('隔轮补报查验时，仅用明确标记区分同夜行动前已离场与结算后离场', () => {
  const person = { selfSeat: 11, role: 'SEER' };
  const { brief } = parseTask(opening(person));
  const night = parseTask(turn(person, '第2夜预言家行动', { SEER_CHECK: [1] }, { dead: [12] }), brief).view;
  const gap = parseTask(turn(person, '第2天白天发言', { DAY_SPEAK: [] }, { dead: [12] }), brief, night).view;
  const vote = () => parseTask(turn(person, '第2天白天投票', { DAY_VOTE: [1] }, {
    dead: [12], hidden: '- 你此前的记录：第2夜查验12号为好人。',
  }), brief, gap).view;
  const exit = gap.events.find(e => e.type === 'rosterExit' && e.seat === 12);
  assert.equal(exit.phase, 'night');
  assert.equal(exit.beforeNight, true);
  assert.throws(vote, /DEATH_CONFLICT/);
  delete exit.beforeNight;
  assert.deepEqual(vote().privateInfo.checks, [{ day: 2, seat: 12, wolf: false }]);
});
