import assert from 'node:assert/strict';
import test from 'node:test';
import { createPairWeight, pairKeys, pairFeatures, pairMatrix } from '../core/pair-weight.mjs';
import { enumerateWorlds, infer } from '../core/worlds.mjs';

const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const none = () => [];
const model = () => ({
  version: 'pair-logit-v2', board: { players: 8, wolves: 2, villagers: 3 },
  semantic: true, ridge: 2, cv: { 2: 1.5 },
  coefficients: Object.fromEntries(pairFeatures.map(k => [k, 0])),
});
const today = () => ({ day: 2, alive: [1, 2, 3, 4], speeches: [{ seat: 2, text: '我投3号。' }] });

test('八人模型只给对数权重。零系数不偏好任何狼对，也不提前去掉非法组合', () => {
  const result = createPairWeight(model())(today(), none);
  assert.deepEqual(Object.keys(result), ['logits']);
  assert.equal(pairKeys.length, 28);
  assert.equal(pairFeatures.length, 215);
  assert.deepEqual(Object.keys(result.logits), pairKeys);
  assert.ok(Object.values(result.logits).every(v => v === 0));
});

test('训练中按存活平民计算的日间先验与仅施加人数和本席约束的核心枚举一致', () => {
  for (let n = 3; n <= 8; n++) {
    const alive = seats.slice(0, n);
    const view = {
      selfSeat: 1, role: 'VILLAGER', alive, privateInfo: {},
      counts: { WOLF: 2, VILLAGER: 3, SEER: 1, WITCH: 1, HUNTER: 1 },
    };
    const { worlds, phaseConflict } = enumerateWorlds(view, [], [], true);
    assert.ok(!phaseConflict);
    const totals = new Map();
    for (const w of worlds) {
      const key = seats.filter(s => w[s] === 'WOLF').join(',');
      totals.set(key, (totals.get(key) ?? 0) + 1);
    }
    for (const key of pairKeys) {
      const wolves = key.split(',').map(Number);
      const living = wolves.filter(s => alive.includes(s)).length;
      const good = n - living;
      const count = wolves.includes(1) || !living || good < 2 ? 0 : good === 2 ? 36 : good === 3 ? 54 : 60;
      assert.equal(totals.get(key) ?? 0, count);
    }
  }
});

test('只读取更早的实投，忽略未来记录，分类器只收到公开字段', () => {
  const data = model();
  data.coefficients['hist.votes.in'] = 1;
  const weight = createPairWeight(data);
  const past = { day: 1, alive: seats, speeches: [], actual: { '3': 1, '4': null } };
  const row = { ...today(), history: [past] };
  const original = weight(row, none);
  const changed = weight({
    ...row, group: 'demo', truth: { wolves: [1, 2] }, actual: { '4': 3 },
    history: [past, { day: 3 }, { day: 2, actual: { '2': 4 } }],
    speeches: [{ ...today().speeches[0], extra: 42 }, { seat: 1, text: '遗言', lastWord: true }],
  }, speech => {
    assert.deepEqual(speech, { seat: 2, text: '我投3号。', lastWord: false });
    return [];
  });
  assert.deepEqual(changed, original);
  assert.ok(original.logits['1,2'] > original.logits['2,3']);
  assert.notDeepEqual(weight(today(), none), original);
});

test('同日语义按方向去重，训练矩阵与推理权重同源', () => {
  const data = model();
  data.coefficients['sem.mark11.pair'] = -1.5;
  const event = { kind: 'vote', target: 3 };
  const weight = createPairWeight(data);
  data.coefficients['sem.mark11.pair'] = 20;
  const { logits } = weight(today(), () => [event, event]);
  assert.equal(logits['2,3'], -1.5);
  assert.equal(logits['1,3'], 0);
  const values = pairMatrix(today(), () => [event]);
  assert.equal(values[pairKeys.indexOf('2,3') * pairFeatures.length + pairFeatures.indexOf('sem.mark11.pair')], 1);
});

test('拒绝非标准板、未知字段、无效系数、重复历史、无效分类结果和席位复活', () => {
  const data = model();
  const coefficients = { ...data.coefficients };
  delete coefficients['state.two'];
  for (const patch of [
    { board: { ...data.board, players: '8' } }, { board: { ...data.board, wolves: 3 } },
    { coefficients }, { coefficients: { ...coefficients, unexpected: 0 } },
    { coefficients: { ...coefficients, 'state.two': Infinity } },
    { coefficients: { ...coefficients, 'state.two': 65 } }, { semantic: false }, { ridge: NaN },
    { semanticVersion: 'invalid' }, { cv: { 2: null } },
  ]) assert.throws(() => createPairWeight({ ...data, ...patch }), /INVALID_PAIR_MODEL/);
  const weight = createPairWeight(data);
  const past = { day: 1, alive: seats, speeches: [] };
  for (const patch of [
    { boardSize: 12 }, { alive: [1, 1] }, { history: [past, past] },
    { history: [{ ...past, alive: [1, 2, 3] }] }, { history: [{ ...past, actual: { '01': 2 } }] },
  ]) assert.throws(() => weight({ ...today(), ...patch }, none), /INVALID_PAIR_INPUT/);
  for (const hit of [{ kind: 'unknown', target: 1 }, { kind: 'wolf', target: 0 },
    { kind: 'vote', target: 3, withheld: 'quotation' }]) {
    assert.throws(() => weight(today(), () => [hit]), /INVALID_PAIR_INPUT/);
  }
});

test('只有合法双狼参与归一化，极高的非法分数不改变邻近合法组合的相对权重', () => {
  const data = model();
  data.coefficients['surface.missing'] = 64;
  data.coefficients['surface.short'] = 1;
  const speeches = seats.slice(1).map(seat => ({ seat, text: '甲'.repeat(seat === 2 ? 1 : 100) }));
  const { logits } = createPairWeight(data)({ day: 1, alive: seats, speeches }, none);
  assert.equal(logits['1,2'], 65);
  const view = { role: 'VILLAGER', selfSeat: 1, alive: seats, events: [], privateInfo: {},
    counts: { WOLF: 2, VILLAGER: 3, SEER: 1, WITCH: 1, HUNTER: 1 } };
  const run = f => infer(view, {}, [], true, f).estimates[2].wolf;
  const expected = 6 * Math.E / (6 * Math.E + 15);
  for (const offset of [-1000, 0, 1000]) {
    const result = run(w => ({ logWeight: offset + logits[seats.filter(s => w[s] === 'WOLF').join(',')] }));
    assert.ok(Math.abs(result - expected) < 1e-12);
  }
  assert.throws(() => run(w => w[2] === 'WOLF' ? { logWeight: 1 } : 1), /权重/);
  assert.throws(() => run(() => ({ logWeight: -Infinity })), /权重/);
});
