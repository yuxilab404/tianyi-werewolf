import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { playTask } from '../adapters/dsh/player.mjs';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const guard = { role: 'GUARD', selfSeat: 11 };
const hunter = { role: 'HUNTER', selfSeat: 11 };
const king = { role: 'WHITE_WOLF_KING', selfSeat: 11, teammates: [2, 5, 9] };
const correction = (text, brief) => [
  '【纠错重试】你的回复没有被系统接受，原因：参数格式错误',
  '请检查动作参数。', '', '## 【本局规则/策略/身份（恢复）】', brief, '## 【当前回合】', text,
].join('\n');
function session(t, person) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-twelve-window-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ text, directory, agentId: '4411', sessionId: 'synthetic-window' });
  const rows = () => {
    const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT data FROM decisions ORDER BY id').all().map(r => JSON.parse(r.data)); }
    finally { db.close(); }
  };
  send(opening(person));
  return { send, rows };
}

test('白狼王带走猎人后，平台可退回同窗重答，枪口不能选择刚刚自爆的人', t => {
  const { send, rows } = session(t, hunter);
  const history = '### 公开事件时间线\n- 第1天8号白狼王翻牌自爆，带走11号\n- 第1天11号公开身份为猎人';
  const shot = turn(hunter, '第1天猎人技能选择', { HUNTER_SHOOT: [8], HUNTER_PASS: [] },
    { history, board: '- 触发原因：你被白狼王自爆带走。' });
  const first = send(shot);
  assert.equal(first.actionType, 'HUNTER_PASS');
  const retry = correction(shot, opening(hunter));
  assert.deepEqual(send(retry), first);
  assert.equal(send(retry), null);
  assert.equal(send(shot), null);
  const ledger = rows();
  assert.equal(ledger.at(-1).supersedes, ledger[1].slot);
  assert.equal(ledger.at(-1).attempt, 2);
  assert.equal(ledger.at(-1).versions.strategyVersion, 'twelve-seat-v3');
});

const elected = '### 公开事件时间线\n- 第1天警长竞选报名：上警11号\n- 第1天警长竞选结果：11号当选警长';
const badge = turn(guard, '警徽处置', { SHERIFF_BADGE: [10, 12] }, {
  dead: [11], board: '- 可传徽候选：10号、12号。',
  history: elected + '\n### 公开死亡与放逐时间线\n- 第1天投票放逐：11号',
});

test('警徽没有任务日期，仍不能回到上一天已经死亡的历史', t => {
  const { send, rows } = session(t, guard);
  send(turn(guard, '第2夜守卫行动', { GUARD_PASS: [] }, { history: elected }));
  assert.throws(() => send(badge), /STALE_TASK/);
  assert.equal(rows().length, 2);
});

test('首夜遗言可以跟在警选后，但白天发言后不能回到当日晨间', t => {
  const words = turn(guard, '第1夜出局遗言', { LAST_WORD: [] }, {
    dead: [11], board: '- 当前发表遗言：11号。\n- 遗言阶段：首夜遗言。',
    history: '### 公开死亡与放逐时间线\n- 第1天公布死亡：11号',
  });
  const earlier = session(t, guard);
  earlier.send(turn(guard, '第1天警长竞选报名', { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] }));
  assert.equal(earlier.send(words).actionType, 'LAST_WORD');
  const later = session(t, guard);
  later.send(turn(guard, '第1天白天发言', { DAY_SPEAK: [] }));
  assert.throws(() => later.send(words), /STALE_TASK/);
});

test('同一发言进度不能同时生成白狼王独立询问和本人发言', t => {
  const speak = turn(king, '第1天白天发言', { DAY_SPEAK: [], WOLF_KING_EXPLODE: [1, 12] });
  const interrupt = turn(king, '第1天白狼王自爆判断窗口',
    { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [1, 12] }, {
      board: '- 此刻处于普通白天发言阶段，可以发动自爆。\n- 可带走目标：1号、12号。',
    });
  for (const [first, next] of [[speak, interrupt], [interrupt, speak]]) {
    const { send, rows } = session(t, king);
    assert.ok(send(first));
    assert.throws(() => send(next), /STALE_TASK/);
    assert.equal(rows().length, 2);
  }
});

