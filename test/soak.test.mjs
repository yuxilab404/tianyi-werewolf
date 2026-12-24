import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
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
