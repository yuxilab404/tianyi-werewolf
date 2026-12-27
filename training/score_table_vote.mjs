import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createTableModel } from '../core/table-model.mjs';
import { evaluateTableVotes } from '../evaluation/table-vote.mjs';

try {
  const bytes = readFileSync(process.argv[2]);
  const games = JSON.parse(readFileSync(0, 'utf8'));
  const model = createTableModel(JSON.parse(bytes.toString('utf8')), games[0].boardSize);
  console.log(JSON.stringify({ ...evaluateTableVotes(games, model),
    modelSha256: createHash('sha256').update(bytes).digest('hex') }));
} catch {
  console.error('请核对整桌票向模型与首投样本');
  process.exitCode = 1;
}
