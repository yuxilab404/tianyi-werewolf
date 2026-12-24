import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight as counts, eightSeats as alive } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';

const view = {
  selfSeat: 8, role: 'SEER', counts, alive, day: 1, phase: 'day', round: 1,
  privateInfo: { checks: [{ day: 1, seat: 1, wolf: false }] },
  options: [{ actionType: 'DAY_VOTE', targets: alive }], limits: { voteReason: 120 },
};
const say = (seat, text = '我是平民。', day = 1) => ({ type: 'speech', seat, day, text, round: 1 });
const claims = [say(6), say(3), say(2)];
const run = (...events) => decide({ ...view, events }).audit;

test('认民按发言顺序只更新软证据，未听到身份前不区别未报者', () => {
  const empty = run(say(5, '先听一圈。'));
  const result = run(...claims);
  const p = result.wolfProbabilities;
  assert.equal(empty.wolfProbabilities[5], empty.wolfProbabilities[6]);
  assert.ok(p[6] < p[3] && p[3] < p[2] && p[2] < p[4]);
  assert.equal(p[1], 0);
  assert.equal(p[8], 0);
  assert.equal(result.worlds, 300);
  assert.deepEqual(result.roleCertainty, empty.roleCertainty);
  assert.ok(Math.abs(Object.values(p).reduce((x, y) => x + y) - 2) < 1e-10);
  assert.ok(Math.abs(run(...claims.toReversed()).wolfProbabilities[2] - p[6]) < 1e-12);
});

test('只有模型认民时照常参与，规则与模型重合或复述均不叠乘，替换估计不再加权', () => {
  const classify = () => [{ kind: 'VILLAGER', target: 0, anchor: [0, 1], score: 0.9 }];
  const semantic = createDecider({ ...versions, semanticVersion: 'test', classify });
  const plain = run(...claims);
  const model = semantic({ ...view, events: claims.map(e => ({ ...e, text: '这张白板。' })) }).audit;
  assert.deepEqual(model.wolfProbabilities, plain.wolfProbabilities);
  assert.deepEqual(model.evidence.confirmed.claims, {});
  const both = semantic({ ...view, events: [...claims, say(6, '我认平民。')] }).audit;
  assert.deepEqual(both.wolfProbabilities, plain.wolfProbabilities);
  const external = createDecider({ ...versions, weigh: () => ({ logWeight: 0 }) })({ ...view, events: claims });
  assert.equal(external.audit.claimEvidence, undefined);
  assert.equal(external.audit.wolfProbabilities[6], external.audit.wolfProbabilities[5]);
});

test('撤回、引用、条件、重复、私密和未来事件不占名额，改口后按有效声明排位', () => {
  const events = [say(7, '如果我是平民，我会投2号。'), say(5, '他说“我是平民。”'),
    say(4), say(4, '我退水。'), { ...say(1), private: true }, say(2, '我是猎人。', 2),
    ...claims, claims[2]];
  const actual = run(...events);
  assert.deepEqual(actual.wolfProbabilities, run(...claims).wolfProbabilities);
  assert.equal(actual.claimEvidence.find(x => x.seat === 6).eventIndex, 6);
  const changed = run(...claims, say(6, '我是女巫。'), say(6, '我认平民。'));
  assert.equal(changed.claimEvidence.find(x => x.seat === 6).prior, 2);
  assert.deepEqual(changed.wolfProbabilities, run(claims[1], claims[2], claims[0]).wolfProbabilities);
});

test('超额认民、次日补报、放逐遗言只改变分布，夜间不偷看当日结果', () => {
  const d1 = run(...claims, say(7));
  assert.equal(d1.claimEvidence.find(x => x.seat === 7).prior, 3);
  assert.ok(d1.wolfProbabilities[7] > d1.wolfProbabilities[6]);
  assert.ok(d1.wolfProbabilities[7] < 1);
  const events = [...claims, { type: 'death', day: 1, cause: 'exile', seat: 5 }, say(7, '我是平民。', 2)];
  const remaining = alive.filter(s => s !== 5);
  const d2 = { ...view, alive: remaining, day: 2, events, options: [{ actionType: 'DAY_VOTE', targets: remaining }] };
  const late = decide(d2).audit;
  assert.equal(late.claimEvidence.find(x => x.seat === 7).priorToday, 0);
  assert.notEqual(late.wolfProbabilities[7], d1.wolfProbabilities[7]);
  const night = { ...d2, phase: 'night', limits: {}, options: [{ actionType: 'SEER_CHECK', targets: [2, 3, 4] }] };
  const audit = decide(night).audit;
  assert.equal(audit.claimEvidence.find(x => x.seat === 5).exiled, true);
  assert.deepEqual(audit.wolfProbabilities, decide({ ...night, events: events.slice(0, -1) }).audit.wolfProbabilities);
  assert.ok(audit.wolfProbabilities[6] < audit.wolfProbabilities[4]);
});

test('补跳只看此前尚未更正的公开查杀，重报不会重新排序，查验和发言分开', () => {
  const a = say(6, '我是预言家。我验2号是狼。');
  const b = say(2, '我是预言家。');
  const play = (...events) => decide({ ...view, role: 'HUNTER', privateInfo: { checks: [] }, events }).audit;
  const get = audit => audit.claimEvidence.find(x => x.seat === 2);
  const later = play(a, b, a);
  assert.equal(get(later).rank, 2);
  assert.equal(get(later).checked, true);
  assert.equal(get(play(b, a)).checked, false);
  assert.equal(get(play(a, say(6, '我验2号是好人。'), b)).checked, false);
  assert.equal(get(run(a, b)).rank, undefined);
  assert.equal(later.roleCertainty[2].seer, null);
  assert.equal(later.roleCertainty[6].wolf, null);
});

test('同段查杀带出的票向仍能预测，不能重复抬高目标狼率', () => {
  const report = '我是预言家。我验3号是狼。';
  const play = text => decide({ ...view, role: 'HUNTER', privateInfo: { checks: [] }, events: [say(4, text)] }).audit;
  const a = play(report);
  const b = play(report + '我投3号。');
  assert.deepEqual(a.wolfProbabilities, b.wolfProbabilities);
  assert.equal(b.votePredictions[4], 3);
  assert.equal(b.roleCertainty[4].wolf, null);
  assert.equal(b.roleCertainty[3].wolf, null);
});
