import test from 'node:test';
import assert from 'node:assert/strict';
import { standardTwelve as counts, twelveSeats as seats } from '../core/board.mjs';
import { infer } from '../core/worlds.mjs';
import { readTable } from '../core/evidence.mjs';
import { verifyTwelve } from '../evaluation/twelve-worlds-probe.mjs';

const base = {
  counts, day: 3, round: 1, alive: seats, selfSeat: 12, role: 'VILLAGER', publicHunter: true,
  events: [], privateInfo: { checks: [], teammates: [] },
};
const reveal = (seat, role) => ({ type: 'reveal', seat, day: 1, role });
const death = (seat, day, cause = 'night') => ({ type: 'death', seat, day, cause });
const speech = (seat, text) => ({ type: 'speech', seat, day: 2, round: 1, text });
function run(input = {}, dayAction = true, weigh) {
  const view = { ...base, ...input };
  return infer(view, readTable(view), view.privateInfo.checks ?? [], dayAction, weigh);
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b);

test('十二人满场七种本席，组合数、阵营、神职与白狼王边际守恒', () => {
  const totals = { wolf: 4, king: 1, seer: 1, witch: 1, hunter: 1, guard: 1, villager: 4 };
  for (const [role, count] of Object.entries(counts)) {
    const { estimates, worlds, phaseConflict, inferenceMethod } = run({ role });
    assert.equal(inferenceMethod, 'twelve-factorized-v3');
    assert.equal(worlds, 3326400 * count / 12);
    assert.equal(phaseConflict, false);
    const own = role === 'WHITE_WOLF_KING' ? 'king' : role.toLowerCase();
    assert.equal(estimates[12].certain[own], true);
    for (const [key, n] of Object.entries(totals)) {
      close(seats.reduce((sum, s) => sum + estimates[s][key], 0), n);
      for (const s of seats.slice(0, 11)) close(estimates[s][key], (n - estimates[12][key]) / 11);
    }
    for (const row of Object.values(estimates)) {
      close(row.wolf + row.villager + row.guard + row.seer + row.witch + row.hunter, 1);
      assert.equal(row.certain.goodFinish, false);
      assert.equal(row.certain.wolfFinish, false);
    }
  }
});

test('十二人加权组合与独立逐席穷举核对六种存活名单的身份、终局与阶段冲突', () => {
  assert.equal(verifyTwelve().comparisons, 648);
});

test('狼队友只列席号时保留白狼王候选，有角色才锁身份，本席为王时同伴均为普狼', () => {
  const teammates = [1, 5, 11];
  const role = 'WOLF';
  const known = run({ role, privateInfo: { teammates } });
  assert.equal(known.worlds, 5040);
  for (const s of teammates) {
    assert.equal(known.estimates[s].certain.wolf, true);
    assert.equal(known.estimates[s].king, 1 / 3);
  }
  assert.equal(known.estimates[12].certain.king, false);
  assert.equal(known.estimates[10].certain.wolf, false);
  const teammateRoles = { 1: 'WOLF', 11: 'WHITE_WOLF_KING' };
  const exact = run({ role, privateInfo: { teammates, teammateRoles } });
  assert.equal(exact.worlds, 1680);
  assert.equal(exact.estimates[11].certain.king, true);
  assert.equal(exact.estimates[5].certain.king, false);
  const king = run({ role: 'WHITE_WOLF_KING', privateInfo: { teammates } });
  assert.equal(king.estimates[12].certain.wolf, true);
  assert.equal(king.estimates[11].certain.king, false);
  assert.throws(() => run({ role: 'WHITE_WOLF_KING', privateInfo: { teammates, teammateRoles } }), /冲突/);
  assert.throws(() => run({ role, privateInfo: { teammates, teammateRoles: { 11: 'GUARD' } } }), /冲突/);
});

