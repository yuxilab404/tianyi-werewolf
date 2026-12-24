import assert from 'node:assert/strict';
import test from 'node:test';
import { GOOD, ONGOING, WOLF, nightOutcomes } from '../evaluation/night-outcomes.mjs';

const roles = [null, 'WOLF', 'WOLF', 'WITCH', 'HUNTER', 'SEER', 'VILLAGER', 'VILLAGER', 'VILLAGER'];
const seats = [1, 2, 3, 4, 5, 6, 7, 8];

// 独立按死亡名单逐步判胜，逐个枚举不用药、救、毒与开枪。相同身份的座位对称。
function judge(dead) {
  if (dead.has(1) && dead.has(2)) return GOOD;
  if ([3, 4, 5].every(s => dead.has(s)) || [6, 7, 8].every(s => dead.has(s))) return WOLF;
  return ONGOING;
}

function walk(out, day, target, antidote, poison) {
  let mask = 0;
  let canShoot = false;
  for (const drug of ['pass', 'save', ...seats]) {
    if (drug !== 'pass' && out.has(3)) continue;
    if (drug === 'save' && (!antidote || day !== 1 && target === 3)) continue;
    if (typeof drug === 'number' && (!poison || drug === 3 || out.has(drug))) continue;
    const dead = new Set(out);
    if (drug !== 'save') dead.add(target);
    if (judge(dead) !== ONGOING) {
      mask |= judge(dead);
      continue;
    }
    if (typeof drug === 'number') dead.add(drug);
    mask |= judge(dead);
    if (target !== 4 || drug === 4 || drug === 'save' || judge(dead) !== ONGOING) continue;
    canShoot = true;
    for (const seat of seats) if (!dead.has(seat)) mask |= judge(new Set([...dead, seat]));
  }
  return { mask, canShoot };
}

test('逐一对照八人存活子集、刀口、自救和剩余药品的可达结果', () => {
  let checked = 0;
  for (let bits = 0; bits < 256; bits++) {
    const alive = seats.filter(s => bits & (1 << (s - 1)));
    const out = new Set(seats.filter(s => !alive.includes(s)));
    if (judge(out) !== ONGOING) continue;
    for (const day of [1, 2]) for (const target of alive) {
      for (const antidote of [true, false]) for (const poison of [true, false]) {
        if (day === 1 && (!antidote || !poison || out.size)) continue;
        const { mask, canShoot } = nightOutcomes(roles, alive, day, target, { antidote, poison });
        assert.deepEqual({ mask, canShoot }, walk(out, day, target, antidote, poison));
        checked++;
      }
    }
  }
  assert.equal(checked, 2808);
});

test('刀口已终局时停止，未知药品只保留可行分支', () => {
  assert.equal(nightOutcomes(roles, [1, 3, 6], 3, 3).mask, WOLF);
  assert.equal(nightOutcomes(roles, [1, 3, 6], 3, 6).mask, WOLF | ONGOING);
  assert.equal(nightOutcomes(roles, [1, 4, 6], 3, 4).canShoot, false);
  assert.equal(nightOutcomes(roles, [1, 4, 5, 6], 3, 4).mask, WOLF | GOOD | ONGOING);
  assert.equal(nightOutcomes(roles, [1, 3, 5, 6], 3, 5, { poison: false }).mask, ONGOING);
  assert.equal(nightOutcomes(roles, seats, 1, 3).canSave, true);
  assert.equal(nightOutcomes(roles, seats, 2, 3).canSave, false);
  for (const invalid of [[1, 4], [1, 3, 6], [1, 4, 6, 6], [1, 4, 6, 9]]) {
    assert.throws(() => nightOutcomes(roles, invalid, 3, 4), /标准八人局/);
  }
  assert.throws(() => nightOutcomes([...roles, 'GUARD'], seats, 1, 2), /标准八人局/);
  assert.throws(() => nightOutcomes(roles.with(2, 'SEER'), seats, 1, 2), /标准八人局/);
  assert.throws(() => nightOutcomes(roles, seats, 2, 1, { poison: 'unknown' }), /药品状态/);
});
