import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/engine.mjs';
import { standardTwelve, seatsFor } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
const say = (seat, text) => ({ type: 'speech', day: 1, round: 1, text, seat });
function view(sheriffSeat = null) {
  const order = [1, 3, 2, 11, 4, 5, 6, 7, 8, 9, 10, 12];
  return { counts: standardTwelve, alive: seatsFor(standardTwelve),
    day: 1, round: 1, phase: 'day', pk: false, selfSeat: 2, role: 'VILLAGER', sheriffSeat,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 240 }, privateInfo: {},
    events: [say(1, '我还没定票。'), say(3, '我是预言家。5号查杀。')],
    speaking: { day: 1, round: 1, channel: 'day', source: 'board', complete: true,
      order, spoken: order.slice(0, 2), pending: order.slice(2) } };
}

test('本轮确有后续发言才说听完再定，仍然保留本席倾向', () => {
  const v = view();
  const { action, audit } = decide(v);
  assert.match(action.speech, /我倾向投5号，听完再定/);
  assert.equal(audit.plan.committed, false);
  const table = readTable({ ...v, events: [...v.events, say(2, action.speech)] });
  assert.equal(table.tentative[2], 5);
  assert.equal(table.announced[2], undefined);
  const ordered = v.speaking.order.filter(s => s !== 2);
  const end = decide({ ...v, speaking: { ...v.speaking, order: [...ordered, 2], spoken: ordered, pending: [2] },
    events: ordered.map(s => v.events.find(e => e.seat === s) ?? say(s, '我还没定票。')) });
  assert.doesNotMatch(end.action.speech, /听完再定|【追问】/);
});
test('未知顺位不向后排追问，未公开和未来投票不改变当下话术', () => {
  const v = view();
  const noOrder = decide({ ...v, speaking: undefined });
  const wrong = decide({ ...v, speaking: { ...v.speaking, spoken: [3, 1] } });
  assert.deepEqual(wrong.action, noOrder.action);
  assert.doesNotMatch(wrong.action.speech, /听完再定|【追问】/);
  const withVotes = decide({ ...v, events: [...v.events, { ...say(9, '我投12号。'), private: true },
    { type: 'vote', seat: 11, target: 5, day: 1, round: 1 }, { ...say(12, '5号金水。'), day: 2 }] });
  assert.deepEqual(withVotes.action, decide(v).action);
});
