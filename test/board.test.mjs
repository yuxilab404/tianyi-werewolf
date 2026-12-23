import test from 'node:test';
import assert from 'node:assert/strict';
import { speechKey, speechTokens } from '../core/seat-text.mjs';
import { readTable } from '../core/evidence.mjs';
import { decide } from '../core/engine.mjs';
import { rankCandidates } from '../core/candidates.mjs';
import { scorePoints } from '../evaluation/scoring.mjs';
import { compareRecords } from '../evaluation/compare.mjs';
import { selectReport } from '../core/disclosure.mjs';

const counts = { WOLF: 4, VILLAGER: 4, SEER: 1, WITCH: 1, HUNTER: 1, GUARD: 1 };
const view = { selfSeat: 9, day: 2, round: 1, counts, alive: [9, 10, 11, 12] };
const talk = (seat, text) => ({ day: 2, round: 1, type: 'speech', seat, text });

test('多位席号按整体与本局人数核对，保留原文位置', () => {
  const text = '💬 １０号，十一号，十 二号。第120天、112号、09号、十三号、二十一号';
  const words = speechTokens(text, 12).filter(x => x.target);
  assert.deepEqual(words.map(w => w.target), [10, 11, 12]);
  assert.deepEqual(words.map(w => text.slice(w.start, w.end)), ['１０', '十一', '十 二']);
  assert.deepEqual(speechTokens(text, 8).filter(w => w.target), []);
});

test('从本局角色数识别席位，存活名单不能缩小开局人数', () => {
  const events = [talk(10, '我投１１号。'), talk(11, '十号说“我投十一号”。我验十二号是好人。'),
    talk(12, '我倾向投10号。')];
  const result = readTable({ ...view, events });
  assert.deepEqual(result.announced, { 10: 11 });
  assert.deepEqual(result.tentative, { 12: 10 });
  assert(result.statements.some(s => s.mode === 'reported' && s.actor === 10 && s.target === 11));
  assert(result.signals.some(s => s.kind === 'checkGood' && s.actor === 11 && s.target === 12));
  const invalid = ['我投12号', '我投十一号', '我投９号', '我投18号', '我投010号'];
  for (const text of invalid) {
    assert.deepEqual(readTable({ events: [talk(4, text)], day: 2 }).announced, {}, text);
  }
  const result12 = readTable({ ...view, events: [talk(10, '我投十三号。'), talk(11, '我投121号。')] });
  assert.deepEqual(result12.announced, {});
});

test('多位目标不会在同分排序时折回，披露只允许本板型内的席号', () => {
  const items = [1, 9].map(target => ({ target, score: 1, actionType: 'DAY_VOTE' }));
  const sorted = list => rankCandidates(list, { ...view, selfSeat: 8, day: 1 })[0].target;
  assert.equal(sorted(items), 9);
  assert.equal(sorted(items.toReversed()), 9);
  const wolf = { day: 1, seat: 12, wolf: true };
  const result = selectReport({ ...view, role: 'SEER' }, { actionType: 'DAY_SPEAK' }, [wolf]);
  assert.deepEqual(result, wolf);
});

test('十二人语义样例不能进入八人策略或借八人票型结算', () => {
  assert.throws(() => decide({ ...view, role: 'VILLAGER', events: [],
    privateInfo: {}, options: [{ actionType: 'DAY_VOTE', targets: view.alive }] }), /八人局/);
});

test('按板型评估两位座号的行为和身份，同一份对照不混入其他板型', () => {
  const turn = { ...view, role: 'VILLAGER', events: [], privateInfo: { checks: [], teammates: [] },
    phase: 'day', options: [{ actionType: 'DAY_VOTE', targets: view.alive }] };
  const replay = { action: { actionType: 'DAY_VOTE', actionData: { targetSeat: 10 } },
    audit: { votePredictions: { 11: 12 }, wolfProbabilities: { 10: .9, 11: .2 } } };
  const labels = { roles: { 10: 'WOLF', 11: 'GUARD' }, votes: [{ day: 2, round: 1, seat: 11, target: 12 }] };
  const result = scorePoints([{ view: turn, replay }], labels);
  assert.equal(result.votes.hits, 1);
  assert.equal(result.roles.eligible, 11);
  assert.equal(result.roles.hits, 2);
  const rows = [{ kind: 'turn', session: 'a', type: 'turn', view: turn, ...replay, at: 1 },
    { kind: 'settle', type: 'settlement', session: 'a', gameId: 'example', audit: labels }];
  assert.deepEqual(compareRecords(rows, { decideFn: () => replay }).all.current, result);
  const eight = { ...turn, counts: { WOLF: 2, VILLAGER: 3, SEER: 1, WITCH: 1, HUNTER: 1 } };
  assert.throws(() => compareRecords([...rows, { ...rows[0], session: 'b', view: eight }],
    { decideFn: () => replay }), /MIXED_BOARDS/);
});

test('跨行席号分开，训练去重和规则提取共用同一边界', () => {
  const compact = '我投12号说投10号';
  assert.equal(speechKey('a\u030a相信10号', 12), speechKey('å相信10号', 12));
  assert.equal(speechKey(compact, 12), speechKey('我投１ ２号说投10号', 12));
  for (const gap of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const text = '我投1' + gap + '2号说投10号';
    const seats = speechTokens(text, 12).filter(s => s.target);
    assert.deepEqual(seats.map(s => text.slice(s.start, s.end)), ['1', '2', '10']);
    assert.notEqual(speechKey(text, 12), speechKey(compact, 12));
    const table = readTable({ ...view, events: [talk(11, text)] });
    assert.equal(table.announced[11], 1);
    assert(table.statements.some(s => s.actor === 2 && s.mode === 'reported' && s.target === 10));
  }
});

test('守卫声明只在十二席语义范围内识别，转述和否认不等于本人声明', () => {
  const events = [talk(10, '我是守卫。'), talk(11, '10号说自己是守卫。'), talk(12, '我不是守卫。')];
  const table = readTable({ ...view, events });
  assert.deepEqual(table.claims, { 10: 'GUARD' });
  const single = readTable({ day: 2, round: 1, selfSeat: 3, events: [talk(4, '我是守卫。')] });
  assert.deepEqual(single.claims, {});
});