test('查验分阵营，白狼王翻牌才确定王位，带走者与被刀者身份未知', () => {
  const checks = [{ day: 1, seat: 10, wolf: true }, { day: 2, seat: 11, wolf: false }];
  const view = { role: 'SEER', privateInfo: { checks } };
  const before = run(view);
  assert.equal(before.estimates[10].certain.wolf, true);
  assert.equal(before.estimates[10].king, 0.25);
  assert.equal(before.estimates[11].certain.wolf, false);
  assert.equal(before.estimates[11].certain.guard, null);
  const exploded = [reveal(10, 'WHITE_WOLF_KING'), death(10, 1, 'selfDestruct'), death(9, 1, 'explode')];
  const alive = seats.filter(s => ![9, 10].includes(s));
  const result = run({ ...view, alive, events: exploded });
  assert.equal(result.estimates[10].certain.king, true);
  assert.equal(result.estimates[9].certain.wolf, null);
  assert.throws(() => run({ ...view, events: [reveal(11, 'WHITE_WOLF_KING')] }), /冲突/);
  const witch = run({ role: 'WITCH', phase: 'night', options: [{ actionType: 'WITCH_POISON' }],
    privateInfo: { victim: 10, teammates: [2], checks } }, false);
  assert.equal(witch.estimates[10].certain.wolf, null);
  assert.equal(witch.estimates[10].poisonEffective, undefined);
});

test('守卫自称、报验和实投改变估计，不缩减支持组合或覆盖本席事实', () => {
  const events = [speech(10, '我是守卫。'), speech(8, '我是预言家。我验11号是狼人。'),
    { type: 'vote', day: 2, round: 1, seat: 4, target: 11 }];
  const plain = run();
  const result = run({ events });
  assert.equal(result.worlds, plain.worlds);
  assert.ok(result.estimates[10].guard > plain.estimates[10].guard);
  assert.ok(result.estimates[11].wolf > plain.estimates[11].wolf);
  for (const s of seats) assert.deepEqual(result.estimates[s].certain, plain.estimates[s].certain);
  assert.equal(run({ role: 'GUARD', events }).estimates[10].certain.guard, false);
  assert.deepEqual(run({ events: [...events, speech(12, '我投11号。'),
    { type: 'vote', day: 2, round: 1, seat: 12, target: 11 }] }), result);
  assert.deepEqual(run({ events: [...events, events[0], events[1]] }), result);
  assert.throws(() => run({}, true, () => 1), /逐组合权重/);
});

test('猎人结果与毒杀约束按公开窗口区分，王自爆不占用毒药', () => {
  const alive = seats.slice(5);
  const double = [death(1, 1), death(2, 2), death(3, 2)];
  assert.equal(run({ alive, events: double }).estimates[1].certain.witch, false);
  assert.throws(() => run({ alive, events: [...double, reveal(1, 'WITCH')] }), /冲突/);
  const shot = [death(1, 1), death(2, 2), death(3, 2, 'shot'),
    { type: 'hunterResult', day: 2, seat: 2, outcome: 'shot', target: 3 }];
  const result = run({ alive, events: shot });
  assert.equal(result.estimates[1].certain.witch, null);
  assert.equal(result.estimates[2].certain.hunter, true);
  assert.equal(result.estimates[3].certain.wolf, null);
  const combo = [...double, reveal(4, 'WHITE_WOLF_KING'), death(4, 1, 'selfDestruct'), death(5, 1, 'explode')];
  assert.equal(run({ alive, events: combo }).estimates[4].certain.king, true);
});

test('守卫夜间与白狼王技能使用当前名单，当前仍有对局时须有狼、民和神', () => {
  for (const [role, phase, actionType] of [['GUARD', 'night', 'GUARD_PASS'],
    ['WHITE_WOLF_KING', 'day', 'WOLF_KING_PASS']]) {
    const view = { role, phase, options: [{ actionType }], alive: [10, 11, 12] };
    const result = run(view, false);
    assert.ok(result.excludedByPhase > 0);
    assert.equal(result.phaseConflict, false);
    for (const s of view.alive) close(result.estimates[s].wolfFinish + result.estimates[s].goodFinish, 1);
    assert.equal(result.estimates[12].certain[role === 'GUARD' ? 'wolfFinish' : 'goodFinish'], true);
    assert.equal(run({ ...view, alive: [10, 12] }, false).phaseConflict, true);
  }
});

test('本席确认过的守救目标仍然夜死，可排除另一技能位在此前出局，不能推定具体持有人', () => {
  const events = [death(1, 1, 'exile'), death(2, 2)];
  const alive = seats.filter(s => ![1, 2].includes(s));
  const shell = { alive, events };
  const saved = { potions: [{ day: 2, kind: 'save', seat: 2 }] };
  const guarded = { guards: [{ day: 2, seat: 2 }] };
  for (const [role, privateInfo, skill] of [['GUARD', guarded, 'witch'], ['WITCH', saved, 'guard']]) {
    const { estimates } = run({ ...shell, role, privateInfo });
    assert.equal(estimates[1].certain[skill], false);
    assert.equal(estimates[2].certain[skill], null);
    assert.equal(estimates[3].certain[skill], null);
    const plain = run({ ...shell, role });
    assert.equal(plain.estimates[1].certain[skill], null);
    const other = run({ ...shell, role, privateInfo, events: [events[0], death(2, 2, 'exile')] });
    assert.equal(other.estimates[1].certain[skill], null);
    const hearsay = run({ ...shell, role: 'VILLAGER', privateInfo, events: [...events, speech(4, '昨晚我救了2号。')] });
    assert.equal(hearsay.estimates[1].certain[skill], null);
  }
});

