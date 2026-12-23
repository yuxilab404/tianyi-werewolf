import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFirstBallots } from '../evaluation/first-ballot.mjs';

const example = () => ({
  group: 'training-free', boardSize: 8, at: '2025-04-01T00:00:00Z',
  truth: { wolves: [2, 7], villagers: [1, 4, 8] },
  days: [{ day: 1, alive: [1, 2, 3], speeches: [{ seat: 2, text: '我投1号。' }, { seat: 3, text: '我投3号。' }],
    actual: { 2: 1, 3: 3 } }],
});
const estimate = () => ({ day: 1, round: 1, boardSize: 8, pk: false,
  predictions: { 2: 1, 3: 3 }, probabilities: { 1: { 1: 1 }, 2: { 1: 1 }, 3: { 3: 1 } } });
const evaluate = (game, allowAbstain = true) => evaluateFirstBallots([game], estimate, { allowAbstain });

test('只缺本席选票也可核对全部选项，投法改变最高票名单才计作关键票', () => {
  const data = example();
  const { votes, outcomes } = evaluate(data);
  assert.deepEqual(votes, { eligible: 3, known: 2, abstained: 0, selected: 2, hits: 2, distributions: 2, brier: 0 });
  assert.equal(outcomes.complete, 1);
  assert.equal(outcomes.pivotal, 1);
  assert.equal(outcomes.options, 4);
  assert.equal(outcomes.ties, 2);
  assert.equal(evaluate(data, false).outcomes.options, 3);
  assert.equal(evaluate(data, false).outcomes.pivotalCorrect, 1);
  data.days[0].actual[3] = 1;
  assert.equal(evaluate(data).outcomes.pivotal, 0);
  assert.equal(evaluate(data).votes.hits, 1);
  assert.equal(evaluate(data).votes.brier, 1);
});

test('未知票、主动弃票和未揭晓身份各自保留，整桌指标不因视角数而重复计入', () => {
  const data = example();
  delete data.days[0].actual[3];
  const first = evaluate(data);
  assert.equal(first.outcomes.complete, 0);
  assert.equal(first.outcomes.brier, null);
  data.days[0].actual[3] = null;
  assert.throws(() => evaluate(data, false), /契约/);
  const second = evaluate(data);
  assert.equal(second.outcomes.complete, 1);
  assert.equal(second.votes.abstained, 1);
  assert.equal(second.votes.distributions, 1);
  data.truth.villagers = [1, 3, 4];
  assert.deepEqual(evaluate(data).votes, second.votes);
  delete data.truth;
  assert.equal(evaluate(data).outcomes.views, 0);
  assert.deepEqual(evaluate(data).votes, second.votes);
});

test('在估计完成后读取实投和身份，分类器不能读入或改动结算标签', () => {
  const game = example();
  const copy = structuredClone(game);
  const seen = [];
  const predict = input => {
    seen.push(structuredClone(input));
    input.alive.length = 0;
    input.speeches[0].text = '改写';
    return estimate();
  };
  assert.deepEqual(evaluateFirstBallots([game], predict, { allowAbstain: true }), evaluate(game));
  assert.deepEqual(game, copy);
  game.days[0].actual = { 1: null, 2: 3, 3: 2 };
  game.truth.wolves = [2, 6];
  evaluateFirstBallots([game], predict, { allowAbstain: true });
  const { day, alive, speeches } = copy.days[0];
  assert.deepEqual(seen, [{ day, alive, speeches }, { day, alive, speeches }]);
  assert.throws(() => evaluateFirstBallots([game], predict), /弃票/);
  assert.throws(() => evaluate({ ...game, boardSize: 12 }), /八人/);
});
