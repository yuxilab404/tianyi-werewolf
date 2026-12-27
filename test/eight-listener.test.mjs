import { test } from 'node:test';
import assert from 'node:assert/strict';
import { play } from '../evaluation/referee.mjs';

function replay(seed, listener, form) {
  const game = play({ seed, listener, selfSeat: 1, role: 'VILLAGER' });
  let result = game.next();
  let inserted = false;
  while (!result.done) {
    const view = result.value;
    const { actionType, targets } = view.options[0];
    const actionData = targets.length ? { targetSeat: targets[0] } : {};
    const action = { actionType, actionData };
    for (const key of Object.keys(view.limits)) action[key] = '暂时不表态。';
    if (!inserted && actionType === 'DAY_SPEAK' && view.day === 1) {
      const target = view.alive.find(seat => seat !== view.selfSeat);
      action.speech = form(target);
      inserted = true;
    }
    result = game.next(action);
  }
  const { actions, events } = result.value;
  if (inserted) {
    const first = actions.find(a => a.seat === 1 && a.action.actionType === 'DAY_SPEAK');
    const spoken = events.find(e => e.seat === 1 && e.type === 'speech' && !e.lastWord);
    assert.equal(first.action.speech, spoken.text);
    first.action.speech = spoken.text = '本轮替换句。';
  }
  return result.value;
}

test('默认听众保持原桌对子串的行为，语义听众区分本人怀疑与传言、疑问', () => {
  const direct = n => '我更怀疑' + n + '号。';
  const reworded = n => '我比较怀疑' + n + '号。';
  const rumor = n => '有人说我更怀疑' + n + '号，我不同意。';
  const retracted = n => '我更怀疑' + n + '号。这个说法我撤回。';
  const question = n => '我更怀疑' + n + '号吗？';
  const pass = () => '我还没定票。';
  let changed = 0;
  for (let seed = 1; seed <= 32; seed++) {
    const legacy = replay(seed, undefined, direct);
    const neutral = replay(seed, 'literal', pass);
    assert.deepEqual(legacy, replay(seed, 'literal', rumor));
    assert.deepEqual(legacy, replay(seed, 'literal', question));
    assert.deepEqual(legacy, replay(seed, 'table', direct));
    assert.deepEqual(legacy, replay(seed, 'table', reworded));
    assert.deepEqual(neutral, replay(seed, 'literal', reworded));
    assert.deepEqual(neutral, replay(seed, 'table', rumor));
    assert.deepEqual(neutral, replay(seed, 'table', question));
    assert.deepEqual(neutral, replay(seed, 'table', retracted));
    if (JSON.stringify(legacy) !== JSON.stringify(neutral)) changed++;
  }
  assert(changed > 0);
  assert.throws(() => play({ listener: 'typo' }).next(), RangeError);
});
