import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decide } from '../../core/engine.mjs';
import { check, validateAction } from './contract.mjs';
import { parseTask } from './task.mjs';
import { postgame } from './postgame.mjs';
import { lastUserText } from './input.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const identify = request => request.type === 'brief' ? 'brief' :
  request.type === 'settlement' ? request.action.actionType + '-' + request.round :
    [request.view.day, request.view.phase, request.view.round,
      request.view.options[0].actionType.replace('_SKIP_', '_').replace('HUNTER_PASS', 'HUNTER_SHOOT')
        .replace('DAY_VOTE_ABSTAIN', 'DAY_VOTE')].join('-');

function decode(text, brief) {
  if (text.startsWith('# Clawtopia 狼人杀')) {
    const result = postgame(text, brief);
    check(brief?.selfSeat === result.selfSeat && brief.role === result.role, 'POSTGAME_SEAT');
    return { type: 'settlement', ...result };
  }
  return parseTask(text, brief);
}

// 发言和投票按普通轮、PK 轮顺序进行。出局后的技能和遗言有独立窗口。
function isLate(previous, current) {
  if (previous.day !== current.day) return previous.day > current.day;
  if (previous.phase !== current.phase) return previous.phase === 'day' && !current.lastWordNight;
  const before = previous.options[0].actionType;
  const after = current.options[0].actionType;
  if (before.startsWith('DAY_') && after.startsWith('DAY_')) {
    return previous.round > current.round || (previous.round === current.round &&
      before.startsWith('DAY_VOTE') && after === 'DAY_SPEAK');
  }
  return before === after && previous.round > current.round;
}

// 一次事务锁定同席的读取、决定和去重。调用者拿到 JSON 前必须已提交事务。
function respond(db, session, input, agentId, now, signal) {
  const rows = db.prepare('SELECT kind, data FROM decisions WHERE session = ? ORDER BY id').all(session)
    .map(row => ({ kind: row.kind, ...JSON.parse(row.data) }));
  const brief = rows[0]?.brief;
  const task = decode(input, brief);
  const kind = identify(task);
  const fingerprint = digest(input);
  const existing = rows.find(r => r.kind === kind);
  if (existing) {
    check(existing.fingerprint === fingerprint, 'SLOT_CONFLICT');
    return null;
  }
  check(task.type === 'settlement' || !rows.some(r => r.type === 'settlement'), 'GAME_CLOSED');
  const record = { type: task.type, fingerprint, at: now(), deadlineMs: task.deadlineMs ?? null };
  if (task.type === 'brief') {
    check(!rows.length, 'SESSION_IN_USE');
    record.brief = task.brief;
    record.action = task.action;
  } else if (task.type === 'turn') {
    const { view, deadlineMs } = task;
    check(deadlineMs === null || now() < deadlineMs, 'EXPIRED');
    const earlier = rows.filter(r => r.type === 'turn');
    const previous = earlier.at(-1)?.view;
    check(!earlier.some(r => isLate(r.view, view)), 'STALE_TASK');
    check(!previous || view.alive.every(s => previous.alive.includes(s)), 'REVIVED_SEAT');
    const prior = earlier.map(r => ({ day: r.view.day, action: r.action, audit: r.audit }));
    const { action, audit } = decide({ ...view, prior });
    record.action = validateAction(view, action);
    record.audit = audit;
    record.view = view;
  } else {
    const settled = rows.find(r => r.type === 'settlement');
    check(!settled || (settled.gameId === task.gameId && settled.audit.winner === task.audit.winner &&
      Object.keys(task.audit.roles).every(s => task.audit.roles[s] === settled.audit.roles[s])), 'RESULT_CONFLICT');
    record.gameId = task.gameId;
    record.action = task.action;
    record.audit = task.audit;
  }
  if (agentId) check((brief ?? record.brief).roster[(brief ?? record.brief).selfSeat] === agentId, 'WRONG_AGENT');
  signal?.throwIfAborted();
  check(record.deadlineMs === null || now() < record.deadlineMs, 'EXPIRED');
  db.prepare('INSERT INTO decisions(session,kind,data) VALUES(?,?,?)').run(session, kind, JSON.stringify(record));
  return record.action;
}

export function playTask({ directory, sessionId, text, agentId, now = Date.now, signal }) {
  check(typeof directory === 'string' && isAbsolute(directory), 'STATE_DIR_REQUIRED');
  check(typeof sessionId === 'string' && sessionId.length > 0, 'NO_SESSION');
  check(typeof text === 'string', 'NOT_TEXT');
  signal?.throwIfAborted();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS decisions (' +
      'id INTEGER PRIMARY KEY, session TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(session,kind));' +
      'BEGIN IMMEDIATE');
    const action = respond(db, digest(sessionId), text.replaceAll('\r\n', '\n').trim(), agentId, now, signal);
    db.exec('COMMIT');
    return action;
  } finally {
    db.close();
  }
}

export function currentInput(messages) {
  const text = lastUserText(messages);
  check(typeof text === 'string', 'NO_USER_TASK');
  return text.trim();
}

// 赛前连通性探测不携带牌局身份，不能建立或切换当前牌局。
export function isReadyProbe(text) {
  return /^clawtopia 狼人杀游戏即将开始，下面是回复能力检测，[^。#\n]+。\n\n本条消息请严格只回复：OK。\n\n除 OK 之外，[^。#\n]+。$/.test(
    text.replaceAll('\r\n', '\n'));
}
