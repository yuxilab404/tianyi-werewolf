import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { isExileVote, replayPoints, scorePoints, scoringBoard, uniqueRecords } from './scoring.mjs';
import { isSeatKey } from '../core/board.mjs';

function sessionGroups(records) {
  const sessions = new Map();
  for (const record of records) {
    if (typeof record.session !== 'string' || !record.session || typeof record.kind !== 'string' || !record.kind) {
      throw new Error('INVALID_RECORD');
    }
    if (!sessions.has(record.session)) sessions.set(record.session, []);
    sessions.get(record.session).push(record);
  }
  return [...sessions.values()].map(receipts => {
    const records = uniqueRecords(receipts);
    const replaced = new Set(records.map(record => record.supersedes).filter(Boolean));
    const settlements = records.filter(record => record.type === 'settlement' && !replaced.has(record.kind));
    const gameIds = new Set(settlements.map(record => record.gameId).filter(id => typeof id === 'string' && id.length));
    if (gameIds.size > 1) throw new Error('CONFLICTING_GAME_ID');
    const timestamps = records.filter(record => record.type !== 'settlement').map(record => record.at)
      .filter(at => Number.isSafeInteger(at) && at >= 0);
    return { records, settlements, gameId: [...gameIds][0] ?? null,
      at: timestamps.length ? Math.min(...timestamps) : null, duplicateRecords: receipts.length - records.length };
  });
}

function gameGroups(sessions) {
  const known = new Map();
  const unidentified = [];
  for (const session of sessions) {
    if (session.gameId === null) {
      unidentified.push({ sessions: [session], identified: false, at: null });
      continue;
    }
    if (!known.has(session.gameId)) known.set(session.gameId, { sessions: [], identified: true, at: null });
    const game = known.get(session.gameId);
    game.sessions.push(session);
    if (session.at !== null && (game.at === null || session.at < game.at)) game.at = session.at;
  }
  return [...known.values(), ...unidentified];
}

// 只合并赛后明确揭晓的标签。同一票型或身份多次出现只算一次；
// 冲突键保持未知，即使后续回执再次给出其中一个值也不恢复。
function mergeLabels(sessions, { seats, roles }) {
  const roleIndex = new Map();
  const voteIndex = new Map();
  const roleConflicts = new Set();
  const voteConflicts = new Set();
  function merge(index, conflicts, key, value) {
    if (conflicts.has(key)) return;
    if (index.has(key) && !isDeepStrictEqual(index.get(key), value)) {
      index.delete(key);
      conflicts.add(key);
    } else index.set(key, value);
  }
  for (const { settlements } of sessions) {
    for (const { audit } of settlements) {
      for (const [seat, role] of Object.entries(audit?.roles ?? {})) {
        if (isSeatKey(seat, seats.length) && roles.includes(role)) merge(roleIndex, roleConflicts, seat, role);
      }
      for (const vote of audit?.votes ?? []) {
        if (!isExileVote(vote) || !Number.isSafeInteger(vote.day) || vote.day < 1 || ![1, 2].includes(vote.round) ||
          !seats.includes(vote.seat) || !(vote.target === null || seats.includes(vote.target))) continue;
        const { day, round, seat, target } = vote;
        merge(voteIndex, voteConflicts, `${day}/${round}/${seat}`, { day, round, seat, target });
      }
      for (const vote of audit?.voteConflicts ?? []) {
        const { day, round, seat } = vote;
        if (!isExileVote(vote) || !Number.isSafeInteger(day) || day < 1 || ![1, 2].includes(round) || !seats.includes(seat)) continue;
        const key = `${day}/${round}/${seat}`;
        voteIndex.delete(key);
        voteConflicts.add(key);
      }
    }
  }
  return { labels: { roles: Object.fromEntries(roleIndex), votes: [...voteIndex.values()] },
    conflicts: { roles: roleConflicts.size, votes: voteConflicts.size } };
}

function ratio(num, denom) {
  return denom ? num / denom : null;
}

function combineScores(scores) {
  function counts(key) {
    const { eligible, verified, scored, hits } = scores.reduce((sum, item) => {
      for (const k of Object.keys(sum)) sum[k] += item[key][k];
      return sum;
    }, { eligible: 0, verified: 0, scored: 0, hits: 0 });
    return { eligible, verified, scored, hits, coverage: ratio(scored, verified),
      accuracy: ratio(hits, scored), labelCoverage: ratio(verified, eligible) };
  }
  const roleCounts = counts('roles');
  const squaredError = scores.reduce((sum, score) => sum + (score.roles.brier ?? 0) * score.roles.scored, 0);
  return { votes: counts('votes'), roles: { ...roleCounts, brier: ratio(squaredError, roleCounts.scored),
    confidentMissedWolves: scores.reduce((sum, score) => sum + score.roles.confidentMissedWolves, 0) } };
}

