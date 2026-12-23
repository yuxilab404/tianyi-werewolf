import { standardEight } from '../core/board.mjs';
import { createBallotProjector } from '../core/ballot-distribution.mjs';
import { resolveBallot } from '../core/consequences.mjs';

const key = leaders => leaders === null ? null : leaders.toSorted((a, b) => a - b).join(',');
const project = createBallotProjector();

function compareOptions(totals, view, actual, forecast, allowAbstain) {
  const { alive, selfSeat } = view;
  totals.views++;
  // 未知投票人的选择会影响结算。仅缺本席时仍可逐项替换。
  if (alive.some(s => s !== selfSeat && !Object.hasOwn(actual, s))) return;
  totals.complete++;
  const possible = new Set();
  let all = true;
  for (const [choice, result] of project(view, forecast).results) {
    const outcome = resolveBallot({ alive, targets: alive, ballots: { ...actual, [selfSeat]: choice },
      pk: false, abstain: allowAbstain });
    const expected = key(outcome.leaders);
    possible.add(expected);
    const correct = key(result.mode) === expected;
    if (result.mode === null) totals.undecided++;
    const tied = outcome.leaders.length > 1;
    totals.options++;
    totals.correct += Number(correct);
    totals.ties += Number(tied);
    totals.tiesCorrect += Number(correct && tied);
    all &&= correct;
    // 最高票集合是一个多分类结果，包含无人得票的空集。
    let loss = 1;
    for (const { leaders, probability } of result.outcomes) {
      loss += probability ** 2 - 2 * probability * Number(key(leaders) === expected);
    }
    totals.squaredError += Math.max(loss, 0);
  }
  if (possible.size > 1) {
    totals.pivotal++;
    totals.pivotalCorrect += Number(all);
  }
}

function scoreDay(votes, table, actual, forecast, allowAbstain) {
  const { alive } = table;
  for (const s of alive) {
    votes.eligible++;
    if (!Object.hasOwn(actual, s)) continue;
    const target = actual[s];
    if (!(target === null && allowAbstain || alive.includes(target))) throw new Error('实投不在本轮契约中');
    votes.known++;
    votes.abstained += Number(target === null);
    if (Object.hasOwn(forecast.predictions, s)) {
      votes.selected++;
      votes.hits += Number(forecast.predictions[s] === target);
    }
    const row = forecast.probabilities[s];
    if (target === null || !row) continue;
    votes.distributions++;
    for (const t of alive) votes.squaredError += ((row[t] ?? 0) - Number(t === target)) ** 2;
  }
}

// 输入经过 behavior_inputs 校验。票向按每人每天一次计分，只有已核实平民才构造本席推演。
export function evaluateFirstBallots(games, estimate, { allowAbstain } = {}) {
  if (typeof allowAbstain !== 'boolean') throw new Error('须指定是否允许弃票');
  const votes = { eligible: 0, known: 0, abstained: 0, selected: 0, hits: 0, distributions: 0, squaredError: 0 };
  const outcomes = { views: 0, complete: 0, options: 0, undecided: 0, correct: 0, ties: 0,
    tiesCorrect: 0, pivotal: 0, pivotalCorrect: 0, squaredError: 0 };
  let days = 0;
  for (const game of games) {
    if (game.boardSize !== 8) throw new Error('仅支持标准八人首投');
    for (const row of game.days) {
      days++;
      const { day } = row;
      const alive = [...row.alive];
      const speeches = row.speeches.map(({ seat, text }) => ({ seat, text }));
      const table = { day, alive, speeches };
      const forecast = estimate(structuredClone(table));
      scoreDay(votes, table, row.actual, forecast, allowAbstain);
      const options = [{ actionType: 'DAY_VOTE', targets: alive }];
      if (allowAbstain) options.push({ actionType: 'DAY_VOTE_ABSTAIN', targets: [] });
      for (const selfSeat of game.truth?.villagers ?? []) {
        if (!alive.includes(selfSeat)) continue;
        const view = { selfSeat, role: 'VILLAGER', counts: standardEight, alive, options,
          day, phase: 'day', round: 1, pk: false, pkSeats: [] };
        // 与本席普通首投的适用条件一致，只有本人发言时保留均匀分布。
        const available = speeches.some(s => s.seat !== selfSeat);
        compareOptions(outcomes, view, row.actual, available ? forecast : {}, allowAbstain);
      }
    }
  }
  for (const [item, n] of [[votes, votes.distributions], [outcomes, outcomes.options]]) {
    item.brier = n ? item.squaredError / n : null;
    delete item.squaredError;
  }
  return { games: games.length, days, allowAbstain, votes, outcomes };
}
