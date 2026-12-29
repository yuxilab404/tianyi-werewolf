import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { scoreAction, strategy } from '../core/candidates.mjs';
import { ballotReason, checkedVoteSupport } from '../core/ballot-reasons.mjs';

const position = (counts = standardEight) => ({
  day: 1, round: 1, phase: 'day', selfSeat: 3, role: 'VILLAGER', counts, alive: seatsFor(counts),
  privateInfo: {}, sheriffSeat: null, events: [], limits: { voteReason: 100 },
  options: [{ actionType: 'DAY_VOTE', targets: [4, 5, 6] }],
});
const custom = options => createDecider({ ...versions, ...options });
const stored = (v, run = decide) => JSON.parse(JSON.stringify({ day: v.day, round: v.round, ...run(v) }));
function reason(v, row) {
  const { day, round, action } = row;
  const ballot = { actor: v.selfSeat, day, round, target: action.actionData.targetSeat ?? null };
  return ballotReason({ ...v, day: day + 1, prior: [row] }, ballot);
}

for (const legacy of [false, true]) {
  const record = (v, run) => {
    const row = stored(v, run);
    if (legacy) delete row.audit.ballotMethod;
    return row;
  };
  test((legacy ? '旧' : '新') + '审计按实际分项与轮序重算，纯数字估值、改分和不合法的计划不能解释投票', () => {
    const v = position();
    const predict = () => ({ 2: 5 });
    const vote = record(v, custom({ predict }));
    assert.equal(reason(v, vote)?.driver, 'support');
    const changed = record(v, custom({ predict, value: (...args) => scoreAction(...args).score + 1 }));
    assert.equal(Object.hasOwn(changed.audit.alternatives[0], 'valuation'), false);
    assert.equal(reason(v, changed), undefined);
    assert.equal(reason(v, record(v, custom({ predict, value: (...args) => scoreAction(...args) }))), undefined);
    const reverseTies = rows => rows.sort((a, b) => b.score - a.score || b.target - a.target);
    assert.equal(reason(v, record(v, custom({ predict, rank: reverseTies }))), undefined);
    for (const mutate of [
      a => { delete a.plan; },
      a => { a.plan.goal = 'defend'; },
      a => { a.plan.self = 4; },
      a => { a.plan.audience = 'table'; },
      a => { a.alternatives[2].score -= 0.000001; },
      a => { a.alternatives[1].own += 0.03; },
      a => { a.alternatives[0].impact -= 0.03; },
      a => { a.alternatives[0].support = 3; },
      a => { a.alternatives[0].goodFinish = 0.5; },
      a => { a.votePredictions[2] = 6; },
      a => { a.alternatives[0].consequences.round = 2; },
      a => { [a.alternatives[1], a.alternatives[2]] = [a.alternatives[2], a.alternatives[1]]; },
    ]) {
      const other = structuredClone(vote);
      mutate(other.audit);
      assert.equal(reason(v, other), undefined, String(mutate));
    }
  });
}

test('狼面接近看两席自身差距，合票拉开或缩小总分都不改变用词', () => {
  const v = position();
  for (const [weight, focus, near] of [[1.07, 5, true], [1.15, 4, false]]) {
    const row = stored(v, custom({ predict: () => ({ 1: focus }), weigh: w => w[5] === 'WOLF' ? weight : 1 }));
    const [winner, runner] = row.audit.alternatives;
    assert.equal(winner.own - runner.own < strategy.support, near);
    assert.equal(winner.score - runner.score < strategy.support, !near);
    const why = reason(v, row);
    assert.equal(why?.driver, 'estimate');
    assert.equal(why.text.includes('稍高'), near);
  }
});

test('去掉单项后重排所有人，第三名也可能改写结果', () => {
  const v = position();
  const vote = (predictions, a, b) => stored(v, custom({
    predict: () => predictions,
    weigh: w => (w[5] === 'WOLF' ? a : 1) * (w[6] === 'WOLF' ? b : 1),
  }));
  const supported = vote({ 1: 4, 2: 4, 7: 4, 8: 5, 6: 5 }, 1.11, 1.155);
  const [winner, runner, third] = supported.audit.alternatives;
  assert.ok(winner.support < runner.support);
  assert.ok(third.score > winner.score - strategy.support * winner.support);
  assert.equal(reason(v, supported)?.driver, 'support');
  assert.equal(reason(v, vote({ 1: 4 }, 0.95, 1.095))?.driver, 'impact');
});

