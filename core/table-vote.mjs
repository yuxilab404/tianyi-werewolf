import { tableInput } from './table-input.mjs';
import { tableOutcomes } from './table-outcomes.mjs';

// 只在原先没有读出票意时另外给出高把握的首选。此接口用于离线评分。
// 线上推演使用完整的条件分布，不把这一栏补进承诺或公开举证。
export function topVote(row) {
  const seats = Object.keys(row).filter(s => row[s] >= 0.8);
  return seats.length === 1 ? Number(seats[0]) : undefined;
}

export function validConditional(row, alive) {
  return row && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length === alive.length &&
    alive.every(s => Number.isFinite(row[s]) && row[s] >= 0 && row[s] <= 1) &&
    Math.abs(alive.reduce((sum, s) => sum + row[s], 0) - 1) <= 1e-10;
}

export function estimateVoteTable(view, model) {
  const speeches = tableInput(view, model.boardSize);
  if (!speeches) return;
  const { alive, selfSeat, sheriffSeat, options } = view;
  const result = model(speeches);
  const conditional = {};
  for (const seat of alive) {
    if (seat === selfSeat) continue;
    const row = result[seat];
    if (!validConditional(row, alive)) throw new Error('INVALID_TABLE_ESTIMATE');
    conditional[seat] = Object.fromEntries(alive.map(s => [s, row[s]]));
  }
  const abstain = options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  return { alive: [...alive], sheriffSeat: sheriffSeat ?? null, abstain, conditional };
}

// 只读取当时保存的投前值。原票向与网络读取同一批发言，混合两条分布，
// 不把两个判断当成独立证据相乘。弃票先验与均匀平滑均为显式假设。
export function voteProjection(table, selfSeat, predictions) {
  const { alive, sheriffSeat, abstain, conditional } = table;
  const distributions = {};
  const skip = abstain ? 0.01 : 0;
  for (const actor of alive) {
    if (actor === selfSeat) continue;
    const row = conditional[actor];
    const declared = predictions[actor];
    const values = alive.map(s => {
      const p = declared == null ? row[s] : (row[s] + Number(declared === s)) / 2;
      return (1 - skip) * (0.99 * p + 0.01 / alive.length);
    });
    if (abstain) values.push(skip);
    distributions[actor] = values;
  }
  return tableOutcomes({ alive, selfSeat, sheriffSeat, abstain }, distributions);
}

export function voteChanges(table, selfSeat, predictions) {
  const { alive, abstain } = table;
  const { without, withVote } = voteProjection(table, selfSeat, predictions);
  // 对每个目标保存本席加票后相对于不加票的出局概率差，供评分和撤去身份声明后的试算共用。
  return new Map([...alive, ...(abstain ? [null] : [])].map(target => {
    const after = target === null ? without : withVote[target];
    return [target, Object.fromEntries(alive.map(s => [s, after.exile[s] - without.exile[s]]))];
  }));
}
