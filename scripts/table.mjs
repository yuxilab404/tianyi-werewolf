import { createInterface } from 'node:readline';
import { table } from '../evaluation/table.mjs';
import { twelveTable } from '../evaluation/twelve-table.mjs';

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const match = process.argv[2] === '--twelve' ? twelveTable()
  : table(process.argv[2] === '--villager' ? { role: 'VILLAGER' } : undefined);
let step = match.next();
send(step.value);
for await (const line of input) {
  step = match.next(JSON.parse(line));
  if (step.done) {
    send({ type: 'result', summary: step.value.summary });
    break;
  }
  send(step.value);
}
if (!step.done) throw new Error('对局中途断开');
