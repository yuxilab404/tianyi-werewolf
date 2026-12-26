import test from 'node:test';
import assert from 'node:assert/strict';
import { listenerPrefix } from '../evaluation/listener-prefix.mjs';

const event = (seat, text) => ({ day: 2, type: 'speech', round: 1, seat, text });
const sample = () => ({
  day: 2, actor: 4, alive: [4, 5, 6, 2, 1],
  spoken: [event(1, '我投4号。'), event(2, '我也投4号。')],
});

function mock(log, size = 8) {
  return Object.assign(rows => {
    log.push(rows);
    const p = Object.fromEntries(rows.map(({ seat }, i) => [seat, i === rows.length - 1 ? 1 : 0]));
    return Object.fromEntries(rows.map(({ seat }) => [seat, p]));
  }, { boardSize: size });
}

test('已说过话的人仍可投，末位发言前没有更后位的答话者', () => {
  const data = sample();
  const log = [];
  const scores = listenerPrefix(data, mock(log));
  assert.deepEqual(scores.map(x => x.seat), [1, 2]);
  assert.equal(scores[0].targets[5], 0.5);
  assert.equal(scores[0].targets[6], 0.5);
  assert.equal(scores[0].maxOrderGap, 1);
  assert.deepEqual(log.map(t => t.map(x => x.seat)), [[1, 2, 4, 5, 6], [1, 2, 4, 6, 5]]);
  for (const calls of log) assert.deepEqual(calls.slice(2).map(x => x.text), [null, null, null]);
  const tail = [];
  listenerPrefix({ ...data, alive: [4, 1, 2] }, mock(tail, 12));
  assert.equal(tail.length, 1);
  assert.equal(tail[0][2].text, null);
});

test('开口前无已发言者或只有缺席记录，拒绝虚构已表态的听众', () => {
  const log = [];
  const estimate = mock(log);
  for (const spoken of [[], [event(1, '系统超时未发言。')], [{ ...event(2), type: 'missedSpeech' }]]) {
    assert.deepEqual(listenerPrefix({ ...sample(), spoken }, estimate), []);
  }
  assert.equal(log.length, 0);
});

test('无关字段、后续发言、实票或结算改动不应进入估计器', () => {
  const data = sample();
  const a = [], b = [];
  listenerPrefix(data, mock(a));
  listenerPrefix({ ...data, alive: data.alive.toReversed(), future: [event(4, '我投6号。')],
    ballots: { 1: 6, 2: 4 }, role: 'WOLF', spoken: data.spoken.map(e => ({ ...e, label: 6 })) }, mock(b));
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a[0][0]).sort(), ['seat', 'text']);
});

test('拒绝私密、错轮、当日本人发言、重复发言及夹带票型', () => {
  const data = sample();
  const estimate = mock([]);
  for (const update of [{ private: true }, { phase: 'night' }, { day: 3 }, { round: 2 },
    { lastWord: true }, { afterVote: true }, { sheriff: true }, { seat: 4 }, { seat: 2 },
    { type: 'vote', target: 2 }, { type: 'missedVote' }]) {
    assert.throws(() => listenerPrefix({ ...data, spoken: [{ ...data.spoken[0], ...update }, data.spoken[1]] }, estimate));
  }
  assert.throws(() => listenerPrefix({ ...data, alive: [1, 2, 4, 4] }, estimate));
});

test('模型须给出归一且有限的目标分布', () => {
  for (const mass of [0, -1, NaN, 2]) {
    const estimate = Object.assign(() => ({ 1: { 1: mass, 2: 0, 4: 0, 5: 0, 6: 0 } }), { boardSize: 8 });
    assert.throws(() => listenerPrefix(sample(), estimate), /分布/);
  }
});
