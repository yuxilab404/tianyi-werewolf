import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight as counts, eightSeats as alive } from '../core/board.mjs';
import { claimLikelihood } from '../core/claim-likelihood.mjs';
import { decide } from '../core/engine.mjs';

const say = (seat, text) => ({ type: 'speech', seat, day: 1, round: 1, text });
const speak = (...events) => decide({
  selfSeat: 8, role: 'VILLAGER', counts, alive, day: 1, phase: 'day', round: 1,
  privateInfo: { checks: [] }, events,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 200 },
});

test('平民听到自称狼人后仍能发言，保留原声明且不据此认定身份', () => {
  const { action, audit } = speak(say(3, '我是狼人。'));
  assert.equal(action.actionType, 'DAY_SPEAK');
  assert.ok(action.speech.length > 0);
  assert.equal(audit.evidence.claims[3], 'WOLF');
  assert.equal(audit.claimEvidence.find(x => x.seat === 3).claimed, 'WOLF');
  assert.equal(audit.roleCertainty[3].wolf, null);
  assert.deepEqual(audit.wolfProbabilities, speak(say(3, '先听一圈。')).audit.wolfProbabilities);
});

test('域外声明不冲掉其他席的认民证据，改口后使用最新有效声明', () => {
  const unknown = say(3, '我是狼人。');
  const villager = say(2, '我是平民。');
  const seer = say(3, '我是预言家。');
  const mixed = speak(unknown, villager).audit;
  assert.deepEqual(mixed.wolfProbabilities, speak(villager).audit.wolfProbabilities);
  assert.ok(mixed.wolfProbabilities[2] < mixed.wolfProbabilities[4]);
  assert.deepEqual(speak(unknown, villager, seer).audit.wolfProbabilities, speak(villager, seer).audit.wolfProbabilities);
});

test('域外声明沿用同一放逐状态的未报似然，已建模的守卫声明仍按原表计分', () => {
  const score = (claimed, exiled) => claimLikelihood([{ seat: 3, claimed, exiled }]);
  for (const exiled of [false, true]) {
    const baseline = score('none', exiled);
    const unknown = score('OTHER', exiled);
    const guard = score('GUARD', exiled);
    for (const role of Object.keys(counts)) {
      const world = { 3: role };
      assert.equal(unknown(world), baseline(world));
      assert.ok(Number.isFinite(guard(world)));
      assert.notEqual(guard(world), baseline(world));
    }
  }
});