test('十二人只用旧票保存的加权预测，不借今天的警长，也不透露预测者身份', () => {
  const v = { ...position(standardTwelve), sheriffSeat: 2,
    events: [{ type: 'speech', day: 1, round: 1, seat: 2, text: '我投5号。' }] };
  const row = stored(v);
  assert.equal(row.audit.alternatives[0].support, 1.5);
  const why = reason({ ...v, sheriffSeat: 4 }, row);
  assert.equal(why?.driver, 'support');
  assert.doesNotMatch(why.text, /2号|警长|警徽|预言家|女巫|1\.5/);
  delete row.audit.ballotMethod;
  assert.deepEqual(reason({ ...v, sheriffSeat: null }, row), why);
  const wrong = structuredClone(row);
  wrong.audit.selected.actionData.targetSeat = 6;
  assert.equal(reason(v, wrong), undefined);
  row.audit.alternatives[0].support = 1;
  assert.equal(reason(v, row), undefined);
});

const reports = [{ day: 1, seat: 4, wolf: true }, { day: 2, seat: 6, wolf: true }];
const plan = { identity: 'SEER', reports };
function switchVote(from, to, count) {
  const v = { ...position(), day: 2, role: 'SEER', privateInfo: { checks: reports },
    prior: [{ day: 2, round: 1, action: { actionType: 'DAY_SPEAK' },
      audit: { plan: { committed: true, target: from, reports } } }],
    events: [1, 2, 5, 7, 8].slice(0, count).map(seat => ({
      type: 'speech', seat, day: 2, round: 1, text: '我投' + to + '号。',
    })),
    options: [{ actionType: 'DAY_VOTE', targets: seatsFor(standardEight) }],
  };
  const row = stored(v);
  assert.equal(row.audit.change.reason, 'another-check');
  assert.equal(row.action.actionData.targetSeat, to);
  const why = reason(v, row);
  if (count) assert.equal(why, undefined);
  else {
    assert.equal(why?.driver, 'tie');
    assert.doesNotMatch(why.text, /查杀|合票|预言家/);
  }
  return { view: { ...v, day: 3, prior: [...v.prior, row] }, check: { from, to, day: 2, round: 1, voteIndex: 1 } };
}

test('两名查杀得到披露许可后，还要核对原投票日去掉合票分是否会投回先前目标', () => {
  const { view, check } = switchVote(6, 4, 5);
  assert.equal(checkedVoteSupport(view, plan, check), true);
  assert.equal(checkedVoteSupport(view, { ...plan, reports: reports.slice(1) }, check), false);
  assert.equal(checkedVoteSupport(view, { reports }, check), false);
  assert.equal(checkedVoteSupport(view, plan, { ...check, voteIndex: 0 }), false);
  const mismatched = structuredClone(view);
  mismatched.prior[1].audit.plan.reconsider.from = 2;
  assert.equal(checkedVoteSupport(mismatched, plan, check), false);
  const old = structuredClone(view);
  delete old.prior[1].audit.ballotMethod;
  assert.equal(checkedVoteSupport(old, plan, check), true);
  old.prior[1].audit.alternatives[0].score += 1;
  assert.equal(checkedVoteSupport(old, plan, check), false);
  // 同分轮序仍选原赢家，或出局影响本就足以使其领先，不能声称因合票换人。
  for (const other of [switchVote(4, 6, 5), switchVote(6, 4, 1), switchVote(4, 6, 0)]) {
    assert.equal(checkedVoteSupport(other.view, plan, other.check), false);
  }
});

test('狼方未留齐原估值所需的神职概率，不猜测理由或暴露同伴', () => {
  const v = { ...position(), role: 'WOLF', privateInfo: { teammates: [4] } };
  const row = stored(v);
  assert.equal(reason(v, row), undefined);
  assert.equal(reason(position(), row), undefined);
});
