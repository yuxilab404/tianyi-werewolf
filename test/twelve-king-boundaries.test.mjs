import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve } from '../core/board.mjs';
import { decide, readWindow } from '../core/engine.mjs';

function king(merged = false, pk = false) {
  return {
    counts: standardTwelve, day: 4, phase: 'day', selfSeat: 12, role: 'WHITE_WOLF_KING',
    alive: [1, 9, 10, 11, 12], round: pk ? 2 : 1, pk, pkSeats: pk ? [10, 12] : [],
    privateInfo: { teammates: [1, 4, 7], checks: [] }, limits: { speech: 120 },
    options: [
      { actionType: merged ? 'DAY_SPEAK' : 'WOLF_KING_PASS', targets: [] },
      { actionType: 'WOLF_KING_EXPLODE', targets: [1, 9, 10, 11] },
    ],
    ...(!merged && { windowKey: 'day-1' }),
    events: [{ type: 'speech', day: 4, round: 1, seat: 9, text: '我投10号。' }],
  };
}

const first = { type: 'vote', seat: 9, day: 4, round: 1, target: 10 };
const gone = (seat, cause) => ({ type: 'death', day: 4, seat, cause });
const later = [
  { type: 'vote', seat: 1, day: 4, round: 2, target: 12 },
  { type: 'missedVote', seat: 9, day: 4, round: 2 },
  { type: 'noExile', day: 4, reason: 'tie' },
  { type: 'speech', day: 4, seat: 10, phase: 'day', lastWord: true, text: '我是平民。' },
  { type: 'reveal', day: 4, seat: 9, role: 'HUNTER' },
  { type: 'hunterResult', day: 4, seat: 9, outcome: 'shot', target: 1 },
  { type: 'reveal', day: 4, seat: 12, role: 'WHITE_WOLF_KING' },
  gone(9, 'exile'), gone(1, 'shot'), gone(12, 'selfDestruct'), gone(10, 'explode'),
];

for (const merged of [false, true]) {
  const label = merged ? '本人发言' : '独立询问';
  test('白狼王普通白天' + label + '不读首投、票后发言及后续死亡链', () => {
    const base = king(merged);
    const extra = [first, { type: 'exileRunoff', day: 4, seats: [10, 12] },
      { type: 'speech', day: 4, seat: 11, round: 1, afterVote: true, text: '我改投12号。' }, ...later];
    const replay = { ...base, events: [...base.events, ...extra] };
    assert.deepEqual(readWindow(replay).view.events, base.events);
    assert.deepEqual(decide(replay), decide(base));
  });

  test('白狼王放逐 PK ' + label + '保留首投及已发自辩，屏蔽复投和后续死亡链', () => {
    const base = king(merged, true);
    base.events.push(first, { type: 'exileRunoff', day: 4, seats: [10, 12] },
      { type: 'speech', day: 4, seat: 10, round: 2, text: '我反对放逐我。' });
    const replay = { ...base, events: [...base.events, ...later] };
    assert.deepEqual(readWindow(replay).view.events, base.events);
    assert.deepEqual(decide(replay), decide(base));
  });
}

test('独立询问仍能看见晨间猎人翻牌、枪口和首夜遗言', () => {
  const input = king();
  const events = [gone(2, 'night'), { type: 'reveal', seat: 2, role: 'HUNTER' },
    { type: 'hunterResult', seat: 2, outcome: 'shot', target: 3 }, gone(3, 'shot'),
    { type: 'speech', seat: 3, phase: 'night', lastWord: true, text: '我没有更多线索。' }]
    .map(e => ({ ...e, day: 1 }));
  assert.deepEqual(readWindow({ ...input, day: 1, events }).view.events, events);
});

test('直接回放不能让已经出局的白狼王自爆，即使余下一狼两好人', () => {
  const input = king();
  input.events = [];
  input.options[1].targets = [1, 10, 11];
  assert.throws(() => decide({ ...input, alive: [1, 10, 11] }), /本席已出局/);
  const { action } = decide({ ...input, alive: [1, 10, 11, 12] });
  assert.equal(action.actionType, 'WOLF_KING_EXPLODE');
  assert.ok([10, 11].includes(action.actionData.targetSeat));
});

test('警上独立询问不提前知道夜死和当选人，警选 PK 只恢复警选首投', () => {
  const input = { ...king(), alive: Array.from({ length: 12 }, (_, i) => i + 1), day: 1, windowKey: 'sheriff-1' };
  const line = { type: 'speech', seat: 9, day: 1, round: 1, sheriff: true, text: '请听完再投。' };
  const vote = { type: 'sheriffVote', seat: 10, day: 1, round: 1, target: 9 };
  const events = [line, vote, { ...vote, round: 2 }, { type: 'sheriffResult', day: 1, seat: 9 },
    { type: 'death', cause: 'night', day: 1, seat: 10 }];
  assert.deepEqual(readWindow({ ...input, events }).view.events, [line]);
  const runoff = { ...input, sheriffPk: true, round: 2, windowKey: 'sheriff-0', events };
  assert.deepEqual(readWindow(runoff).view.events, [line, vote]);
});
