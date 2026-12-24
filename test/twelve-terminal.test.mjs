import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { playTask } from '../adapters/dsh/player.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { decide } from '../core/engine.mjs';
import { standardEight, twelveSeats } from '../core/board.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';
import * as eight from '../evaluation/tasks.mjs';

function session(t, brief) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-terminal-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ text, directory, sessionId: 'synthetic-terminal' });
  send(brief);
  return send;
}

const hunter = { selfSeat: 11, role: 'HUNTER' };
const shot = { HUNTER_SHOOT: [1, 2], HUNTER_PASS: [] };
const deadExcept = (...live) => twelveSeats.filter(s => !live.includes(s));
const death = '### 公开死亡与放逐时间线\n- 第5天投票放逐：11号';
const reveal = '- 第5天11号公开身份为猎人';
const hunt = extra => turn(hunter, '第5天猎人技能选择', shot, extra);

test('放逐后只剩两人，保留推理诊断但不交枪。名单更正后仍能正常回应同一窗口', t => {
  const start = opening(hunter);
  const send = session(t, start);
  const ask = dead => hunt({ dead, board: '- 触发原因：你被白天投票放逐。',
    history: [death, '### 公开事件时间线', reveal, '### 第5天白天公开发言原文',
      '- 第5天 1号公开发言原文：“我是预言家，2号查杀。”', '- 第5天 2号公开发言原文：“我是平民。”'].join('\n') });
  const impossible = ask(deadExcept(1, 2));
  const diagnose = text => decide(parseTask(text, parseTask(start).brief).view);
  const { audit } = diagnose(impossible);
  assert.equal(audit.phaseConflict, true);
  assert.ok(audit.worlds > 0);
  assert.throws(() => send(impossible), /PHASE_CONFLICT/);

  const possible = ask(deadExcept(1, 2, 3));
  const valid = diagnose(possible);
  assert.equal(valid.audit.phaseConflict, false);
  assert.ok(valid.audit.excludedByPhase > 0);
  assert.deepEqual(send(possible), valid.action);
  assert.equal(send(possible), null);
});

test('晨间死讯与自爆带走猎人均按结算后的在场名单核对，不能补交空枪', t => {
  const send = session(t, opening(hunter));
  const dawn = hunt({ dead: deadExcept(1, 2), board: '- 触发原因：你已在夜间出局。',
    history: [death.replace('投票放逐', '公布死亡'), '### 公开事件时间线', reveal].join('\n') });
  assert.throws(() => send(dawn), /PHASE_CONFLICT/);
  const explosion = hunt({ dead: deadExcept(1, 2, 8, 11), board: '- 触发原因：你被白狼王自爆带走。',
    history: ['### 公开事件时间线', '- 第5天8号白狼王翻牌自爆，带走11号', reveal].join('\n') });
  const { view } = parseTask(explosion, parseTask(opening(hunter)).brief);
  assert.deepEqual(view.reportedAlive, [1, 2, 8, 11]);
  assert.deepEqual(view.alive, [1, 2]);
  assert.throws(() => send(explosion), /PHASE_CONFLICT/);
});

test('三人中已验两狼，余下一席无法同时为神和民。只验一狼时仍可传徽', t => {
  const seer = { selfSeat: 11, role: 'SEER' };
  const send = session(t, opening(seer));
  const hidden = '- 你此前的记录：第1夜查验1号为狼人；第2夜查验2号为狼人。';
  const dead = deadExcept(1, 2, 3);
  assert.throws(() => send(turn(seer, '第5天白天出局遗言', { LAST_WORD: [] },
    { dead, hidden, history: death, board: '- 当前发表遗言：11号。' })), /PHASE_CONFLICT/);
  const badge = turn(seer, '警徽处置', { SHERIFF_BADGE: [1, 2, 3] }, { dead, hidden,
    history: ['### 公开事件时间线', '- 第1天警长竞选报名：上警11号', '- 第1天警长竞选结果：11号当选警长',
      death].join('\n') });
  assert.throws(() => send(badge), /PHASE_CONFLICT/);
  assert.equal(send(badge.replace('；第2夜查验2号为狼人', '')).actionType, 'SHERIFF_BADGE');
});

test('夜间女巫询毒时三人在场，已知刀口仍不提前扣人', t => {
  const witch = { selfSeat: 11, role: 'WITCH' };
  const send = session(t, opening(witch));
  const action = send(turn(witch, '第5夜女巫行动', { WITCH_POISON: [1, 2], WITCH_SKIP_POISON: [] },
    { dead: deadExcept(1, 2, 11), hidden: '- 狼刀目标是1号。' }));
  assert.ok(['WITCH_POISON', 'WITCH_SKIP_POISON'].includes(action.actionType));
});

test('八人旧版猎人窗口保留既有阶段诊断与交卷行为', t => {
  const view = { selfSeat: 8, role: 'HUNTER', counts: standardEight, day: 3, alive: [1, 2],
    privateInfo: { checks: [], teammates: [] }, events: [], limits: {},
    options: [{ actionType: 'HUNTER_PASS', targets: [] }] };
  const start = eight.opening(view);
  const text = eight.turn(view);
  const send = session(t, start);
  assert.equal(decide(parseTask(text, parseTask(start).brief).view).audit.phaseConflict, true);
  assert.equal(send(text).actionType, 'HUNTER_PASS');
});
