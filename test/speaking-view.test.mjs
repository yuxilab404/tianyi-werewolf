import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight as counts, eightSeats as alive } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { planSpeech } from '../core/plans.mjs';

const speaking = {
  day: 1, round: 1, channel: 'day', source: 'board', complete: true,
  order: [...alive], spoken: [1], pending: alive.slice(1),
};
const events = [{ type: 'speech', day: 1, round: 1, seat: 1, text: '我还在听。' }];
const base = {
  day: 1, phase: 'day', round: 1, selfSeat: 2, role: 'VILLAGER', counts, alive, events,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 }, privateInfo: { checks: [] },
};

function received(input) {
  let seen;
  const run = createDecider({ ...versions, plan(view, ...args) {
    seen = view.speaking;
    return planSpeech(view, ...args);
  } });
  const { audit } = run(input);
  const reference = decide(base).audit;
  for (const key of ['alternatives', 'selected', 'wolfProbabilities', 'evidence', 'votePredictions']) {
    assert.deepEqual(audit[key], reference[key]);
  }
  return seen;
}

test('决策只接收已核实的顺位白名单，缺字段的旧视图仍可用', () => {
  assert.equal(received(base), undefined);
  assert.deepEqual(received({ ...base, speaking: { ...speaking, unknown: '额外字段' } }), speaking);
  for (const override of [{ day: 2 }, { round: 2 }, { source: 'player' }, { channel: 'pack' },
    { complete: false }, { spoken: [], pending: alive }]) {
    assert.equal(received({ ...base, speaking: { ...speaking, ...override } }), undefined);
  }
});

test('补入隐藏发言不能证明已发言名单完整', () => {
  const hidden = { ...events[0], seat: 3, private: true };
  const wrong = { ...speaking, order: [1, 3, 2, ...alive.slice(3)], spoken: [1, 3], pending: [2, ...alive.slice(3)] };
  assert.equal(received({ ...base, events: [...events, hidden], speaking: wrong }), undefined);
  assert.deepEqual(received({ ...base, events: [...events, hidden], speaking }), speaking);
});
