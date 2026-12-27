import { tableOutcomes } from '../core/table-outcomes.mjs';

const fullSpecs = [[6, 7, 0], [8, 9, 1], [9, 10, 7], [12, 5, 10], [12, 5, 1], [12, 5, 0]];
const smallSpecs = [[6, 4, 0], [8, 4, 1]];

function makeCase([n, branches, badge]) {
  const alive = Array.from({ length: n }, (_, i) => i + 1);
  const selfSeat = 1;
  const sheriffSeat = badge || null;
  const abstain = true;
  const rows = {};
  for (const actor of alive.slice(1)) {
    const row = new Array(n + 1).fill(0);
    for (let j = 0; j < branches; j++) {
      row[(actor * 3 + j * (n === 12 ? 5 : 1)) % (n + 1)] = ((actor * 3 + j * 7) % 13) + 1;
    }
    const sum = row.reduce((a, b) => a + b, 0);
    rows[actor] = row.map(value => value / sum);
  }
  const projection = tableOutcomes({ alive, selfSeat, sheriffSeat, abstain }, rows);
  const reference = [projection.without, ...alive.map(seat => projection.withVote[seat])]
    .map(({ exile, noExile }) => [noExile, ...alive.map(seat => exile[seat])]);
  return {
    badge,
    rows,
    reference,
    patterns: branches ** (n - 1),
  };
}

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--full')) {
  process.stderr.write('用法：node evaluation/table-outcomes-probe.mjs [--full]\n');
  process.exitCode = 2;
} else {
  const cases = (args.includes('--full') ? fullSpecs : smallSpecs).map(makeCase);
  process.stdout.write(`${JSON.stringify({ cases })}\n`);
}
