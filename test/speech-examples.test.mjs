import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { eightSeats, standardEight } from '../core/board.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { readTable } from '../core/evidence.mjs';
import { planSpeech } from '../core/plans.mjs';
import { express, renderFields } from '../core/speech.mjs';

const examples = readFileSync(new URL('../docs/research/speech-examples.md', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n').split(/^### (?=\d+ )/m).slice(1);

test('案例的批准整句能按原文拼回，标题、分隔和字数均计入上限', () => {
  assert.ok(examples.length >= 22);
  for (const example of examples) {
    const index = Number.parseInt(example, 10);
    const speeches = [...example.matchAll(/^> (.+)$/gm)].map(m => m[1]);
    const review = example.match(/^\*\*复核\*\*\s*(.+)$/m)?.[1] ?? '';
    const lengths = [...review.matchAll(/(\d+) 字/g)].map(m => +m[1]);
    assert.ok(speeches.length, example.split('\n')[0]);
    assert.deepEqual(speeches.map(text => [...text].length), lengths);
    for (const text of speeches) {
      if (index === 20) {
        const checks = [{ day: 1, seat: 2, wolf: false }, { day: 2, seat: 4, wolf: true }];
        const view = {
          day: 2, round: 1, selfSeat: 7, role: 'SEER', counts: standardEight, alive: eightSeats,
          privateInfo: { checks }, limits: { speech: 16 },
          events: [{ type: 'speech', day: 2, round: 1, seat: 1, text: '7号，你今天投谁？' }],
        };
        const plan = planSpeech(view, { actionType: 'DAY_SPEAK', target: 4 }, readTable(view), checks);
        assert.equal(express(plan, view.limits.speech), text);
        continue;
      }
      const fields = Object.fromEntries([...text.matchAll(/【([^】]+)】([^【]+)/g)].map(([, k, v]) => [k, v]));
      assert.equal(renderFields(fields, 120, Object.keys(fields)), text);
    }
  }
});

test('案例里的平票自辩、五人归票与三人残局都按当轮选票复算', () => {
  const six = [1, 2, 3, 4, 5, 6];
  const pk = resolveBallot({ alive: six, targets: six, ballots: { 1: 3, 2: 3, 3: 5, 4: 5, 5: 3, 6: 5 } });
  assert.deepEqual(pk.leaders, [3, 5]);
  assert.deepEqual(pk.nextVoters, [1, 2, 4, 6]);
  const five = [1, 2, 3, 4, 5];
  for (const third of [...five, null]) for (const fifth of [...five, null]) {
    const ballots = { 1: 5, 2: 5, 3: third, 4: 5, 5: fifth };
    assert.equal(resolveBallot({ alive: five, targets: five, ballots }).exile, 5);
  }
  const three = [2, 5, 8];
  for (const fifth of [...three, null]) {
    const ballots = { 2: 5, 5: fifth, 8: 5 };
    assert.equal(resolveBallot({ alive: three, targets: three, ballots }).exile, 5);
  }
});