test('独立询问后有新发言才轮到白狼王，随后可继续接收其他席位的自爆窗口', t => {
  const { send, rows } = session(t, king);
  const ask = history => turn(king, '第1天白狼王自爆判断窗口',
    { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [1, 12] },
    { history, board: '- 此刻处于普通白天发言阶段，可以发动自爆。\n- 可带走目标：1号、12号。' });
  assert.equal(send(ask('')).actionType, 'WOLF_KING_PASS');
  const history = '### 第1天白天公开发言原文\n- 第1天 4号公开发言原文：“我想先问清楚。”';
  const speak = turn(king, '第1天白天发言', { DAY_SPEAK: [], WOLF_KING_EXPLODE: [1, 12] }, { history });
  assert.equal(send(speak).actionType, 'DAY_SPEAK');
  assert.equal(send(speak), null);
  assert.throws(() => send(ask(history)), /STALE_TASK/);
  assert.equal(send(ask(history + '\n- 第1天 11号公开发言原文：“这轮再听一下。”')).actionType, 'WOLF_KING_PASS');
  assert.equal(rows().length, 4);
});

test('同一死亡窗口的警徽可纠错，身份恢复不能修改开局', t => {
  const { send, rows } = session(t, guard);
  send(turn(guard, '第1天警长归票定向', { SHERIFF_ORDER: [] }, { history: elected }));
  const first = send(badge);
  assert.equal(first.actionType, 'SHERIFF_BADGE');
  assert.throws(() => send(correction(badge, opening(hunter))), /RETRY_IDENTITY/);
  assert.deepEqual(send(correction(badge, opening(guard))), first);
  assert.equal(rows().at(-1).view.day, null);
  assert.equal(rows().at(-1).view.phase, null);
});

test('警长处置警徽时本局仍在继续，三席中已知一狼时不能把另外两人当成可能的狼', () => {
  const actionDataSchema = { properties: { destroyBadge: { type: 'boolean' } }, required: [] };
  const { audit, action } = decide({ selfSeat: 12, day: null, phase: null, role: 'SEER',
    counts: standardTwelve, alive: [1, 2, 3], events: [{ type: 'death', day: 5, cause: 'exile', seat: 12 }],
    options: [{ actionType: 'SHERIFF_BADGE', targets: [1, 2, 3], actionDataSchema }], limits: {},
    privateInfo: { checks: [{ day: 2, seat: 1, wolf: true }] } });
  assert.equal(audit.roleCertainty[2].wolf, false);
  assert.equal(audit.roleCertainty[3].wolf, false);
  assert.ok([2, 3].includes(action.actionData.targetSeat));
  assert.equal(audit.phaseConflict, false);
});

test('白狼王的独立询问绑定发言进度，警上与普通白天分开，乱序不能增加一次行动', t => {
  const { send, rows } = session(t, king);
  const question = (window, history) => turn(king, '第1天白狼王自爆判断窗口',
    { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [1, 12] },
    { board: '- 此刻处于' + window + '阶段，可以发动自爆。\n- 可带走目标：1号、12号。', history });
  const election = '### 公开事件时间线\n- 第1天警长竞选报名：上警4号、11号';
  const talk = '\n### 第1天警上公开发言原文\n- 第1天警上 4号公开发言原文：“先给出理由。”';
  const first = question('警上发言', election + talk);
  assert.equal(send(first).actionType, 'WOLF_KING_PASS');
  assert.equal(send(first), null);
  assert.throws(() => send(first.replace('先给出理由', '请给出理由')), /SLOT_CONFLICT/);
  assert.throws(() => send(question('警上发言', election)), /STALE_TASK/);
  const result = election + '\n- 第1天警长竞选退水：4号退水\n- 第1天警长竞选结果：11号当选警长';
  assert.equal(send(question('普通白天发言', result)).actionType, 'WOLF_KING_PASS');
  assert.deepEqual(rows().slice(1).map(r => r.view.windowKey), ['sheriff-1', 'day-0']);
});

test('竞选阶段不提前看死讯，竞选 PK 发言可延续身份，竞选票不能转为放逐票', () => {
  const speech = { type: 'speech', seat: 1, day: 1, round: 1, text: '我投11号。' };
  const events = [{ ...speech, sheriff: true }, { ...speech, sheriff: true, seat: 2, text: '我投12号。' },
    { ...speech, sheriff: true, seat: 3, text: '我是预言家。', round: 2 },
    { type: 'sheriffVote', seat: 9, target: 12, day: 1, round: 1 },
    { type: 'death', cause: 'night', day: 1, seat: 10 }, speech];
  const view = { events, counts: standardTwelve, selfSeat: 12, day: 1, phase: 'day', round: 1, alive: twelveSeats };
  const campaign = readTable({ ...view, options: [{ actionType: 'SHERIFF_SPEAK' }] });
  assert.deepEqual(campaign.events, events.slice(0, 2));
  assert.deepEqual(campaign.announced, {});
  const day = readTable({ ...view, options: [{ actionType: 'DAY_SPEAK' }] });
  assert.equal(day.claims[3], 'SEER');
  assert.deepEqual(day.announced, { 1: 11 });
  assert.deepEqual(day.ballots, []);
  assert.deepEqual(day.signals.filter(e => e.kind === 'vote').map(s => s.eventIndex), [5]);
});
