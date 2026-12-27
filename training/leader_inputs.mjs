// 仅接收 behavior_inputs.public_days 投影。当天不接收实票、未投名单或身份。
import { readFileSync } from 'node:fs';
import { createTableModel } from '../core/table-model.mjs';
import { standardEight, eightSeats } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { contextShape, encodeTable } from '../core/table-input.mjs';

function relations({ speeches, alive, day, history }) {
  const rows = encodeTable(speeches, eightSeats.length);
  const events = speeches.map(({ seat, text }) => ({
    type: text === null ? 'missedSpeech' : 'speech', seat, text, day, round: 1,
  }));
  // 使用公开观察者，保留每个人的发言。claims 与 signals 都只是公开说法。
  const table = readTable({
    counts: standardEight, alive, day, events, phase: 'day', round: 1, pk: false,
    options: [{ actionType: 'DAY_VOTE', targets: alive }],
  });
  for (const [i, { seat: actor }] of speeches.entries()) {
    const signals = table.signals.filter(s => s.actor === actor);
    for (const [j, { seat: target }] of speeches.entries()) {
      const earlier = history.filter(d => d.actual[actor] === target);
      rows[i][j].features.push(
        ...Object.keys(standardEight).map(role => Number(table.claims[actor] === role)),
        Number(table.announced[actor] === target), Number(table.tentative[actor] === target),
        ...['suspect', 'trust', 'checkWolf', 'checkGood'].map(kind =>
          Number(signals.some(s => s.kind === kind && s.target === target))),
        Number(earlier.at(-1)?.day === day - 1), Math.log1p(earlier.length),
      );
    }
  }
  return rows;
}

const { windows, model } = JSON.parse(readFileSync(0, 'utf8'));
const baseline = model && createTableModel(model, eightSeats.length);
const elapsed = [];
const rows = windows.map(window => {
  const start = performance.now();
  let matrix;
  if (baseline) {
    const p = baseline(window.speeches);
    matrix = window.speeches.map(({ seat: s }) => window.speeches.map(({ seat: t }) => p[s][t]));
  } else matrix = relations(window);
  elapsed.push(performance.now() - start);
  return matrix;
});
process.stdout.write(JSON.stringify({ rows, elapsed, shape: contextShape }));
