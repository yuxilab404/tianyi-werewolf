import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastVotes } from '../core/forecast.mjs';
import { predictVotes } from '../core/evidence.mjs';

const alive = [1, 2, 3, 4, 5, 6, 7, 8];
const view = { alive, selfSeat: 8, day: 2, round: 1, pk: false };
const statement = (actor, target, eventIndex, extras = {}) => ({
  actor, speaker: actor, target, eventIndex, day: 2, round: 1, kind: 'vote', mode: 'direct', ...extras,
});
const ballot = (actor, target, eventIndex, extras = {}) => ({
  actor, target, eventIndex, day: 2, round: 1, ...extras,
});
const forecast = (evidence, extra = {}, targets = alive) =>
  forecastVotes({ ...view, ...extra }, evidence, targets);

test('普通投票延续当前明确与软意向基线，并保存不同来源的回指', () => {
  const evidence = {
    announced: { 3: 5, 8: 1 }, tentative: { 4: 6 }, cast: { 7: 5 },
    ballots: [ballot(7, 5, 0, { day: 1 })],
    statements: [
      statement(3, 2, 1), statement(3, 5, 2),
      statement(4, 6, 3, { mode: 'uncertain', tentative: true }),
      statement(8, 1, 4),
    ],
  };
  const result = forecast(evidence);
  assert.deepEqual(result.predictions, predictVotes(view, evidence, alive));
  assert.deepEqual(result.predictions, { 3: 5, 4: 6 });
  assert.deepEqual(result.reasons, {
    3: { source: 'announced', eventIndex: 2, day: 2, round: 1, target: 5 },
    4: { source: 'tentative', eventIndex: 3, day: 2, round: 1, target: 6 },
  });
});

test('来源与当前窗口不符或演员、目标不合法时不生成预测', () => {
  const evidence = {
    announced: { 1: 2, 2: 3, 3: 4, 4: 5, 5: 5, 6: 2, 7: 8 },
    tentative: { 8: 2 },
    statements: [
      statement(1, 2, 0, { mode: 'conditional' }),
      statement(2, 3, 1, { mode: 'reported', speaker: 7 }),
      statement(3, 4, 2, { day: 1 }),
      statement(4, 5, 3, { round: 2 }),
      statement(5, 5, 4),
      statement(6, 2, 5, { mode: 'denied' }),
      statement(7, 8, 6), statement(8, 2, 7, { mode: 'uncertain', tentative: true }),
    ],
  };
  assert.deepEqual(forecast(evidence, { alive: [1, 2, 3, 4, 5, 6, 8] }), { predictions: {}, reasons: {} });
  assert.deepEqual(forecast(evidence, {}, [2, 3, 4, 5, 6]), { predictions: {}, reasons: {} });
});

test('PK 区分本轮表态、上一轮实投的估计、本轮已经发生的选票及弃票', () => {
  const evidence = {
    announced: { 4: 2, 2: 3, 7: 2 }, tentative: { 5: 3 }, cast: { 1: 3, 6: null, 7: 3 },
    ballots: [
      ballot(1, 3, 1), ballot(4, 3, 2), ballot(5, 2, 3),
      ballot(6, null, 5, { round: 2 }), ballot(7, 3, 6, { round: 2 }),
    ],
    statements: [
      statement(2, 3, 4, { round: 2 }), statement(4, 2, 7, { round: 2 }),
      statement(5, 3, 8, { round: 2, mode: 'uncertain', tentative: true }),
      statement(7, 2, 9, { round: 2 }),
    ],
  };
  const result = forecast(evidence, { pk: true, round: 2 }, [2, 3]);
  assert.deepEqual(result.predictions, { 1: 3, 4: 2, 5: 3 });
  assert.deepEqual(result.reasons, {
    1: { source: 'previous-ballot', eventIndex: 1, day: 2, round: 1, target: 3 },
    4: { source: 'announced', eventIndex: 7, day: 2, round: 2, target: 2 },
    5: { source: 'tentative', eventIndex: 8, day: 2, round: 2, target: 3 },
    6: { source: 'current-ballot', eventIndex: 5, day: 2, round: 2, target: null },
    7: { source: 'current-ballot', eventIndex: 6, day: 2, round: 2, target: 3 },
  });
});

test('复投不沿用往日票、明确撤回的方向、已失效目标或弃票', () => {
  const evidence = {
    announced: { 4: 6 }, cast: { 1: 2, 4: 3, 6: 7, 7: null },
    ballots: [
      ballot(1, 2, 0, { day: 1 }), ballot(4, 3, 1), ballot(5, 2, 2), ballot(6, 7, 3), ballot(7, null, 4),
    ],
    statements: [
      statement(4, 6, 5, { round: 2 }),
      statement(5, 2, 6, { round: 2, kind: 'withdraw', scope: 'vote' }),
    ],
  };
  assert.deepEqual(forecast(evidence, { pk: true, round: 2 }, [2, 3]), { predictions: {}, reasons: {} });
});

test('不读取未来的票线与语义结果，不更改传入的数据', () => {
  const evidence = {
    announced: { 3: 6 },
    statements: [statement(3, 6, 0)],
    ballots: [],
  };
  const previous = forecast(evidence);
  const amended = {
    ...structuredClone(evidence),
    statements: [...evidence.statements, statement(3, 2, 1, { round: 2 })],
    ballots: [ballot(3, 2, 2, { round: 2 }), ballot(4, 6, 3, { day: 3 })],
  };
  const snapshot = structuredClone(amended);
  assert.deepEqual(forecast(amended), previous);
  assert.deepEqual(amended, snapshot);
});
