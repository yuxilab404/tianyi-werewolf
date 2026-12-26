import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { readCorrection, retryTask } from './retry.mjs';
import { rules } from './local-model.mjs';
import { check, validateAction } from './contract.mjs';
import { parseTask, queuedDeadline } from './task.mjs';
import { advancesWindow, windowSpeeches } from './twelve-task.mjs';
import { postgame } from './postgame.mjs';
import { lastUserText } from './input.mjs';
import { isTwelve, isWolf } from '../../core/board.mjs';

// 同一次报名、用药或开枪，即使可选动作顺序有变，也仍然是同一个窗口。
function actionWindow(view) {
  const names = view.options.map(o => o.actionType);
  if (names.includes('SHERIFF_SPEAK')) return 'SHERIFF_SPEAK';
  if (names.includes('DAY_SPEAK')) return 'DAY_SPEAK';
  return names[0].replace('_SKIP_', '_').replace('DAY_VOTE_ABSTAIN', 'DAY_VOTE')
    .replace('SHERIFF_DECLINE', 'SHERIFF_JOIN').replace('GUARD_PASS', 'GUARD_ACT')
    .replace(/^WOLF_KING_.+$/, 'WOLF_KING');
}

const digest = value => createHash('sha256').update(value).digest('hex');
function identify(request) {
  if (request.type === 'brief') return 'brief';
  if (request.type === 'settlement') return request.action.actionType + '-' + request.round;
  const { day, phase, round, windowKey } = request.view;
  const name = actionWindow(request.view);
  // 本席只出局一次。天数和昼夜的描述不能重复开启猎人技能或遗言。
  if (name.startsWith('HUNTER_')) return 'hunter';
  if (name === 'LAST_WORD') return 'last-word';
  if (name === 'SHERIFF_BADGE') return 'sheriff-badge';
  return [day, phase, round, name, ...(windowKey ? [windowKey] : [])].join('-');
}

function decode(text, brief, previousView) {
  if (text.startsWith('# Clawtopia 狼人杀') || text.startsWith('【系统事实】\n')) {
    const result = postgame(text, brief);
    check(brief?.selfSeat === result.selfSeat && brief.role === result.role, 'POSTGAME_SEAT');
    return { type: 'settlement', ...result };
  }
  return parseTask(text, brief, previousView);
}

// DSH 的会话标识可能不透明。只有另一会话里同一牌手已经收到明确局号时才据此拦截。
function checkGame(db, session, brief, gameId) {
  if (!gameId) return;
  const prior = db.prepare(`
    SELECT 1 FROM decisions result
    JOIN decisions opening ON opening.session = result.session AND opening.kind = 'brief'
    WHERE result.session <> ? AND (result.kind GLOB 'POSTGAME_*' OR result.kind GLOB 'MVP_*')
      AND json_extract(result.data, '$.gameId') = ?
      AND json_extract(opening.data, '$.brief.roster."' || json_extract(opening.data, '$.brief.selfSeat') || '"') = ?
    LIMIT 1`).get(session, gameId, brief.roster[brief.selfSeat]);
  check(!prior, 'RESULT_CONFLICT');
}

// 复盘可以省略身份，不能反写局中证据。
function checkResult({ camps, roles, alive }, rows) {
  for (const { view } of rows) {
    if (!view) continue;
    // 局中已出局者不能在终局复活，最后一次见到仍在场的人可以随后出局。
    if (alive) check(alive.every(seat => view.alive.includes(seat)), 'RESULT_CONFLICT');
    for (const { seat, wolf } of view.privateInfo.checks) {
      check(!camps[seat] || (camps[seat] === 'WOLF') === wolf, 'RESULT_CONFLICT');
    }
    for (const e of view.events) {
      if (e.type !== 'hunterResult' && e.type !== 'reveal') continue;
      const role = e.type === 'reveal' ? e.role ?? 'HUNTER' : 'HUNTER';
      check((!roles[e.seat] || roles[e.seat] === role) &&
        (!camps[e.seat] || (camps[e.seat] === 'WOLF') === isWolf(role)), 'RESULT_CONFLICT');
    }
  }
}

