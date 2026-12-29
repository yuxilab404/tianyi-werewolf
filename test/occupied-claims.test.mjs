import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve as counts, twelveSeats as seats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { occupiedByOthers } from '../core/twelve-likelihood.mjs';
import { ballotReason } from '../core/ballot-reasons.mjs';

const say = (seat, text, day = 1) => ({ type: 'speech', seat, text, day, round: 1 });
const reveal = (seat, role) => ({ type: 'reveal', day: 1, seat, role });
const input = (events, fields = {}) => ({
  counts, day: 2, phase: 'day', round: 1, selfSeat: 12, alive: seats, role: 'GUARD', events,
  publicHunter: true, privateInfo: { checks: [], teammates: [] }, sheriffSeat: null,
  options: [{ actionType: 'DAY_VOTE', targets: [3, 4] }], ...fields,
});
const audit = (...args) => decide(input(...args)).audit;
const row = (result, seat = 3) => result.claimEvidence.find(c => c.seat === seat);

test('占位按各职开局配额与不同的已确认持有人计算，不从存活人数或声明数反推', () => {
  const allocation = { ...counts, GUARD: 2, VILLAGER: 3 };
  const check = (...constraints) => occupiedByOthers(allocation, constraints, { seat: 3, claimed: 'GUARD' });
  const first = { source: 'self', seat: 12, role: 'GUARD' };
  assert.equal(check(first, reveal(12, 'GUARD'), reveal(3, 'GUARD'), { seat: 4, wolf: false }), false);
  assert.equal(check(first, reveal(4, 'WITCH')), false);
  assert.equal(check(first, reveal(4, 'GUARD')), true);
  // 只测通用配额判断。未经接入的整板仍拒绝。
  assert.throws(() => audit([], { counts: allocation }), /配置|板型/);
});

test('真守卫听见冒认时保留原话，不能因此把守护改给对方', () => {
  const table = seats.filter(s => s !== 3).map(s => say(s, '先听一圈。'));
  const run = text => decide(input([...table, say(3, text)], {
    phase: 'night', options: [{ actionType: 'GUARD_ACT', targets: seats }, { actionType: 'GUARD_PASS', targets: [] }],
  }));
  const plain = run('先听一圈。');
  const fake = run('我是守卫。');
  assert.notEqual(plain.action.actionData.targetSeat, 3);
  assert.deepEqual(fake.action, plain.action);
  assert.deepEqual(fake.audit.alternatives, plain.audit.alternatives);
  assert.deepEqual(row(fake.audit), { seat: 3, claimed: 'GUARD', exiled: false, scoredAs: 'none' });
  assert.equal(fake.audit.evidence.claims[3], 'GUARD');
  assert.equal(fake.audit.roleCertainty[3].guard, false);
  assert.equal(fake.audit.roleCertainty[3].wolf, null);
});

test('本席各神职、多人冒认、重复声明与撤回都不改变硬约束', () => {
  for (const [role, name] of Object.entries({ GUARD: '守卫', SEER: '预言家', WITCH: '女巫', HUNTER: '猎人' })) {
    const claim = '我是' + name + '。';
    const plain = audit([say(3, '过。'), say(4, '过。')], { role });
    const other = audit([say(3, claim), say(4, claim), say(3, claim, 2)], { role });
    for (const seat of [3, 4]) assert.equal(row(other, seat).scoredAs, 'none');
    for (const key of ['worlds', 'constraints', 'roleCertainty', 'wolfProbabilities']) {
      assert.deepEqual(other[key], plain[key]);
    }
    const cancel = audit([say(3, claim), say(3, '我撤回身份声明。', 2)], { role });
    assert.deepEqual(row(cancel), { seat: 3, claimed: 'none', exiled: false });
    const change = audit([say(3, claim), say(3, '我是平民。', 2)], { role });
    assert.deepEqual(row(change), { seat: 3, claimed: 'VILLAGER', exiled: false });
  }
});

