import assert from 'node:assert/strict';
import { eightSeats } from '../core/board.mjs';

const roles = ['WOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'];
const counts = ['games', 'actions', 'duplicates', 'restarts', 'isolationChecks', 'batchCleanups',
  'errors', 'workerPeakRssMiB', 'parentPeakRssMiB', 'maxActionMs'];
const firstNight = {
  WOLF: ['WOLF_KILL'],
  SEER: ['SEER_CHECK', 'SEER_SKIP_CHECK'],
  WITCH: ['WITCH_SAVE', 'WITCH_SKIP_SAVE'],
};
const count = n => Number.isSafeInteger(n) && n >= 0;

function settings(config) {
  assert(config && Number.isFinite(config.seconds) && config.seconds > 0, '缺少计划时长');
  const interval = config['interval-seconds'];
  const progress = config['progress-seconds'];
  assert(Number.isFinite(interval) && interval >= 0 && Number.isFinite(progress) && progress > 0, '间隔无效');
  assert(count(config.seed) && config.seed <= 0xffffffff, '种子无效');
  assert(count(config['batch-games']) && config['batch-games'] > 0, '每批局数无效');
  return config;
}

function checkRow(row, previous, config) {
  const n = row.games;
  assert(Number.isFinite(row.elapsedSeconds) && row.elapsedSeconds >= (previous?.elapsedSeconds ?? 0), '时长回退');
  for (const key of counts) {
    assert(count(row[key]) && row[key] >= (previous?.[key] ?? 0), key + ' 缺失或回退');
  }
  assert.equal(row.errors, 0, '回放出现错误');
  assert.equal(row.restarts, n, '每局应恢复一次');
  const groups = n / config['batch-games'];
  assert.equal(row.isolationChecks, n - Math.ceil(groups), '跨局隔离次数不符');
  assert.equal(row.batchCleanups, row.type === 'summary' ? Math.ceil(groups) : Math.floor(groups), '清理次数不符');
  const byRole = roles.slice(0, n).map((r, i) => [r, Math.ceil((n - i) / roles.length)]);
  assert.deepEqual(row.roles, Object.fromEntries(byRole), '角色轮换不符');
  assert(row.actionTypes && Object.getPrototypeOf(row.actionTypes) === Object.prototype, '缺少动作分项');
  const entries = Object.entries(row.actionTypes);
  assert(entries.every(([k, v]) => /^[A-Z][A-Z_]+$/.test(k) && count(v) && v > 0), '动作分项无效');
  for (const [key, v] of Object.entries(previous?.actionTypes ?? {})) {
    assert(row.actionTypes[key] >= v, '动作分项回退');
  }
  assert.equal(row.actions, entries.reduce((sum, [, v]) => sum + v, 0), '动作合计不符');
  assert.equal(row.duplicates, row.actions, '去重核对次数不符');
  assert.equal(row.actionTypes.CONFIRM_GAME_BRIEF ?? 0, n, '开局确认次数不符');
  assert.equal(row.actionTypes.POSTGAME_REVIEW_SPEAK ?? 0, 2 * n, '赛后发言次数不符');
  if (previous) {
    // 每局至少一项局内动作，首夜刀、救、验的询问都在公布死亡之前。
    const delta = key => (row.actionTypes[key] ?? 0) - (previous.actionTypes[key] ?? 0);
    assert(row.actions - previous.actions >= 4 * (n - previous.games), '缺少局内动作');
    for (const [role, types] of Object.entries(firstNight)) {
      const games = (row.roles[role] ?? 0) - (previous.roles[role] ?? 0);
      assert(types.reduce((sum, type) => sum + delta(type), 0) >= games, '缺少首夜动作 ' + role);
    }
  }
  if (previous && previous.games === n) {
    assert.deepEqual(row.actionTypes, previous.actionTypes, '局数不变时动作不应变化');
  }
  if (row.type === 'progress') {
    assert(n > previous.games, '进度没有新增整局');
    const since = previous.type === 'started' ? 0 : previous.elapsedSeconds;
    assert(row.elapsedSeconds + .001 >= since + config['progress-seconds'], '进度间隔不足');
    assert.deepEqual(row.lastGame, { seed: (config.seed + n - 1) >>> 0,
      selfSeat: (n - 1) % eightSeats.length + 1, role: roles[(n - 1) % roles.length] }, '局序不符');
  }
}

// 同一进程的进度流只有一次开始和一次结束。补跑的重复种子和跨段时间须另行核对。
export function verifySoak(rows, { minimumSeconds = 0 } = {}) {
  assert(Number.isFinite(minimumSeconds) && minimumSeconds >= 0, '验收时长无效');
  let previous;
  let config;
  let checkpoints = 0;
  let longestGap = 0;
  for (const row of rows) {
    assert(previous?.type !== 'summary', '结束后仍有记录');
    if (!previous) {
      assert(row.type === 'started' && row.games === 0 && row.actions === 0, '缺少初始记录');
      config = settings(row.config);
      assert(config.seconds >= minimumSeconds, '计划时长不足');
    } else {
      assert(row.type === 'progress' || row.type === 'summary', '记录类型不符或拼接了多次运行');
      longestGap = Math.max(longestGap, row.elapsedSeconds - previous.elapsedSeconds);
      if (row.type === 'progress') checkpoints++;
    }
    checkRow(row, previous, config);
    previous = row;
  }
  assert(previous?.type === 'summary' && previous.status === 'passed', '没有通过的结束记录');
  // 计时从 run 启动起算，开始行也含初始化用时。日志的秒数四舍五入到毫秒。
  assert(previous.games > 0 && previous.elapsedSeconds >= Number(config.seconds.toFixed(3)), '未跑够计划时长');
  const { games, actions, duplicates, restarts, isolationChecks, batchCleanups, elapsedSeconds } = previous;
  return { games, actions, duplicates, restarts, isolationChecks, batchCleanups, elapsedSeconds,
    checkpoints, longestGapSeconds: Number(longestGap.toFixed(3)) };
}