// 白狼王在每次发言后可能收到相同标题的判断窗口。比较本轮已经公开的发言及顺序。
function twelveStage(view, name) {
  if (name === 'SHERIFF_JOIN') return [1];
  if (name === 'SHERIFF_ORDER') return [6];
  const sheriff = name.startsWith('SHERIFF_') || Boolean(view.windowKey?.startsWith('sheriff-'));
  const base = (sheriff ? 2 : 7) + (view.round === 2 ? 2 : 0);
  if (name === 'SHERIFF_VOTE' || name === 'DAY_VOTE') return [base + 1];
  if (name.endsWith('_SPEAK') || name === 'WOLF_KING') {
    return [base, windowSpeeches(view, sheriff)];
  }
}

// 身份已由本局开局绑定。警徽处置的标题不标日期，以明示的死亡日检查先后关系。
function lateExit(previous, current, before) {
  const deaths = current.events.filter(e => e.type === 'death');
  const own = deaths.find(e => e.seat === current.selfSeat);
  const day = own?.day ?? current.day;
  if (day == null || previous.day > day || before === 'SHERIFF_BADGE') return true;
  const prior = previous.events.find(e => e.type === 'death' && e.seat === previous.selfSeat);
  if (prior && (prior.day !== day || own && prior.cause !== own.cause)) return true;
  if (previous.day !== day) return false;
  const shooter = current.events.find(e => e.type === 'hunterResult' && e.target === current.selfSeat);
  const origin = own?.cause === 'shot' ? deaths.find(e => e.seat === shooter?.seat) : own;
  const dawn = origin?.cause === 'night' || current.lastWordNight;
  const duringElection = origin?.cause === 'explode' &&
    current.events.some(e => e.type === 'sheriffResult' && e.reason === 'EXPLODE_SWALLOWED');
  return (dawn || duringElection) && twelveStage(previous, before)?.[0] >= 6;
}

// 发言和投票按普通轮、PK 轮顺序进行。出局后的技能和遗言有独立窗口。
function isLate(previous, current) {
  const before = actionWindow(previous);
  const after = actionWindow(current);
  if (after === 'SHERIFF_BADGE') return lateExit(previous, current, before);
  if (before === 'SHERIFF_BADGE') return true;
  if (before === 'LAST_WORD') return after !== 'LAST_WORD';
  if (before.startsWith('HUNTER_')) return after !== 'LAST_WORD' || previous.day !== current.day;
  if (previous.day !== current.day) return previous.day > current.day;
  if (isTwelve(previous.counts)) {
    if (after === 'LAST_WORD' || after.startsWith('HUNTER_')) return lateExit(previous, current, before);
    const a = twelveStage(previous, before);
    const b = twelveStage(current, after);
    // 同阶段只接受在已核实的末尾新增发言。改写、补报旧发言或重复询问都不能再开窗口。
    if (a && b) {
      if (a[0] !== b[0]) return a[0] > b[0];
      return !a[1] || !advancesWindow(a[1], b[1]);
    }
  }
  if (previous.phase !== current.phase) return previous.phase === 'day';
  if (before.endsWith('_POISON') && after.endsWith('_SAVE')) return true;
  if (before.startsWith('DAY_') && after.startsWith('DAY_')) {
    return previous.round > current.round || (previous.round === current.round &&
      before.startsWith('DAY_VOTE') && after === 'DAY_SPEAK');
  }
  return before === after && previous.round > current.round;
}