test('公开对跳、已确认本人、无角色的查验及隐蔽或未来翻牌不能占用其他席神职', () => {
  const rival = say(3, '我是守卫。');
  const role = 'VILLAGER';
  const both = audit([rival, say(4, '我是守卫。')], { role });
  for (const s of [3, 4]) {
    assert.equal(row(both, s).scoredAs, undefined);
    assert.equal(both.roleCertainty[s].guard, null);
  }
  const own = audit([rival, reveal(3, 'GUARD')], { role });
  assert.equal(row(own).scoredAs, undefined);
  assert.equal(own.roleCertainty[3].guard, true);
  const hidden = { ...reveal(4, 'GUARD'), private: true };
  const future = { ...reveal(4, 'GUARD'), day: 3 };
  assert.deepEqual(audit([rival, hidden, future], { role }), audit([rival], { role }));
  const check = audit([rival], { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 4, wolf: false }] } });
  assert.equal(row(check).scoredAs, undefined);
  assert.equal(check.roleCertainty[4].wolf, false);
  assert.equal(row(audit([say(3, '我是平民。')], { role })).scoredAs, undefined);
  for (const role of ['WOLF', 'WHITE_WOLF_KING']) {
    const wolf = audit([rival], { role, privateInfo: { teammates: [3, 6, 7] } });
    assert.equal(wolf.roleCertainty[3].wolf, true);
    assert.equal(row(wolf).scoredAs, undefined);
  }
});

test('猎人出局后仍占原名额，重复翻牌、公开询枪与本人已确认身份不重复计', () => {
  const opts = { role: 'VILLAGER', alive: seats.filter(s => s !== 6) };
  const claim = say(3, '我是猎人。');
  const death = { type: 'death', day: 1, seat: 6, cause: 'exile' };
  const shot = { type: 'hunterResult', day: 1, seat: 6, outcome: 'pass' };
  assert.equal(row(audit([claim, death], opts)).scoredAs, undefined);
  for (const proof of [[shot], [reveal(6, 'HUNTER')], [reveal(6, 'HUNTER'), shot]]) {
    const result = audit([claim, death, ...proof], opts);
    assert.equal(row(result).scoredAs, 'none');
    assert.equal(result.roleCertainty[3].wolf, null);
    assert.equal(result.roleCertainty[6].hunter, true);
    assert.deepEqual(result.wolfProbabilities, audit([say(3, '过。'), death, ...proof], opts).wolfProbabilities);
  }
});

test('报验与身份分开计分，预言家确知的好人也能冒认，公开查杀无法推翻私有查验', () => {
  const report = say(3, '我是预言家。我验4号是狼。');
  const role = 'SEER';
  const good = audit([report], { role, privateInfo: { checks: [{ day: 1, seat: 3, wolf: false }] } });
  assert.equal(row(good).scoredAs, 'none');
  assert.equal(good.roleCertainty[3].wolf, false);
  assert.equal(good.roleCertainty[4].wolf, null);
  assert.equal(good.evidence.signals.some(s => s.kind === 'checkWolf' && s.target === 4), true);
  const exposed = audit([report], { role, privateInfo: { checks: [{ day: 1, seat: 4, wolf: false }] } });
  assert.equal(exposed.roleCertainty[4].wolf, false);
  assert.equal(exposed.roleCertainty[3].wolf, null);
  assert.deepEqual(exposed.wolfProbabilities, audit([say(3, '我验4号是狼。')],
    { role, privateInfo: { checks: [{ day: 1, seat: 4, wolf: false }] } }).wolfProbabilities);
});

test('原票复核不能把已按未报计分的自称说成选择依据', () => {
  const events = [say(3, '我是守卫。', 2), say(4, '我是平民。', 2)];
  const view = input(events);
  const record = { day: 2, round: 1, ...decide(view) };
  const target = record.action.actionData.targetSeat;
  const ballot = { day: 2, round: 1, actor: view.selfSeat, target };
  const now = { ...view, day: 3, events: [...events, { ...ballot, seat: view.selfSeat, type: 'vote' }],
    prior: [record], options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
  const reason = ballotReason(now, ballot);
  assert.equal(reason.driver, 'estimate');
  assert.doesNotMatch(reason.text, /自称守卫|认民/);
  delete row(record.audit).scoredAs;
  assert.doesNotMatch(ballotReason(now, ballot).text, /自称守卫|认民/);
});