test('公开询枪且毒药已耗尽时，非首夜被守仍死的独死者不可能是女巫', () => {
  const events = [death(1, 1), death(2, 1), death(3, 2)];
  const shell = { role: 'GUARD', alive: seats.slice(3), events, privateInfo: { guards: [{ day: 2, seat: 3 }] } };
  const result = run(shell, false);
  assert.equal(result.worlds, 201600);
  assert.equal(result.estimates[3].certain.witch, false);
  assert.equal(run({ ...shell, events: events.toReversed() }, false).estimates[3].certain.witch, false);
  // 可能私枪时首夜未必耗毒。毒药还在就要保留自毒，首夜还允许同守同救。
  assert.equal(run({ ...shell, publicHunter: false }, false).estimates[3].certain.witch, null);
  assert.equal(run({ ...shell, events: events.slice(1) }, false).estimates[3].certain.witch, null);
  assert.equal(run({ ...shell, events: [death(3, 1)], privateInfo: { guards: [{ day: 1, seat: 3 }] } },
    false).estimates[3].certain.witch, null);
});

test('名单确认的离场上界约束后续守救同死，不补死因，不倒推同夜或更早', () => {
  const exit = { type: 'rosterExit', day: 1, phase: 'day', seat: 4, beforeVote: true };
  const night = { ...exit, day: 2, phase: 'night' };
  const alive = seats.filter(s => ![4, 5].includes(s));
  const shell = { alive, role: 'GUARD', privateInfo: { guards: [{ day: 2, seat: 5 }] } };
  const result = (...prior) => run({ ...shell, events: [...prior, death(5, 2)] });
  const confirmed = result(death(4, 1, 'exile'));
  for (const seen of [exit, { ...night, beforeNight: true }]) {
    const snapshot = result(seen);
    assert.equal(snapshot.estimates[4].certain.witch, false);
    assert.equal(snapshot.worlds, confirmed.worlds);
    const proof = snapshot.constraints.find(c => c.source === 'nightDeaths');
    assert.deepEqual(proof.earlier, [4]);
    assert.deepEqual(proof.seats, [5]);
    assert.deepEqual(proof.eventIndices, [1, 0]);
    assert.deepEqual(result(seen, seen).estimates, confirmed.estimates);
    assert.deepEqual(result(seen, death(4, 1)).estimates, confirmed.estimates);
  }
  for (const later of [night, { ...exit, day: 2 }, { ...exit, day: 3 }, { ...exit, private: true }]) {
    assert.equal(result(later).estimates[4].certain.witch, null);
  }
  assert.equal(run({ ...shell, events: [exit, { ...night, seat: 5 }] }).constraints
    .some(c => c.source === 'nightDeaths'), false);
  assert.throws(() => result({ ...exit, seat: 3 }), /冲突/);
});

test('同夜未验、私有、未来与重复记录不越过时间边界，冲突和错配板型明确失败', () => {
  const view = { role: 'SEER', phase: 'night', options: [{ actionType: 'SEER_CHECK' }] };
  const hidden = [{ ...reveal(10, 'GUARD'), private: true }, { ...reveal(1, 'WITCH'), day: 4 },
    { ...reveal(3, 'WOLF'), day: 3 }];
  assert.deepEqual(run({ ...view, privateInfo: { checks: [{ day: 3, seat: 10, wolf: true }] }, events: hidden }, false),
    run(view, false));
  assert.throws(() => run({ events: [reveal(13, 'WOLF')] }), /座位/);
  assert.throws(() => run({ events: [reveal(1, 'GUARD'), reveal(2, 'GUARD')] }), /冲突/);
  assert.throws(() => run({ counts: { ...counts, WOLF: 4, WHITE_WOLF_KING: 0 } }), /配置/);
  assert.throws(() => run({ alive: [1, 1, 12] }), /座位/);
});
