import assert from 'node:assert/strict';
import test from 'node:test';
import { readTable } from '../core/evidence.mjs';
import * as rules from '../core/worlds.mjs';

const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const counts = { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 };
const base = { counts, day: 3, round: 1, alive: seats, role: 'VILLAGER', selfSeat: 1, events: [],
  privateInfo: { checks: [], teammates: [] } };
const death = (seat, day, cause = 'night') => ({ type: 'death', seat, day, cause });
const reveal = (seat, role) => ({ type: 'reveal', seat, day: 1, role });
function run(view, dayAction = false, weigh) {
  return rules.infer(view, readTable(view), view.privateInfo.checks, dayAction, weigh);
}

// 独立对照。先取无序狼对，再给三种唯一神职选座，剩下全是民。
const all = [];
for (const a of seats) for (const b of seats) {
  if (a >= b) continue;
  const good = seats.filter(s => s !== a && s !== b);
  for (const x of good) for (const y of good) for (const z of good) {
    if (x === y || x === z || y === z) continue;
    const world = [null, ...seats.map(() => 'VILLAGER')];
    world[a] = world[b] = 'WOLF';
    world[x] = 'SEER';
    world[y] = 'WITCH';
    world[z] = 'HUNTER';
    all.push(world);
  }
}
function ended(world, alive) {
  const roles = alive.map(s => world[s]);
  if (!roles.includes('WOLF')) return 'GOOD';
  if (!roles.includes('VILLAGER') || roles.every(r => r === 'WOLF' || r === 'VILLAGER')) return 'WOLF';
  return null;
}

test('独立穷举全部 3360 个组合，逐一核对五种本席身份和查验、狼伴、翻牌', () => {
  assert.equal(all.length, 3360);
  for (const role of Object.keys(counts)) {
    const checks = role === 'SEER' ? [{ day: 1, seat: 3, wolf: false }, { day: 2, seat: 5, wolf: true }] : [];
    const teammates = role === 'WOLF' ? [7] : [];
    const events = [reveal(4, 'VILLAGER')];
    const view = { ...base, role, events, privateInfo: { checks, teammates } };
    const expected = all.filter(w => w[1] === role && w[4] === 'VILLAGER' &&
      (role !== 'WOLF' || w[7] === 'WOLF') && (role !== 'SEER' || w[3] !== 'WOLF' && w[5] === 'WOLF'));
    const actual = rules.enumerateWorlds(view, events, checks, false);
    assert.deepEqual(new Set(actual.worlds.map(w => w.join())), new Set(expected.map(w => w.join())));
    assert.equal(actual.worlds.length, expected.length);
    assert.equal(actual.constraints.find(c => c.source === 'reveal').eventIndex, 0);
  }
});

test('每种存活集合独立移除一席，核对日间剪枝和条件性终局', () => {
  const expected = all.filter(w => w[1] === 'VILLAGER' && w[2] === 'HUNTER');
  for (let mask = 1; mask < 256; mask += 2) {
    const alive = seats.filter(s => mask & (1 << (s - 1)));
    const legal = expected.filter(w => !ended(w, alive));
    const result = run({ ...base, alive, events: [reveal(2, 'HUNTER')] }, true);
    assert.equal(result.phaseConflict, !legal.length);
    assert.equal(result.worlds, legal.length || expected.length);
    assert.equal(result.excludedByPhase, expected.length - result.worlds);
    for (const s of seats) {
      const after = alive.filter(n => n !== s);
      const outcomes = legal.map(w => ended(w, after));
      for (const [side, key] of [['GOOD', 'goodFinish'], ['WOLF', 'wolfFinish']]) {
        const n = outcomes.filter(o => o === side).length;
        assert.equal(result.estimates[s][key], n / result.worlds);
        assert.equal(result.estimates[s].certain[key], n === 0 ? false : n === legal.length ? true : null);
      }
    }
  }
});