// 一次事务锁定同席的读取、决定和去重。调用者拿到 JSON 前必须已提交事务。
function respond(db, session, input, agentId, now, signal, previousText, player, resumed) {
  const rows = db.prepare('SELECT kind, data FROM decisions WHERE session = ? ORDER BY id').all(session)
    .map(row => ({ kind: row.kind, ...JSON.parse(row.data) }));
  const brief = rows[0]?.brief;
  if (agentId && brief) check(brief.roster[brief.selfSeat] === agentId, 'WRONG_AGENT');
  const fingerprint = digest(input);
  if (resumed?.pending) {
    const row = rows.pop();
    check(row?.type === 'rejection' && row.reason === 'UNANSWERED' &&
      row.kind === resumed.pending && row.fingerprint === fingerprint, 'STALE_TASK');
    const current = player.forBoard?.(brief.counts) ?? player;
    check(isDeepStrictEqual(row.versions, current.versions), 'VERSION_MISMATCH');
  }
  const last = rows.at(-1);
  const priorDelivery = rows.findLast(r => r.fingerprint === fingerprint);
  if (priorDelivery && (priorDelivery.slot === last.slot || !last.supersedes ||
      priorDelivery.correction !== 'reference' || last.type !== 'turn')) return null;
  const bound = brief && (player.forBoard?.(brief.counts) ?? player);
  check(rows.every(r => bound && isDeepStrictEqual(r.versions, bound.versions)), 'VERSION_MISMATCH');
  const correction = readCorrection(input);
  // 纠错重放原窗口，不能用被更正的这一轮本身来补齐核验所需的事实。
  const previousView = rows.findLast(row => row.view && (!correction || row !== last))?.view;
  const task = correction
    ? retryTask(correction, last, brief, previousText && digest(previousText.replaceAll('\r\n', '\n').trim()), previousView)
    : decode(input, brief, previousView);
  const { decide, versions, prepare } = bound ?? player.forBoard?.(task.brief?.counts) ?? player;
  const slot = identify(task);
  const replacing = Boolean(correction || task.replacesText);
  if (replacing) {
    check(last?.slot === slot && (!last.supersedes || correction?.type === 'reference'), 'RETRY_WINDOW');
    if (task.replacesText) check(digest(task.replacesText) === last.fingerprint, 'RETRY_CHANGED');
  } else check(!rows.some(r => r.kind === slot), 'SLOT_CONFLICT');
  const attempt = replacing ? last.attempt + 1 : 1;
  const kind = replacing ? slot + ':retry:' + attempt : slot;
  const rejected = new Set(rows.map(r => r.supersedes).filter(Boolean));
  if (replacing) rejected.add(last.kind);
  const active = rows.filter(r => !rejected.has(r.kind));
  check(task.type === 'settlement' || !rows.some(r => r.type === 'settlement'), 'GAME_CLOSED');
  check(task.type === 'brief' || active.some(r => r.type === 'brief'), 'BRIEF_REQUIRED');
  const record = { type: task.type, slot, attempt, versions, fingerprint, at: now(), deadlineMs: task.deadlineMs ?? null };
  if (replacing) {
    record.supersedes = last.kind;
    record.correction = correction?.type ?? 'review';
  }
  function save(value) {
    const data = JSON.stringify(value);
    if (resumed?.pending) {
      check(kind === resumed.pending, 'STALE_TASK');
      // 排他事务中已核实末条仍是本次未答记录。原动作及更早的历史均不改写。
      db.prepare('UPDATE decisions SET data = ? WHERE session = ? AND kind = ?').run(data, session, kind);
    } else db.prepare('INSERT INTO decisions(session,kind,data) VALUES(?,?,?)').run(session, kind, data);
    return data;
  }
  function reject(reason) {
    const { at, deadlineMs, supersedes, correction } = record;
    save({ type: 'rejection', rejectedType: last.type, versions, slot, attempt, fingerprint,
      at, deadlineMs, supersedes, correction, reason });
  }
  try {
    if (task.type === 'brief') {
      check(!active.length, 'SESSION_IN_USE');
      record.brief = task.brief;
      record.action = task.action;
    } else if (task.type === 'turn') {
      const { view, deadlineMs } = task;
      check(deadlineMs === null || now() < deadlineMs, 'EXPIRED');
      const earlier = active.filter(r => r.type === 'turn');
      const observed = rows.filter(row => row.view && !(replacing && row.slot === slot));
      check(!observed.some(r => isLate(r.view, view)), 'STALE_TASK');
      check(!previousView || view.alive.every(s => previousView.alive.includes(s)), 'REVIVED_SEAT');
      if (prepare) {
        signal?.throwIfAborted();
        if (resumed?.error) throw resumed.error;
        const job = prepare(view);
        if (job) {
          // 返回后重新解码及核对账本。若缺少本轮所需分数，不能在事务内同步补算。
          check(!resumed, 'EVIDENCE_INPUT_CHANGED');
          if (replacing) reject('UNANSWERED');
          return { pending: replacing ? kind : undefined, deadlineMs,
            start: async => job({ async, signal, remaining: deadlineMs === null ? Infinity : deadlineMs - now() }) };
        }
      }
      const prior = earlier.map(r => ({ day: r.view.day, round: r.view.round,
        action: r.action, audit: r.audit }));
      const { action, audit } = decide({ ...view, prior });
      // 十二人推理按本窗口的存活名单计数，常规夜间技能用结算前名单。
      // 若所有相容分配都缺少存活的狼、民或神，保留的推理结果只供诊断。
      if (isTwelve(view.counts)) check(!audit.phaseConflict, 'PHASE_CONFLICT');
      record.action = validateAction(view, action);
      record.audit = audit;
      record.view = view;
    } else {
      checkGame(db, session, brief, task.gameId);
      checkResult(task.audit, rows);
      // 被拒绝的是所交动作。更正期间即使未能重新交卷，已收到的局号、终局和轮次仍然有效。
      for (const settled of rows.filter(row => row.type === 'settlement')) {
        check((!task.gameId || !settled.gameId || settled.gameId === task.gameId) &&
          (!task.audit.alive || !settled.audit.alive || isDeepStrictEqual(task.audit.alive, settled.audit.alive)) &&
          settled.audit.winner === task.audit.winner && ['roles', 'camps'].every(key =>
            Object.entries(task.audit[key]).every(([s, value]) =>
              !settled.audit[key][s] || value === settled.audit[key][s])), 'RESULT_CONFLICT');
        check(settled.action.actionType !== task.action.actionType ||
          settled.round < task.round || replacing && settled.slot === slot, 'STALE_TASK');
      }
      record.round = task.round;
      record.gameId = task.gameId;
      record.action = task.action;
      record.audit = task.audit;
    }
    if (agentId && record.brief) check(record.brief.roster[record.brief.selfSeat] === agentId, 'WRONG_AGENT');
    signal?.throwIfAborted();
    check(record.deadlineMs === null || now() < record.deadlineMs, 'EXPIRED');
  } catch (error) {
    if (!replacing) throw error;
    // 已核对的拒绝是平台事实。即使来不及重答，也不能继续沿用被拒的动作。
    const reason = signal?.aborted ? 'CANCELLED' : error.message === 'EXPIRED' ? 'EXPIRED' : 'FAILED';
    reject(reason);
    return { error };
  }
  if (record.type === 'turn') {
    // 先占住窗口，保留收到的事实和决策依据。更正依旧排除旧动作，未答本身不能触发更正。
    const { action, ...observed } = record;
    const pending = save({ ...observed, type: 'rejection', rejectedType: 'turn', reason: 'UNANSWERED' });
    return { action, deadlineMs: record.deadlineMs, turn: { session, kind, pending, data: JSON.stringify(record) } };
  }
  save(record);
  return { action: record.action, deadlineMs: record.deadlineMs };
}

