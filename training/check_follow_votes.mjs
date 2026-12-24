import { readFileSync } from 'node:fs';
import { createBallotProjector } from '../core/ballot-distribution.mjs';
import { standardEight } from '../core/board.mjs';

// 对照核心独立计票器。只接收同目录的 Python 回归生成的合成分布。
const project = createBallotProjector();
const output = JSON.parse(readFileSync(0, 'utf8')).map(({ alive, selfSeat, probabilities }) => {
  const view = { role: 'VILLAGER', selfSeat, alive, day: 1, round: 1, pk: false, pkSeats: [],
    phase: 'day', counts: standardEight, options: [
      { actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] },
    ] };
  const { results } = project(view, { probabilities });
  const mask = leaders => leaders === null ? -1 : leaders.reduce((bits, s) => bits | (1 << alive.indexOf(s)), 0);
  const outcomes = [];
  const mode = [];
  for (const target of [...alive, null]) {
    const result = results.get(target);
    const row = Array(1 << alive.length).fill(0);
    for (const outcome of result.outcomes) row[mask(outcome.leaders)] = outcome.probability;
    outcomes.push(row);
    mode.push(mask(result.mode));
  }
  return { outcomes, mode };
});
process.stdout.write(JSON.stringify(output));