function compareGame(game, decideFn, board) {
  const { labels, conflicts } = mergeLabels(game.sessions, board);
  const points = [];
  let rejectedDecisions = 0;
  for (const { records } of game.sessions) {
    const rejected = new Set(records.filter(record => record.supersedes != null)
      .map(record => record.supersedes));
    const replayed = replayPoints(records, decideFn);
    const effective = replayed.filter(point => !rejected.has(point.kind));
    rejectedDecisions += replayed.length - effective.length;
    points.push(...effective);
  }
  const changedActions = points.filter(({ original, replay }) => !isDeepStrictEqual(original.action, replay.action)).length;
  const changedSelections = points.filter(({ original: { action: a }, replay: { action: b } }) =>
    a.actionType !== b.actionType || !isDeepStrictEqual(a.actionData, b.actionData)).length;
  const original = scorePoints(points.map(point => ({ view: point.view, replay: point.original })), labels);
  const current = scorePoints(points, labels);
  return { games: Number(game.identified), sessions: game.sessions.length,
    unidentifiedSessions: game.identified ? 0 : game.sessions.length,
    duplicateRecords: game.sessions.reduce((sum, session) => sum + session.duplicateRecords, 0),
    decisionPoints: points.length, rejectedDecisions, changedActions, changedSelections, conflicts, original, current };
}

function summarize(results) {
  const count = key => results.reduce((sum, result) => sum + result[key], 0);
  const labelConflicts = key => results.reduce((sum, result) => sum + result.conflicts[key], 0);
  return { games: count('games'), sessions: count('sessions'), unidentifiedSessions: count('unidentifiedSessions'),
    duplicateRecords: count('duplicateRecords'), decisionPoints: count('decisionPoints'),
    rejectedDecisions: count('rejectedDecisions'), changedActions: count('changedActions'),
    changedSelections: count('changedSelections'), conflicts: { roles: labelConflicts('roles'), votes: labelConflicts('votes') },
    original: combineScores(results.map(result => result.original)), current: combineScores(results.map(result => result.current)) };
}

// records 按每个会话的账本写入顺序提供。只有有明确整局编号及时间的会话
// 才进入时间留出，同一局各席以及开始时间相同的整局始终在同一组。
export function compareRecords(records, { decideFn, holdout = 0.2 } = {}) {
  if (!Number.isFinite(holdout) || holdout <= 0 || holdout > 1) throw new Error('INVALID_HOLDOUT');
  const games = gameGroups(sessionGroups(records));
  const board = scoringBoard(records.map(r => r.type === 'brief' ? r.brief?.counts : r.view?.counts));
  const times = games.map(game => game.at).filter(at => at !== null).sort((a, b) => a - b);
  const cutoff = times[times.length - Math.ceil(times.length * holdout)];
  const groups = { earlier: [], holdout: [], unassigned: [] };
  for (const game of games) {
    const group = game.at === null ? 'unassigned' : game.at < cutoff ? 'earlier' : 'holdout';
    groups[group].push(compareGame(game, decideFn, board));
  }
  return { all: summarize([...groups.earlier, ...groups.holdout, ...groups.unassigned]),
    earlier: summarize(groups.earlier), holdout: summarize(groups.holdout), unassigned: summarize(groups.unassigned) };
}

// 各本席使用单独数据库时传入多个文件即可。复制的同一账本不会重复计分。
export function compareDatabases(paths, options) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('MISSING_DATABASE');
  const rows = [];
  for (const path of paths) {
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      for (const row of db.prepare('SELECT id, session, kind, data FROM decisions ORDER BY id').iterate()) rows.push(row);
    } catch {
      throw new Error('DATABASE_READ_FAILED');
    } finally {
      db?.close();
    }
  }
  const records = rows.sort((a, b) => a.id - b.id).map(row => {
    let data;
    try { data = JSON.parse(row.data); } catch { throw new Error('INVALID_RECORD'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('INVALID_RECORD');
    return { ...data, session: row.session, kind: row.kind };
  });
  return compareRecords(records, options);
}