const isBusy = error => error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5;

function remainingTime(signal, deadline, now) {
  const remaining = deadline === null ? Infinity : deadline - now();
  signal?.throwIfAborted();
  check(remaining > 0, 'EXPIRED');
  return remaining;
}

function waitForLock(signal, deadline, now, limit) {
  const remaining = remainingTime(signal, deadline, now);
  const budget = limit - performance.now();
  check(budget > 0, 'LEDGER_BUSY');
  return delay(Math.min(15, remaining, budget), undefined, { signal });
}

// 仅在即将交出正文时补全本次决定。锁不能跨越宿主两次拉取，也不能让其他读者见到已知逾期的动作。
function deliverTurn(path, turn, deadline, now, signal, sync, limit = performance.now() + 150) {
  const { session, kind, pending, data } = turn;
  const remaining = remainingTime(signal, deadline, now);
  check(performance.now() < limit, 'LEDGER_BUSY');
  const timeout = sync ? Math.floor(Math.min(15, remaining)) : 0;
  const db = new DatabaseSync(path);
  try {
    try {
      db.exec(`PRAGMA busy_timeout=${timeout}; PRAGMA synchronous=FULL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE`);
    } catch (error) {
      // 只重试还未开始写入的取锁冲突。等待前 finally 关闭连接，不重算决定。
      if (sync || !isBusy(error)) throw error;
      return waitForLock(signal, deadline, now, limit)
        .then(() => deliverTurn(path, turn, deadline, now, signal, sync, limit));
    }
    remainingTime(signal, deadline, now);
    const result = db.prepare(`UPDATE decisions SET data = ? WHERE session = ? AND kind = ? AND data = ?
      AND id = (SELECT max(id) FROM decisions WHERE session = ?)`)
      .run(data, session, kind, pending, session);
    check(result.changes === 1, 'STALE_TASK');
    db.exec('COMMIT');
    try {
      remainingTime(signal, deadline, now);
    } catch (error) {
      // EXCLUSIVE 模式在 COMMIT 后仍持锁，恢复未答后再释放。
      db.prepare('UPDATE decisions SET data = ? WHERE session = ? AND kind = ?').run(pending, session, kind);
      throw error;
    }
  } finally {
    db.close();
  }
}