test('终局组合不能再把下一次单人出局当作制胜，未说明窗口时不剪枝', () => {
  const view = { ...base, alive: [1, 2], events: [reveal(2, 'WOLF')] };
  const result = run(view);
  assert.equal(result.phaseConflict, false);
  assert.equal(result.excludedByPhase, 0);
  assert.equal(result.estimates[2].goodFinish, 0);
  assert.equal(result.estimates[1].wolfFinish, 0);
});

test('屠边局在结算前的夜间、公开猎人和遗言窗口同样需要活狼、神、民', () => {
  for (const [phase, actionType, role, alive] of [
    ['night', 'SEER_CHECK', 'SEER', [1, 2, 3]],
    ['night', 'WITCH_POISON', 'WITCH', [1, 2, 3, 4]],
    ['night', 'WOLF_KILL', 'WOLF', [1, 2, 3, 4]],
    ['day', 'HUNTER_PASS', 'HUNTER', [2, 3, 4]],
    ['night', 'LAST_WORD', 'VILLAGER', [2, 3, 4, 5]],
    ['day', 'LAST_WORD', 'HUNTER', [2, 3, 4]],
  ]) {
    const privateInfo = { teammates: role === 'WOLF' ? [7] : [], checks: [] };
    const view = { ...base, alive, role, privateInfo, phase, options: [{ actionType }] };
    const worlds = all.filter(w => w[1] === role && (role !== 'WOLF' || w[7] === 'WOLF'));
    const active = worlds.filter(w => !ended(w, alive));
    const result = run(view);
    assert.equal(result.worlds, active.length, actionType);
    assert.equal(result.excludedByPhase, worlds.length - active.length);
    assert.deepEqual(result.constraints.at(-1), { source: 'skillWindow', applied: true });
    assert.equal(run({ ...view, alive: alive.slice(0, 2) }).phaseConflict, true);
  }
});

test('明示公开询问的局双死需要女巫当晚在场，不能借用私下开枪解释', () => {
  const view = { ...base, publicHunter: true, alive: [1, 5, 6, 7, 8] };
  const events = [death(2, 1), death(3, 2), death(4, 2)];
  assert.equal(run({ ...view, events }).estimates[2].certain.witch, false);
  assert.throws(() => run({ ...view, events: [death(2, 2), death(3, 2), death(4, 2)] }), /冲突/);
  const shot = [death(2, 1), death(3, 2), death(4, 2, 'shot'),
    { type: 'hunterResult', day: 2, seat: 3, outcome: 'shot', target: 4 }];
  assert.equal(run({ ...view, events: shot }).estimates[2].certain.witch, null);
});

test('已知刀口的女巫按先刀后毒逐世界判胜，叠刀和已结束分支不再记毒药收益', () => {
  const options = [{ actionType: 'WITCH_POISON', targets: [2, 3, 4] }];
  for (const alive of [[1, 2, 3], [1, 2, 3, 4], [1, 2, 3, 4, 5], seats]) {
    const active = all.filter(w => w[1] === 'WITCH' && !ended(w, alive));
    const privateInfo = { victim: 2, checks: [] };
    const result = run({ ...base, role: 'WITCH', phase: 'night', alive, privateInfo, options });
    const after = alive.filter(s => s !== 2);
    for (const target of alive.slice(1)) {
      const possible = active.filter(w => target !== 2 && !ended(w, after));
      const outcomes = possible.map(w => ended(w, after.filter(s => s !== target)));
      const estimate = result.estimates[target];
      assert.equal(estimate.poisonEffective, possible.length / active.length);
      assert.equal(estimate.poisonWolf, possible.filter(w => w[target] === 'WOLF').length / active.length);
      assert.equal(estimate.goodFinish, outcomes.filter(o => o === 'GOOD').length / active.length);
      assert.equal(estimate.wolfFinish, outcomes.filter(o => o === 'WOLF').length / active.length);
    }
  }
});

