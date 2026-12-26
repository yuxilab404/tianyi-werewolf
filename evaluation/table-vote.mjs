import { eightSeats, twelveSeats, standardEight, standardTwelve, isEight, isTwelve, isWolf } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { topVote, validConditional, voteProjection } from '../core/table-vote.mjs';
import { resolveBallot } from '../core/consequences.mjs';

function declarations({ alive, day, speeches }, counts) {
  const events = speeches.map(({ seat, text }) => ({
    seat, day, round: 1, ...(text === null ? { type: 'missedSpeech' } : { type: 'speech', text }),
  }));
  // 两个观察席交叉补齐本席被排除的那一票，不用全知旁观席。
  const predictions = {};
  for (const selfSeat of alive.slice(0, 2)) {
    const view = { alive, day, selfSeat, events, counts, round: 1, pk: false,
      phase: 'day', options: [{ actionType: 'DAY_VOTE', targets: alive }] };
    Object.assign(predictions, forecastVotes(view, readTable(view), alive).predictions);
  }
  return predictions;
}

function record(stats, prediction, target) {
  if (prediction === undefined) return;
  stats.selected++;
  stats.hits += Number(prediction === target);
}

// behavior_inputs 验过的投前表。每人每日只计一次，不按可观察到他的视角数重复算。
export function evaluateTableVotes(games, model) {
  const counter = () => ({ selected: 0, hits: 0 });
  const stats = { games: games.length, days: 0, eligible: 0, known: 0, missed: 0, unknown: 0, abstained: 0, targeted: 0,
    rules: counter(), confident: counter(), supplemented: counter(), hits: 0 };
  let nll = 0, brier = 0;
  for (const game of games) {
    const size = model.boardSize ?? twelveSeats.length;
    if (game.boardSize !== size || ![eightSeats.length, twelveSeats.length].includes(size)) {
      throw new Error('整桌票向模型与板型不匹配');
    }
    for (const day of game.days) {
      stats.days++;
      const { alive, speeches, actual } = day;
      const rules = declarations(day, size === eightSeats.length ? standardEight : standardTwelve);
      const rows = model(speeches.map(({ seat, text }) => ({ seat, text })));
      for (const seat of alive) {
        stats.eligible++;
        if (!Object.hasOwn(actual, seat)) {
          if (day.missed.includes(seat)) stats.missed++;
          else stats.unknown++;
          continue;
        }
        const target = actual[seat];
        const row = rows[seat];
        if (!validConditional(row, alive) || target !== null && !alive.includes(target)) {
          throw new Error('票向估计或实投不在本轮契约内');
        }
        stats.known++;
        const top = topVote(row);
        record(stats.rules, rules[seat], target);
        record(stats.confident, top, target);
        record(stats.supplemented, rules[seat] ?? top, target);
        if (target === null) {
          stats.abstained++;
          continue;
        }
        stats.targeted++;
        // 并列最大时取最先发言者，避免用目标或绝对座号破同分。
        const best = speeches.reduce((a, b) => row[b.seat] > row[a.seat] ? b : a);
        stats.hits += Number(best.seat === target);
        nll -= Math.log(Math.max(1e-15, row[target]));
        for (const t of alive) brier += (row[t] - Number(t === target)) ** 2;
      }
    }
  }
  return { ...stats, nll: stats.targeted ? nll / stats.targeted : null,
    brier: stats.targeted ? brier / stats.targeted : null };
}

// 对同一投前窗口的决策评分。身份与实投只在决策完成后传入。明确未投的人保持未投，
// 如果他人的票缺失则不能判断哪一方会被放逐。复投或平票算本轮没有直接出局。
export function scoreTableAction(view, audit, { roles, actual, missed = [] }) {
  const { alive, counts, selfSeat, sheriffSeat, options } = view;
  const abstain = options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  const target = audit.selected.target;
  const choices = abstain ? [...alive, null] : alive;
  const legal = options.find(o => o.actionType === 'DAY_VOTE')?.targets;
  if (!(isTwelve(counts) || isEight(counts) && sheriffSeat == null) ||
      view.round !== 1 || view.pk !== false || !choices.includes(target) ||
      !legal || legal.length !== alive.length || !alive.every(s => legal.includes(s) && Object.hasOwn(counts, roles[s])) ||
      roles[selfSeat] !== view.role || missed.includes(selfSeat) ||
      !Object.hasOwn(actual, selfSeat) || !choices.includes(actual[selfSeat])) {
    throw new Error('需要已核实的普通首投窗口与本席实投');
  }
  const wolf = isWolf(view.role);
  const opposing = s => isWolf(roles[s]) !== wolf;
  const info = { wolf, target, hit: target !== null && opposing(target) };
  const projection = audit.tableVote && voteProjection(audit.tableVote, selfSeat, audit.votePredictions);
  const outcomes = new Set();
  let brier = 0;
  for (const t of choices) {
    const result = resolveBallot({ alive, counts, selfSeat, sheriffSeat, abstain, targets: alive,
      ballots: { ...actual, [selfSeat]: t }, missed });
    if (result.kind === 'pending') return info;
    const exile = result.exile ?? null;
    outcomes.add(exile);
    if (t === target) {
      info.exile = exile;
      info.outcome = exile === null ? 0 : opposing(exile) ? 1 : -1;
    }
    // 评分所有合法投法的直接出局分布，最后一类为无人直接出局。
    const { branches } = audit.alternatives.find(a => a.target === t).consequences;
    const predicted = projection && (t === null ? projection.without : projection.withVote[t]);
    let total = 0;
    for (const s of alive) {
      const probability = predicted ? predicted.exile[s] : (branches.exile[s] ?? 0) / branches.total;
      total += probability;
      brier += (probability - Number(s === exile)) ** 2;
    }
    brier += (1 - total - Number(exile === null)) ** 2;
  }
  return { ...info, pivotal: outcomes.size > 1, brier: brier / choices.length };
}
