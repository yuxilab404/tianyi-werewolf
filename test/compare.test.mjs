import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { compareDatabases, compareRecords } from '../evaluation/compare.mjs';
import { replayPoints } from '../evaluation/scoring.mjs';

const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const counts = { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 };
const marker = 'SYNTHETIC_PRIVATE_TEXT';
const script = fileURLToPath(new URL('../scripts/compare.mjs', import.meta.url));
const action = targetSeat => ({ actionType: 'DAY_VOTE', actionData: { targetSeat }, voteReason: marker });
const ballot = (seat, target, day = 1, round = 1) => ({ day, round, seat, target });
const reply = (target, voteTarget, wolfProbability) => ({ action: action(target), audit: {
  algorithmVersion: 'SYNTHETIC_VERSION_ID', strategyVersion: 'SYNTHETIC_PARAMETER_ID',
  votePredictions: { 3: voteTarget, 4: voteTarget }, wolfProbabilities: { 3: wolfProbability },
} });

function turn(session, kind, at, options = {}) {
  const { selfSeat = 1, day = 1, supersedes, target = 5, events = [] } = options;
  return { session, kind, type: 'turn', at, ...(supersedes === undefined ? {} : { supersedes }),
    view: { selfSeat, role: 'VILLAGER', counts, day, phase: 'day', round: 1, pk: false, pkSeats: [],
      lastWordNight: false, alive: seats, events, privateInfo: { teammates: [], checks: [], victim: null, proposal: null },
      options: [{ actionType: 'DAY_VOTE', targets: seats }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
      limits: { voteReason: 210 } }, ...reply(target, 5, 0.1) };
}

function settlement(session, gameId, kind, audit = {}) {
  return { session, kind, gameId, type: 'settlement', audit };
}

function syntheticDatabase(t, records) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-compare-'));
  const path = join(directory, 'synthetic-ledger.sqlite');
  t.after(() => {
    rmSync(path, { force: true });
    rmdirSync(directory);
  });
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE decisions (id INTEGER PRIMARY KEY, session TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(session,kind))');
    const insert = db.prepare('INSERT INTO decisions(session,kind,data) VALUES(?,?,?)');
    for (const { session, kind, ...data } of records) insert.run(session, kind, JSON.stringify(data));
  } finally { db.close(); }
  return { directory, path };
}

test('跨库整局分组，按最早时间留出，重复回执和标签只计一次', t => {
  const first = turn('synthetic-session-a', 'turn', 10, { events: [{ type: 'speech', day: 1, round: 1, seat: 2, text: marker }] });
  const early = [first, settlement(first.session, 'synthetic-game-a', 'review-1', {
    roles: { 3: 'WOLF' }, votes: [ballot(3, 5), ballot(3, 5)],
  }), settlement(first.session, 'synthetic-game-a', 'review-2', { roles: { 3: 'WOLF' }, votes: [ballot(3, 5)] })];
  const laterSeat = turn('synthetic-session-b', 'turn', 30, { selfSeat: 2 });
  const latestGame = turn('synthetic-session-c', 'turn', 20);
  const unknownGame = turn('synthetic-session-d', 'turn', 40);
  const other = [latestGame, settlement(latestGame.session, 'synthetic-game-b', 'review'),
    laterSeat, settlement(laterSeat.session, 'synthetic-game-a', 'review'), unknownGame];
  const a = syntheticDatabase(t, early);
  const b = syntheticDatabase(t, other);
  const before = [a, b].map(({ path }) => ({ bytes: readFileSync(path), time: statSync(path).mtimeMs }));
  const seen = [];
  const decideFn = view => {
    seen.push(structuredClone(view));
    return reply(6, 5, 0.9);
  };
  const summary = compareDatabases([a.path, b.path, a.path], { holdout: 0.5, decideFn });
  assert.equal(summary.all.games, 2);
  assert.equal(summary.all.sessions, 4);
  assert.equal(summary.all.duplicateRecords, early.length);
  assert.equal(summary.all.decisionPoints, 4);
  assert.equal(summary.all.changedSelections, 4);
  assert.equal(summary.earlier.games, 1);
  assert.equal(summary.earlier.sessions, 2);
  assert.equal(summary.earlier.current.roles.verified, 2);
  assert.equal(summary.earlier.current.roles.accuracy, 1);
  assert.equal(summary.earlier.original.roles.accuracy, 0);
  assert.equal(summary.earlier.current.votes.verified, 2);
  assert.equal(summary.earlier.current.votes.accuracy, 1);
  assert.equal(summary.holdout.games, 1);
  assert.equal(summary.holdout.sessions, 1);
  assert.equal(summary.holdout.current.roles.verified, 0);
  assert.equal(summary.holdout.current.roles.brier, null);
  assert.equal(summary.unassigned.unidentifiedSessions, 1);
  assert.equal(summary.unassigned.original.votes.verified, 0);
  assert.equal(summary.unassigned.current.votes.accuracy, null);
  assert.equal(seen.length, 4);
  assert(seen.every(view => !('roles' in view) && !('votes' in view) && !view.prior.length));

  // 同一条 CLI 直接使用当前引擎，只返回汇总。路径及任何历史内容均不进入输出。
  const output = execFileSync(process.execPath, [script, '--holdout', '0.5', a.path, b.path, a.path], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), compareDatabases([a.path, b.path, a.path], { holdout: 0.5 }));
  for (const secret of [marker, 'synthetic-session-a', 'synthetic-game-a', 'SYNTHETIC_VERSION_ID', a.path, b.path]) {
    assert(!output.includes(secret));
    assert(!JSON.stringify(summary).includes(secret));
  }
  for (const [i, { path }] of [a, b].entries()) {
    assert.deepEqual(readFileSync(path), before[i].bytes);
    assert.equal(statSync(path).mtimeMs, before[i].time);
  }
  const missing = join(a.directory, 'SYNTHETIC_MISSING_PATH.sqlite');
  const error = spawnSync(process.execPath, [script, missing], { encoding: 'utf8' });
  assert.equal(error.status, 1);
  assert(error.stderr.includes('DATABASE_READ_FAILED'));
  assert(!error.stderr.includes(missing));
  assert.equal(existsSync(missing), false);
});