function transaction({ directory, sessionId, text, agentId, now = Date.now, signal, previousText, player = rules }, resumed, wait = true) {
  check(typeof directory === 'string' && isAbsolute(directory), 'STATE_DIR_REQUIRED');
  check(typeof sessionId === 'string' && sessionId.length > 0, 'NO_SESSION');
  check(typeof text === 'string', 'NOT_TEXT');
  if (!resumed) signal?.throwIfAborted();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'decisions.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec((wait ? 'PRAGMA busy_timeout=3000;' : 'PRAGMA busy_timeout=0;') +
      'PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS decisions (' +
      'id INTEGER PRIMARY KEY, session TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(session,kind));' +
      'BEGIN EXCLUSIVE');
    const result = respond(db, digest(sessionId), text.replaceAll('\r\n', '\n').trim(), agentId, now, signal, previousText, player, resumed);
    db.exec('COMMIT');
    if (result?.error) throw result.error;
    if (result?.action) {
      signal?.throwIfAborted();
      check(result.deadlineMs === null || now() < result.deadlineMs, 'EXPIRED');
      if (result.turn) {
        const { action, deadlineMs, turn } = result;
        return { action, deadlineMs, deliver: () => deliverTurn(path, turn, deadlineMs, now, signal, wait) };
      }
    }
    return result;
  } finally {
    db.close();
  }
}

// 离线回放保留同步接口。两个入口都先关闭账本，推理后以相同规则重新核准。
export function playTask(options) {
  let result = transaction(options);
  if (result?.start) {
    const resumed = { pending: result.pending };
    try { result.start(false); } catch (error) { resumed.error = error; }
    result = transaction(options, resumed);
  }
  result?.deliver?.();
  return result?.action ?? null;
}

async function acquire(options, resumed) {
  const { signal, now = Date.now } = options;
  const limit = performance.now() + 3000;
  let deadline = resumed?.deadlineMs;
  for (;;) {
    try { return transaction(options, resumed, false); } catch (error) {
      if (!isBusy(error)) throw error;
      signal?.throwIfAborted();
      if (deadline === undefined) deadline = queuedDeadline(options.text);
      await waitForLock(signal, deadline, now, limit);
    }
  }
}

export async function playTaskForStream(options, { deferDelivery = false } = {}) {
  let result = await acquire(options);
  if (result?.start) {
    const resumed = { pending: result.pending, deadlineMs: result.deadlineMs };
    try { await result.start(true); } catch (error) { resumed.error = error; }
    result = await acquire(options, resumed);
  }
  if (!result?.deliver || deferDelivery) return result;
  const pending = result.deliver();
  if (pending) await pending;
  return { action: result.action, deadlineMs: result.deadlineMs };
}

export async function playTaskAsync(options) {
  return (await playTaskForStream(options))?.action ?? null;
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
