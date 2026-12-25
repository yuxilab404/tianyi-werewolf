import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight as counts, eightSeats as alive } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { claimEvidence, claimLikelihood } from '../core/claim-likelihood.mjs';
import { weight } from '../core/worlds.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';

const input = {
  selfSeat: 1, role: 'SEER', day: 1, phase: 'day', round: 1, counts, alive, events: [],
  privateInfo: { teammates: [], checks: [{ day: 1, seat: 2, wolf: false }] },
  options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
  limits: { voteReason: 120 },
};
const say = (seat, text, day = 1) => ({ type: 'speech', day, seat, text, round: 1 });
const accusation = say(3, '我是预言家。我验1号是狼。');
// 对照只拿掉报验冲突修正，固定相同的声明似然。替换权重不自动应用默认声明层。
function ordinary(view) {
  const items = claimEvidence(view, readTable(view));
  const claimScore = claimLikelihood(items);
  const weigh = (world, evidence, self) => weight(world, { ...evidence, claimScore }, self);
  const result = createDecider({ ...versions, weigh })(view);
  result.audit.claimEvidence = items;
  return result;
}

test('对跳者报出与本席事实相反的结果，单独跟票不能抹去可核实的冲突', () => {
  const events = [accusation, say(4, '我是预言家。我验2号是好人。'), say(5, '我投4号。')];
  const view = parseTask(turn({ ...input, events }), parseTask(opening(input)).brief).view;
  const { action, audit } = decide(view);
  assert.equal(action.actionData.targetSeat, 3);
  assert.deepEqual(audit.reportConflicts, [{ actor: 3, target: 1, kind: 'checkWolf', eventIndex: 0, source: 'self' }]);
  assert.equal(audit.roleCertainty[3].seer, false);
  assert.equal(audit.roleCertainty[3].wolf, null);
  const control = ordinary(view);
  assert.equal(control.audit.reportConflicts, undefined);
  assert.equal(audit.worlds, control.audit.worlds);
  assert.deepEqual(audit.roleCertainty, control.audit.roleCertainty);
  assert.ok(audit.wolfProbabilities[3] > control.audit.wolfProbabilities[3]);
});

test('金水被报查杀、查杀被报金水均可核对，已有查杀优先，确认的好人不能变成狼', () => {
  for (const wolf of [false, true]) {
    const privateInfo = { checks: [{ day: 1, seat: 2, wolf }] };
    const events = [say(3, '我是预言家。我验2号是' + (wolf ? '好人。' : '狼。'))];
    const { audit, action } = decide({ ...input, events, privateInfo });
    assert.deepEqual(audit.reportConflicts, [{ actor: 3, target: 2, kind: wolf ? 'checkGood' : 'checkWolf',
      eventIndex: 0, source: 'check', checkDay: 1 }]);
    assert.equal(action.actionData.targetSeat, wolf ? 2 : 3);
    assert.equal(audit.wolfProbabilities[2], Number(wolf));
  }
  const checked = { checks: [{ day: 1, seat: 3, wolf: false }] };
  const result = decide({ ...input, events: [accusation], privateInfo: checked });
  assert.equal(result.audit.wolfProbabilities[3], 0);
  assert.notEqual(result.action.actionData.targetSeat, 3);
});

test('无有效对跳、引文、假设、退水、更正和未见过的查验均沿用普通估值', () => {
  function compare(view) {
    const { action, audit: { claimImpact, ...audit } } = decide(view);
    // 试算只附在默认权重的审计里，不参与报验冲突的对照。其余决定与审计逐项相同。
    const control = ordinary(view);
    assert.equal(control.audit.claimImpact, undefined);
    assert.deepEqual({ action, audit }, control);
  }
  for (const text of ['我验1号是狼。', '我是预言家。我验1号是好人。', '我是预言家。我验6号是狼。',
    '我是预言家。2号说过“我验1号是狼。”', '我是预言家。如果我验1号是狼，我会再说。',
    '我是预言家。我验1号是狼。我退水。', '我是预言家。我验1号是狼。更正，我验1号是好人。']) {
    const view = { ...input, events: [say(3, text)], privateInfo: { checks: [
      ...input.privateInfo.checks, { day: 2, seat: 6, wolf: false },
    ] } };
    compare(view);
  }
  const other = { ...input, role: 'VILLAGER', events: [accusation] };
  compare(other);
});

test('同一人重复报验只作一次加强，跨人分别核对，审计回指原始记录', () => {
  const extra = say(3, '我验2号是狼。', 2);
  const view = { ...input, day: 2, events: [accusation, accusation, extra, say(5, '我是预言家。我验1号是狼。', 2)] };
  const { audit } = decide(view);
  assert.deepEqual(audit.reportConflicts.map(r => [r.actor, r.eventIndex]), [[3, 0], [5, 3]]);
  const single = decide({ ...input, events: [accusation] });
  assert.deepEqual(decide({ ...input, events: [accusation, accusation] }).audit.wolfProbabilities,
    single.audit.wolfProbabilities);
  const priorOdds = (method, v) => {
    const p = method(v).audit.wolfProbabilities[3];
    return p / (1 - p);
  };
  const lift = v => priorOdds(decide, v) / priorOdds(ordinary, v);
  assert.ok(Math.abs(lift({ ...input, events: [accusation] }) -
    lift({ ...input, day: 2, events: [accusation, extra] })) < 1e-10);
});

test('查验尚未返回时不能反向利用，收到结果后才重评较早的报验', () => {
  const events = [say(6, '我是预言家。我验5号是狼。')];
  const view = { ...input, day: 2, events, privateInfo: { checks: [
    ...input.privateInfo.checks, { day: 2, seat: 5, wolf: false },
  ] } };
  const night = { ...view, phase: 'night', options: [
    { actionType: 'SEER_CHECK', targets: [5, 6] }, { actionType: 'SEER_SKIP_CHECK', targets: [] },
  ], limits: { speech: 100 } };
  assert.deepEqual(decide(night), ordinary(night));
  const result = decide(view);
  assert.deepEqual(result.audit.reportConflicts, [
    { actor: 6, target: 5, kind: 'checkWolf', eventIndex: 0, source: 'check', checkDay: 2 },
  ]);
  assert.equal(result.audit.roleCertainty[6].wolf, null);
  assert.equal(result.action.actionData.targetSeat, 6);
});

test('使用分类器时要求同一段报验的目标与方向相符，模型单方估计不触发', () => {
  const classify = ({ text }) => [{ kind: 'wolf', target: 1, score: 0.99, anchor: [text.indexOf('1'), text.indexOf('1') + 1] }];
  const model = createDecider({ ...versions, classify, semanticVersion: 'synthetic-report' });
  assert.equal(model({ ...input, events: [accusation] }).audit.reportConflicts[0].actor, 3);
  for (const text of ['我是预言家。我觉得1号可疑。', '我是预言家。我验1号是好人。', '1号在说什么？']) {
    assert.equal(model({ ...input, events: [say(3, text)] }).audit.reportConflicts, undefined);
  }
  const revised = [accusation, say(3, '我验1号是好人。', 2)];
  assert.equal(model({ ...input, day: 2, events: revised }).audit.reportConflicts, undefined);
});
