import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { decide, readWindow } from '../core/engine.mjs';

const death = (seat, cause) => ({ type: 'death', day: 1, seat, cause, phase: cause === 'night' ? 'night' : 'day' });
const reveal = (seat, role = 'HUNTER') => ({ type: 'reveal', day: 1, seat, role });
const shot = (seat, target) => [{ type: 'hunterResult', day: 1, seat, target, outcome: 'shot' }, death(target, 'shot')];
const words = (seat, phase = 'night') => ({ type: 'speech', day: 1, seat, lastWord: true, phase, text: '我还没想好。' });
const badge = (seat, target) => ({ type: 'sheriffBadge', day: 1, seat, target });
const explosion = [reveal(7, 'WHITE_WOLF_KING'), death(7, 'selfDestruct'), death(10, 'explode')];
const swallowed = { type: 'sheriffResult', day: 1, seat: null, reason: 'EXPLODE_SWALLOWED' };
const order = { type: 'sheriffOrder', day: 1, seat: 7, direction: 'LEFT' };
const claim = { type: 'speech', day: 1, seat: 11, round: 1, text: '我是预言家。第1夜我验了7号，是好人。' };

function window(actionType, selfSeat, events) {
  const alive = twelveSeats.filter(s => !events.some(e => e.type === 'death' && e.seat === s));
  const input = { counts: standardTwelve, day: 1, phase: 'day', round: 1, selfSeat, role: 'VILLAGER',
    events, alive, sheriffSeat: null, privateInfo: { checks: [], teammates: [] }, limits: {} };
  if (actionType === 'HUNTER_SHOOT') return { ...input, role: 'HUNTER',
    options: [{ actionType, targets: alive }, { actionType: 'HUNTER_PASS', targets: [] }] };
  if (actionType === 'LAST_WORD') return { ...input, phase: 'night', lastWordNight: true,
    limits: { speech: 120 }, options: [{ actionType, targets: [] }] };
  const actionDataSchema = { properties: { destroyBadge: { type: 'boolean' } }, required: [] };
  return { ...input, day: null, phase: null, sheriffSeat: selfSeat, options: [{ actionType, targets: alive, actionDataSchema }] };
}

function unchanged(input, ...later) {
  const replay = { ...input, events: [...input.events, ...later] };
  assert.deepEqual(readWindow(replay).view.events, input.events);
  assert.deepEqual(decide(replay), decide(input));
}

test('晨枪不读白天王翻牌或自爆链，保留先于夜死公布的警选自爆', () => {
  const morning = [death(1, 'night'), reveal(1)];
  const input = window('HUNTER_SHOOT', 1, morning);
  unchanged(input, explosion[0]);
  unchanged(input, ...explosion);
  unchanged(window('HUNTER_SHOOT', 1, [...explosion, swallowed, ...morning]), ...shot(1, 5));
});

test('警选自爆带走猎人，询枪时可见自爆链，尚未宣布吞徽和夜死', () => {
  const input = window('HUNTER_SHOOT', 10, [...explosion, reveal(10)]);
  unchanged(input, ...shot(10, 5), swallowed, { type: 'peacefulNight', day: 1 });
});

test('首夜遗言保留同批死讯、晨枪及先发遗言，隔离本人遗言、交徽与日间自爆', () => {
  const input = window('LAST_WORD', 3, [death(3, 'night'), death(5, 'night'), reveal(5), ...shot(5, 4), words(5)]);
  unchanged(input, ...explosion);
  unchanged(input, words(3), words(4), badge(3, 7), order, claim, ...explosion);
});

test('无日期晨间传徽不读交接结果、定向及后续报验，缺交接行时也不能改判', () => {
  const input = window('SHERIFF_BADGE', 1, [{ type: 'sheriffResult', day: 1, seat: 1 }, death(1, 'night')]);
  unchanged(input, badge(1, 7), order, claim);
  unchanged(input, claim);
  unchanged(input, ...explosion, badge(7, 11));
});

test('夜死或晨枪带走的警长保留同批枪口、其他死者与全部首夜遗言', () => {
  for (const seat of [1, 4]) {
    const input = window('SHERIFF_BADGE', seat, [{ type: 'sheriffResult', day: 1, seat },
      death(1, 'night'), death(5, 'night'), reveal(5), ...shot(5, 4), words(5), words(1), words(4)]);
    unchanged(input, badge(seat, 7), order, claim, ...explosion);
    unchanged(input, death(9, 'exile'), words(9, 'day'));
  }
});

test('同日第二次传徽保留第一次交接、白天发言和放逐复投、枪杀及遗言', () => {
  const input = window('SHERIFF_BADGE', 7, [{ type: 'sheriffResult', day: 1, seat: 1 },
    death(1, 'night'), words(1), badge(1, 7), order, claim, { type: 'vote', day: 1, round: 2, seat: 2, target: 5 },
    death(5, 'exile'), reveal(5), ...shot(5, 7), words(5, 'day'), words(7, 'day')]);
  unchanged(input, badge(7, 11), { ...claim, day: 2 });
});

test('节选中的私有标记不截断公开事实，也不能给日间遗言、翻牌补出晨间死讯', () => {
  const input = window('SHERIFF_BADGE', 1, [death(1, 'night'), death(5, 'night'), reveal(5), ...shot(5, 4),
    words(5), words(1), words(4)]);
  const hidden = { ...badge(1, 2), private: true };
  const replay = { ...input, events: [input.events[0], hidden, ...input.events.slice(1)] };
  assert.deepEqual(readWindow(replay).view.events, input.events);
  const brief = window('SHERIFF_BADGE', 1, [death(1, 'night')]);
  unchanged(brief, { ...death(9, 'exile'), hidden: true }, words(9, 'day'));
  unchanged(brief, reveal(8));
});