test('极端权重保留反例，硬确定性独立于浮点舍入和下溢', () => {
  const view = { ...base, alive: [1, 2, 3], events: [reveal(1, 'VILLAGER')] };
  const weighted = run(view, true, w => w[2] === 'WOLF' ? Number.MAX_VALUE : Number.MIN_VALUE);
  const flat = run(view, true);
  assert.equal(weighted.worlds, flat.worlds);
  for (const s of seats) assert.deepEqual(weighted.estimates[s].certain, flat.estimates[s].certain);
  for (const s of [2, 3]) for (const k of ['wolf', 'seer', 'witch', 'hunter', 'goodFinish', 'wolfFinish']) {
    assert.equal(weighted.estimates[s].certain[k], null);
    assert.ok(weighted.estimates[s][k] > 0 && weighted.estimates[s][k] < 1);
  }
  for (const value of [0, NaN, Infinity, -1]) assert.throws(() => run(base, false, () => value), /权重/);
});

test('刀口、单死、发言和不属于本席的查验不能锁定身份', () => {
  const view = { ...base, role: 'WITCH', alive: seats.slice(0, 7), privateInfo: {
    checks: [{ day: 2, seat: 8, wolf: true }], teammates: [3], victim: 8,
  }, events: [death(8, 1), { type: 'speech', seat: 3, day: 2, text: '我是猎人。' }] };
  const result = run(view);
  assert.equal(result.worlds, 420);
  assert.equal(result.estimates[8].certain.wolf, null);
  assert.equal(result.estimates[3].certain.hunter, null);
});

test('猎人结果证明发动者身份，晨枪不计为第二个夜死', () => {
  const alive = [1, 5, 6, 7, 8];
  for (const outcome of ['pass', 'timeout', 'error', 'circuit', 'shot']) {
    const target = outcome === 'shot' ? 4 : null;
    const events = [death(2, 1), reveal(2, 'WITCH'), death(3, 2),
      { type: 'hunterResult', seat: 3, day: 2, outcome, target }];
    if (target) events.push(death(4, 2, 'shot'));
    const result = run({ ...base, alive, events });
    assert.equal(result.estimates[3].certain.hunter, true);
    assert.equal(result.estimates[4].certain.wolf, null);
    assert.equal(result.constraints.find(c => c.source === 'hunterResult').eventIndex, 3);
  }
});

test('两名夜死必须有额外死因，不能从不完整的时间线直接断定用了毒', () => {
  const alive = [1, 5, 6, 7, 8];
  const events = [death(2, 1), death(3, 2), death(4, 2)];
  const ambiguous = run({ ...base, alive, events });
  assert.equal(ambiguous.estimates[2].certain.witch, null);
  const known = run({ ...base, alive, events: [...events, reveal(6, 'HUNTER')] });
  assert.equal(known.estimates[2].certain.witch, false);
  assert.throws(() => run({ ...base, alive, events: [...events, reveal(2, 'WITCH'), reveal(6, 'HUNTER')] }), /冲突/);
});

test('未来查验、翻牌和后续轮次不进入当前推理，冲突与无效座位明确失败', () => {
  const view = { ...base, role: 'SEER' };
  const future = { ...view, privateInfo: { checks: [{ day: 4, seat: 2, wolf: true }] },
    events: [{ ...reveal(4, 'WITCH'), day: 4 }, { ...reveal(2, 'WOLF'), day: 3, round: 2 }] };
  assert.deepEqual(run(future), run(view));
  assert.throws(() => run({ ...view, events: [reveal(1, 'WOLF')] }), /冲突/);
  assert.throws(() => run({ ...view, events: [death(8, 1)] }), /冲突/);
  assert.throws(() => run({ ...view, alive: [1, 2, 2, 3] }), /座位/);
  assert.throws(() => run({ ...view, events: [reveal(9, 'WOLF')] }), /座位/);
  assert.throws(() => run({ ...view, counts: { ...counts, WOLF: 3, VILLAGER: 2 } }), /配置/);
});

