import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, readWindow, versions, twelveVersions } from '../core/engine.mjs';
import { teamWindow } from '../training/team_rows.mjs';

const alive = [1, 2, 3, 4, 5, 6];
const say = (seat, text, extra) => ({ type: 'speech', day: 2, round: 1, seat, text, ...extra });
const events = alive.map(seat => say(seat, '听大家说。'));
const ballot = { day: 2, selfSeat: 1, role: 'VILLAGER', phase: 'day', round: 1, pk: false,
  alive, sheriffSeat: null, options: [{ actionType: 'DAY_VOTE', targets: alive }], limits: { voteReason: 120 },
  privateInfo: { teammates: [], checks: [] }, events };
const append = (v, ...extra) => ({ ...v, events: [...v.events, ...extra] });

for (const [size, counts, methods] of [[8, standardEight, versions], [12, standardTwelve, twelveVersions]]) {
  const view = { ...ballot, counts };
  test(size + ' 席夜间普通发言不进入分类、决策和离线狼队先验，保留已公布的晨间遗言', () => {
    const words = say(7, '我的遗言。', { day: 1, phase: 'night', lastWord: true });
    const base = { ...view, events: [words, ...events] };
    const hidden = [1, 2].map(day => say(2, '合成夜聊。我是预言家。我投5号。', { day, phase: 'night' }));
    const input = append(base, ...hidden);
    const received = [];
    const run = createDecider({ ...methods, semanticVersion: 'synthetic', classify: row => {
      received.push(row.text);
      return [];
    } });
    run(input);
    assert.deepEqual(received, base.events.map(e => e.text));
    assert.deepEqual(decide(input), decide(base));
    assert.deepEqual(teamWindow(input, () => [1, 2]), teamWindow(base, () => [1, 2]));
  });

  test(size + ' 席普通 PK 保留首投、公开自辩及已知进度，排除投后记录和后续死亡', () => {
    const first = { type: 'vote', day: 2, seat: 4, target: 3, round: 1 };
    const pool = [2, 3];
    const pk = { ...view, round: 2, pk: true, pkSeats: pool, options: [{ actionType: 'DAY_VOTE', targets: pool }],
      events: [...events, first, { type: 'exileRunoff', day: 2, round: 2, seats: pool },
        say(2, '我反对。', { round: 2 }), { ...first, seat: 5, round: 2 }] };
    const extra = [{ ...first, round: 2, afterVote: true },
      { type: 'missedVote', day: 2, round: 2, seat: 6, afterVote: true }, say(3, '我投2号。', { round: 2, afterVote: true }),
      { type: 'death', day: 2, seat: 3, cause: 'exile' }];
    for (const base of [pk, { ...pk, selfSeat: 3, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
      limits: { speech: 120 } }]) {
      const changed = append(base, ...extra);
      assert.deepEqual(readWindow(changed).view.events, pk.events);
      assert.deepEqual(decide(changed), decide(base));
    }
  });
}

test('白狼王自爆链中的翻牌不能提前影响其他席的普通首投，次日保留已知记录', () => {
  const base = { ...ballot, counts: standardTwelve };
  const king = { type: 'reveal', day: 2, seat: 4, role: 'WHITE_WOLF_KING' };
  const chain = [king, { type: 'death', day: 2, seat: 4, cause: 'selfDestruct' },
    { type: 'death', day: 2, seat: 6, cause: 'explode' }];
  for (const extra of [[{ ...king, afterVote: true }], chain]) {
    const changed = append(base, ...extra);
    assert.deepEqual(readWindow(changed).view.events, events);
    assert.deepEqual(decide(changed), decide(base));
    assert.deepEqual(teamWindow(changed, () => [1, 2]), teamWindow(base, () => [1, 2]));
  }
  const next = { ...base, day: 3, events: chain, alive: [1, 2, 3, 5] };
  assert.deepEqual(readWindow(next).view.events, chain);
});