test('相同开始时间的整局不跨评测组，缺少局号或时间的记录单列', () => {
  const records = ['a', 'b', 'c'].flatMap((id, i) => [turn(id, 'turn', i ? 20 : 10), settlement(id, id, 'review')]);
  records.push(turn('unidentified', 'turn', 40), turn('untimed', 'turn', undefined), settlement('untimed', 'd', 'review'));
  const summary = compareRecords(records, { decideFn: () => reply(6, 5, 0.9), holdout: 0.2 });
  assert.equal(summary.earlier.games, 1);
  assert.equal(summary.holdout.games, 2);
  assert.equal(summary.unassigned.games, 1);
  assert.equal(summary.unassigned.sessions, 2);
});

test('冲突身份和票型保持未知，明确冲突标记不能被其他回执覆盖', () => {
  const session = 'synthetic-session';
  const game = 'synthetic-game';
  const records = [turn(session, 'turn', 10), settlement(session, game, 'review-1', {
    roles: { 2: 'WOLF', 3: 'WOLF' }, votes: [ballot(2, 3), ballot(3, 4), ballot(4, null)] }),
  settlement(session, game, 'review-2', { roles: { 2: 'VILLAGER' }, votes: [ballot(2, 4), ballot(4, null)],
    voteConflicts: [{ day: 1, round: 1, seat: 3 }] }),
  settlement(session, game, 'review-3', { roles: { 2: 'WOLF' }, votes: [ballot(2, 3), ballot(3, 4)] })];
  const { all } = compareRecords(records, { decideFn: () => reply(6, null, 0.9) });
  assert.deepEqual(all.conflicts, { roles: 1, votes: 2 });
  assert.equal(all.current.roles.eligible, 7);
  assert.equal(all.current.roles.verified, 1);
  assert.equal(all.current.roles.accuracy, 1);
  assert.equal(all.current.votes.eligible, 7);
  assert.equal(all.current.votes.verified, 1);
  assert.equal(all.current.votes.accuracy, 1);
  assert.equal(all.original.votes.accuracy, 0);
});

test('更正只沿用原局未被拒绝的行动，变更未来及结算不会进入此前决策', () => {
  const session = 'synthetic-session';
  const first = turn(session, 'turn', 10);
  const corrected = turn(session, 'turn-corrected', 12, { target: 6, supersedes: first.kind });
  const next = turn(session, 'next', 15, { target: 7, day: 2 });
  const records = [first, corrected, next, settlement(session, 'synthetic-game', 'review', {
    roles: { 3: 'WOLF' }, votes: [ballot(3, 5)] })];
  const decideFn = () => reply(8, 5, 0.9);
  const prior = replayPoints(records, decideFn);
  assert.equal(prior.length, 3);
  assert.deepEqual(prior[0].view.prior, []);
  assert.deepEqual(prior[1].view.prior, []);
  assert.deepEqual(prior[2].view.prior, [{ day: 1, round: 1, ...prior[1].original }]);
  const changed = structuredClone(records);
  changed[2].view.events.push({ type: 'vote', ...ballot(4, 5, 2) });
  changed[3].audit = { roles: { 3: 'VILLAGER' }, votes: [ballot(3, 4)] };
  assert.deepEqual(replayPoints(changed, decideFn).slice(0, 2), prior.slice(0, 2));
  assert.equal(compareRecords(records, { decideFn }).all.decisionPoints, 2);
  assert.equal(compareRecords(records, { decideFn }).all.rejectedDecisions, 1);
  assert.throws(() => replayPoints([first, next, corrected], decideFn), /INVALID_CORRECTION/);
  assert.throws(() => replayPoints([first, { ...first, at: 11 }], decideFn), /CONFLICTING_RECORD/);
});

test('只有猎人技能结果且无单独翻牌时，两版都不把已确定的猎人当预测成绩', () => {
  const record = turn('known', 'day', 0, { events: [
    { type: 'death', day: 1, seat: 4, cause: 'night' },
    { type: 'hunterResult', day: 1, seat: 4, outcome: 'pass', target: null },
  ] });
  record.view.alive = seats.filter(s => s !== 4);
  record.view.options = [{ actionType: 'DAY_SPEAK', targets: [] }];
  record.view.limits = { speech: 100 };
  record.audit.wolfProbabilities[4] = 0;
  const { all } = compareRecords([record, settlement('known', 'demo', 'end', { roles: { 4: 'HUNTER' } })]);
  for (const score of [all.original, all.current]) {
    assert.equal(score.roles.eligible, 6);
    assert.equal(score.roles.verified, 0);
    assert.equal(score.roles.accuracy, null);
  }
});