test('同夜查验在技能窗口仍未知，去重后仍能追溯到原始翻牌', () => {
  const speech = { type: 'speech', seat: 6, day: 2, text: '自己想一想。' };
  const view = { ...base, role: 'SEER', events: [speech, speech, reveal(3, 'VILLAGER')],
    privateInfo: { checks: [{ day: 3, seat: 2, wolf: true }] } };
  const before = run({ ...view, options: [{ actionType: 'SEER_CHECK', targets: [2] }] });
  assert.equal(before.estimates[2].certain.wolf, null);
  assert.equal(before.constraints.find(c => c.source === 'reveal').eventIndex, 2);
  assert.equal(run(view, true).estimates[2].certain.wolf, true);
});

test('猎人结果和出局冲突时拒绝推断，重复记录不多算夜死', () => {
  const view = { ...base, alive: [1, 5, 6, 7, 8] };
  const shot = { type: 'hunterResult', seat: 2, day: 1, outcome: 'shot', target: 3 };
  for (const event of [death(3, 1), death(4, 1, 'shot'), death(3, 2, 'shot')]) {
    assert.throws(() => run({ ...view, events: [shot, event] }), /冲突/);
  }
  assert.throws(() => run({ ...view, events: [{ ...shot, outcome: 'pass' }] }), /无效/);
  const events = [death(2, 1), death(3, 2)];
  assert.deepEqual(run({ ...view, events: [...events, death(3, 2)] }), run({ ...view, events }));
});

test('两次双死或一次三死都需要猎人和一瓶毒，单独列出的枪杀不能重复使用', () => {
  const view = { ...base, alive: [1, 6, 7, 8] };
  for (const events of [[death(2, 1), death(3, 1), death(4, 2), death(5, 2)],
    [death(2, 1), death(3, 2), death(4, 2), death(5, 2)]]) {
    const result = run({ ...view, events });
    assert.equal(result.estimates[7].certain.hunter, false);
    const pass = { type: 'hunterResult', day: 2, seat: 4, outcome: 'pass', target: null };
    assert.throws(() => run({ ...view, events: [...events, pass] }), /冲突/);
  }
});

test('可替换权重的边际与直接求和一致，角色总量和每席概率守恒', () => {
  const weigh = world => (world[4] === 'WITCH' ? 3 : 1) * (world[8] === 'WOLF' ? 8 : 1);
  const { estimates } = run(base, false, weigh);
  const expected = all.filter(w => w[1] === 'VILLAGER');
  const total = expected.reduce((n, w) => n + weigh(w), 0);
  for (const [role, count] of Object.entries(counts)) {
    const key = role.toLowerCase();
    for (const s of seats) {
      const mass = expected.filter(w => w[s] === role).reduce((n, w) => n + weigh(w), 0);
      assert.ok(Math.abs(estimates[s][key] - mass / total) < 1e-12);
    }
    assert.ok(Math.abs(seats.reduce((sum, s) => sum + estimates[s][key], 0) - count) < 1e-12);
  }
  for (const s of seats) {
    const sum = Object.keys(counts).reduce((n, role) => n + estimates[s][role.toLowerCase()], 0);
    assert.ok(Math.abs(sum - 1) < 1e-12);
  }
});

test('言票不一留作复核线索，单独改变承诺不增加狼组合权重', () => {
  const world = { 1: 'VILLAGER', 2: 'WOLF', 3: 'SEER', 4: 'WITCH', 5: 'HUNTER',
    6: 'WOLF', 7: 'VILLAGER', 8: 'VILLAGER' };
  const evidence = promised => ({ claims: {}, signals: [],
    ballots: [{ actor: 2, target: 3, promised }] });
  const before = rules.weight(world, evidence(3), 1);
  assert.equal(rules.weight(world, evidence(4), 1), before);
  assert.equal(rules.weight(world, evidence(null), 1), before);
  const table = readTable({ ...base, events: [
    { type: 'speech', seat: 2, day: 1, round: 1, text: '我投4号。' },
    { type: 'vote', seat: 2, day: 1, round: 1, target: 3 },
  ] });
  assert.equal(table.ballots[0].promised, 4);
  assert.equal(table.ballots[0].target, 3);
});
