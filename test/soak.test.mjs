import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { soakGame } from '../evaluation/soak-games.mjs';
import { verifySoak } from '../evaluation/verify-soak.mjs';

test('短时合成回放完成牌局并跨进程恢复去重记录', () => {
  const result = spawnSync(process.execPath, ['scripts/soak.mjs', '--seconds', '0.01',
    '--interval-seconds', '0', '--batch-games', '1'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const records = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(records[0].type, 'started');
  const summary = records.at(-1);
  assert.equal(verifySoak(records).actions, summary.actions);
  assert.throws(() => verifySoak(records, { minimumSeconds: 86400 }), /时长不足/);
  assert.equal(summary.type, 'summary');
  assert.equal(summary.status, 'passed');
  assert.equal(summary.errors, 0);
  assert.equal(summary.games, 1);
  assert.equal(summary.restarts, 1);
  assert.equal(summary.batchCleanups, 1);
  assert.equal(summary.actionTypes.CONFIRM_GAME_BRIEF, 1);
  assert.equal(summary.actionTypes.POSTGAME_REVIEW_SPEAK, 2);
  assert.equal(summary.duplicates, summary.actions);
  assert(summary.workerPeakRssMiB > 0 && summary.parentPeakRssMiB > 0);
});

test('双板型轮换保留原八人五角色、席位和种子序列', () => {
  const config = { mixed: true, seed: 0xffffffff };
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(soakGame(config, 2 * i), {
      seats: 8, seed: (config.seed + i) >>> 0, selfSeat: 1 + i % 8,
      role: ['WOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'][i % 5],
    });
    assert.deepEqual(soakGame(config, 2 * i + 1), { seats: 12, selfSeat: 12, role: 'GUARD' });
  }
});

test('跨板型短测覆盖同库隔离、子进程崩断、重投去重、按批清理及日志完整性', () => {
  const result = spawnSync(process.execPath, ['scripts/soak.mjs', '--mixed', '--seconds', '0.001',
    '--interval-seconds', '0', '--progress-seconds', '0.001', '--batch-games', '2'],
    { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const rows = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const report = verifySoak(rows);
  assert.equal(report.games, 2);
  assert.equal(report.restarts, 2);
  assert.equal(report.isolationChecks, 1);
  assert.equal(report.duplicates, report.actions);
  assert.equal(report.batchCleanups, 1);
  assert.equal(report.checkpoints, 2);
  assert.equal(report.boards[8].games, 1);
  assert.equal(report.boards[12].games, 1);
  assert.equal(report.boards[12].actionTypes.POSTGAME_REVIEW_SPEAK, 2);
  assert.equal(report.boards[12].actionTypes.DAY_SPEAK, 4);
  const [start, eight, twelve, end] = rows;
  assert.deepEqual(eight.lastGame, { seats: 8, seed: 127, selfSeat: 1, role: 'WOLF' });
  assert.deepEqual(twelve.lastGame, { seats: 12, selfSeat: 12, role: 'GUARD' });
  assert.throws(() => verifySoak([start, { ...eight, type: 'summary', status: 'passed', batchCleanups: 1 }]), /双板型/);
  assert.throws(() => verifySoak([start, { ...end, boards: undefined }]), /双板型/);
  assert.throws(() => verifySoak([start, { ...end, isolationChecks: 0 }]), /隔离/);
  assert.throws(() => verifySoak([start, { ...end, batchCleanups: 0 }]), /清理/);
  assert.throws(() => verifySoak([start, { ...end, roles: { WOLF: 1, SEER: 1 } }]), /轮换/);
  assert.throws(() => verifySoak([start, { ...twelve, lastGame: eight.lastGame }, end]), /局序/);
  assert.throws(() => verifySoak([{ ...start, config: { ...start.config, mixed: 'true' } }, end]), /配置/);
  const wrong = structuredClone(end);
  wrong.boards[12].games++;
  assert.throws(() => verifySoak([start, wrong]), /轮换/);
  // 保持动作数、重投数、跨板合计都正确，将关键窗口换成另一类合法动作。
  const types = end.boards[12].actionTypes;
  for (const key of Object.keys(types).filter(k => k.startsWith('SHERIFF_') || k.startsWith('GUARD_') ||
    k.startsWith('DAY_') || k === 'POSTGAME_REVIEW_SPEAK')) {
    const changed = structuredClone(end);
    const other = key === 'DAY_SPEAK' ? 'GUARD_ACT' : 'DAY_SPEAK';
    for (const counts of [changed.actionTypes, changed.boards[12].actionTypes]) {
      counts[other] = (counts[other] ?? 0) + counts[key];
      delete counts[key];
    }
    assert.throws(() => verifySoak([start, changed]), key);
  }
  const shifted = structuredClone(end);
  const guard = types.GUARD_ACT ? 'GUARD_ACT' : 'GUARD_PASS';
  shifted.boards[8].actionTypes[guard] = 1;
  shifted.boards[12].actionTypes[guard]--;
  assert.throws(() => verifySoak([start, shifted]), /非法动作/);
  const mismatched = structuredClone(end);
  mismatched.boards[8].actionTypes.WOLF_KILL++;
  assert.throws(() => verifySoak([start, mismatched]), /分项之和/);
});

function run() {
  const started = {
    type: 'started', elapsedSeconds: 0, games: 0, actions: 0, duplicates: 0, restarts: 0, isolationChecks: 0,
    batchCleanups: 0, errors: 0, workerPeakRssMiB: 0, parentPeakRssMiB: 40, maxActionMs: 0, roles: {}, actionTypes: {},
    config: { seconds: 10, 'interval-seconds': 1, 'progress-seconds': 5, 'batch-games': 3, seed: 0xffffffff },
  };
  const { config, ...initial } = started;
  const totals = {
    ...initial, games: 2, actions: 9, duplicates: 9, restarts: 2, isolationChecks: 1, roles: { WOLF: 1, SEER: 1 },
    actionTypes: { CONFIRM_GAME_BRIEF: 2, POSTGAME_REVIEW_SPEAK: 4, WOLF_KILL: 1, SEER_CHECK: 1, DAY_VOTE: 1 },
    workerPeakRssMiB: 48, maxActionMs: 8,
  };
  return [started, { ...totals, type: 'progress', elapsedSeconds: 9,
    lastGame: { seed: 0, selfSeat: 2, role: 'SEER' } },
  { ...totals, type: 'summary', elapsedSeconds: 10, status: 'passed', batchCleanups: 1 }];
}

test('长测核验接受种子回绕及末批清理，区分进度、补跑和完整结束', () => {
  const rows = run();
  assert.deepEqual(verifySoak(rows, { minimumSeconds: 10 }), {
    games: 2, actions: 9, duplicates: 9, restarts: 2, isolationChecks: 1, batchCleanups: 1,
    elapsedSeconds: 10, checkpoints: 1, longestGapSeconds: 9,
  });
  assert.throws(() => verifySoak(rows.slice(0, 2)), /结束记录/);
  assert.throws(() => verifySoak([...rows, ...rows]), /结束后/);
  assert.throws(() => verifySoak([...rows.slice(0, 2), ...rows]), /拼接/);
  assert.throws(() => verifySoak([rows[0], rows[1], rows[1], rows[2]]), /新增整局/);
});

test('核验拒绝时长不足、运行中断、计数回退、角色或分项不一致', () => {
  for (const change of [
    { elapsedSeconds: 9 }, { elapsedSeconds: 8 }, { restarts: 3 }, { isolationChecks: 0 },
    { errors: 1 }, { status: 'interrupted' }, { duplicates: 10 }, { workerPeakRssMiB: NaN },
    { actions: 10, duplicates: 10 }, { batchCleanups: 0 }, { roles: { WOLF: 2 } },
    { actionTypes: { CONFIRM_GAME_BRIEF: 2, POSTGAME_REVIEW_SPEAK: 3, DAY_VOTE: 4 } },
  ]) {
    const rows = run();
    Object.assign(rows[2], change);
    assert.throws(() => verifySoak(rows));
  }
  const rows = run();
  rows[1].lastGame.seed = 1;
  assert.throws(() => verifySoak(rows), /局序/);
});

test('开局和赛后记录不能替代局内动作，每个新增批次都要有对应身份的首夜步骤', () => {
  const [first, progress, last] = run();
  const empty = { ...last, games: 1, actions: 3, duplicates: 3, restarts: 1, isolationChecks: 0,
    roles: { WOLF: 1 }, actionTypes: { CONFIRM_GAME_BRIEF: 1, POSTGAME_REVIEW_SPEAK: 2 } };
  assert.throws(() => verifySoak([first, empty]), /局内动作/);
  const wrong = { ...empty, actions: 4, duplicates: 4, actionTypes: { ...empty.actionTypes, DAY_VOTE: 1 } };
  assert.throws(() => verifySoak([first, wrong]), /首夜/);
  const third = { ...last, games: 3, restarts: 3, actions: 12, duplicates: 12, isolationChecks: 2,
    roles: { ...last.roles, WITCH: 1 },
    actionTypes: { ...last.actionTypes, CONFIRM_GAME_BRIEF: 3, POSTGAME_REVIEW_SPEAK: 6 } };
  assert.throws(() => verifySoak([first, progress, third]), /局内动作/);
  third.actions = third.duplicates = 13;
  third.actionTypes.WITCH_SKIP_SAVE = 1;
  assert.equal(verifySoak([first, progress, third]).games, 3);
});

test('时长从启动起算，核对毫秒舍入和首条进度下界', () => {
  const rows = run();
  rows[0].elapsedSeconds = .001;
  rows[0].config.seconds = 10.0001;
  assert.equal(verifySoak(rows, { minimumSeconds: 10 }).games, 2);
  rows[1].elapsedSeconds = 1;
  assert.throws(() => verifySoak(rows), /进度间隔/);
});

function earlyLog(mixed) {
  const [base] = run();
  const config = { ...base.config, seed: 8240, 'batch-games': 10, mixed };
  const start = { ...base, config };
  const record = (type, eight) => {
    const first = { games: eight, actionTypes: eight ? {
      CONFIRM_GAME_BRIEF: eight, POSTGAME_REVIEW_SPEAK: 2 * eight,
      WOLF_KILL: 1, SEER_CHECK: 1, WITCH_SKIP_SAVE: 1, DAY_SPEAK: 1,
    } : {} };
    const second = { games: eight ? 4 : 0, actionTypes: eight ? {
      CONFIRM_GAME_BRIEF: 4, POSTGAME_REVIEW_SPEAK: 8, GUARD_ACT: 16, SHERIFF_DECLINE: 4,
      SHERIFF_VOTE: 4, DAY_SPEAK: 16, DAY_VOTE: 16,
    } : {} };
    const games = eight + (mixed ? second.games : 0);
    const actionTypes = { ...first.actionTypes };
    if (mixed) for (const [key, value] of Object.entries(second.actionTypes)) {
      actionTypes[key] = (actionTypes[key] ?? 0) + value;
    }
    const actions = Object.values(actionTypes).reduce((sum, n) => sum + n, 0);
    const roles = eight ? { WOLF: 1, SEER: 1, WITCH: 1, HUNTER: 1, ...(eight === 5 && { VILLAGER: 1 }),
      ...(mixed && { GUARD: second.games }) } : {};
    return { ...start, type, games, actions, duplicates: actions, restarts: games, isolationChecks: Math.max(0, games - 1),
      roles, actionTypes, ...(mixed && { boards: { 8: first, 12: second } }),
      ...(type === 'progress' && { elapsedSeconds: 5, lastGame: soakGame(config, games - 1) }),
      ...(type === 'summary' && { elapsedSeconds: 10, batchCleanups: 1, status: 'passed', endedBeforeTurn: [games] }) };
  };
  return [record('started', 0), record('progress', 4), record('summary', 5)];
}

test('只有按同一局序重放能复现的首夜结算，才允许只收开局和两次赛后', () => {
  for (const mixed of [false, true]) {
    const [start, progress, end] = earlyLog(mixed);
    const combined = structuredClone(end);
    combined.actions += 5;
    combined.duplicates += 5;
    combined.actionTypes.DAY_SPEAK += 5;
    if (mixed) combined.boards[8].actionTypes.DAY_SPEAK += 5;
    assert.equal(verifySoak([start, combined]).games, end.games);
    delete combined.endedBeforeTurn;
    assert.throws(() => verifySoak([start, combined]), /首夜结算/);
    assert.deepEqual(verifySoak([start, progress, end]).endedBeforeTurn, [mixed ? 9 : 5]);
    assert.throws(() => verifySoak([start, progress, { ...end, endedBeforeTurn: [] }]), /首夜结算/);
    assert.throws(() => verifySoak([start, progress, {
      ...end, endedBeforeTurn: [end.games, end.games],
    }]), /局序/);
    assert.throws(() => verifySoak([start, { ...end, endedBeforeTurn: [1] }]), /首夜结算/);
    assert.throws(() => verifySoak([start, { ...end, endedBeforeTurn: [2] }]), /首夜结算/);
    const invented = structuredClone(end);
    invented.actions++;
    invented.duplicates++;
    invented.actionTypes.DAY_SPEAK++;
    if (mixed) invented.boards[8].actionTypes.DAY_SPEAK++;
    assert.throws(() => verifySoak([start, progress, invented]), /局内动作/);
    const row = { ...end, type: 'progress', lastGame: soakGame(start.config, end.games - 1), batchCleanups: 0 };
    assert.throws(() => verifySoak([start, row, { ...end, endedBeforeTurn: [] }]), /回退/);
  }
});
