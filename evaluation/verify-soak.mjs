import assert from 'node:assert/strict';
import { play } from './referee.mjs';
import { roles, soakGame } from './soak-games.mjs';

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
  assert(config.mixed === undefined || typeof config.mixed === 'boolean', '双板型配置无效');
  return config;
}

function checkActions(types, prior, games) {
  assert(types && Object.getPrototypeOf(types) === Object.prototype, '缺少动作分项');
  const entries = Object.entries(types);
  assert(entries.every(([k, v]) => /^[A-Z][A-Z_]+$/.test(k) && count(v) && v > 0), '动作分项无效');
  for (const [key, v] of Object.entries(prior ?? {})) {
    assert(types[key] >= v, '动作分项回退');
  }
  assert.equal(types.CONFIRM_GAME_BRIEF ?? 0, games, '开局确认次数不符');
  assert.equal(types.POSTGAME_REVIEW_SPEAK ?? 0, 2 * games, '赛后发言次数不符');
  return entries.reduce((sum, [, v]) => sum + v, 0);
}

const common = ['CONFIRM_GAME_BRIEF', 'POSTGAME_REVIEW_SPEAK', 'DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'];
const eightActions = new Set([...common, ...Object.values(firstNight).flat(),
  'WITCH_POISON', 'WITCH_SKIP_POISON', 'HUNTER_SHOOT', 'HUNTER_PASS', 'LAST_WORD']);
const twelveActions = new Set([...common, 'GUARD_ACT', 'GUARD_PASS',
  'SHERIFF_JOIN', 'SHERIFF_DECLINE', 'SHERIFF_SPEAK', 'SHERIFF_VOTE']);

// 只给裁判能按同一种子复现的整局免去局内行动，局序从 1 开始。
function checkEarlyEndings(row, previous, config) {
  const list = row.endedBeforeTurn ?? [];
  const prior = previous?.endedBeforeTurn ?? [];
  assert(Array.isArray(list), '首夜结算局序无效');
  assert.deepEqual(list.slice(0, prior.length), prior, '首夜结算记录回退');
  // 同一进度段可含多局。独立核对整段局序，防止其他局的动作掩盖漏报。
  const stride = config.mixed ? 2 : 1;
  const first = Math.ceil((previous?.games ?? 0) / stride) * stride;
  const expected = [];
  for (let index = first; index < row.games; index += stride) {
    const options = soakGame(config, index);
    if (!Object.hasOwn(firstNight, options.role) && play(options).next().done) expected.push(index + 1);
  }
  assert.deepEqual(list.slice(prior.length), expected, '首夜结算局序与裁判重放不符');
  return expected.length;
}

function checkActivity(actions, games, early) {
  // 每局确认身份一次、赛后两次。其余对局还应有至少一次局内行动。
  assert(actions >= 4 * games - early, '缺少局内动作');
  if (games === early) assert.equal(actions, 3 * games, '无行动窗口却记录了局内动作');
}

function checkBoards(row, previous, eight, twelve, early) {
  assert.deepEqual(Object.keys(row.boards ?? {}).sort(), ['12', '8'], '缺少双板型分项');
  const totals = {};
  for (const [size, games, allowed] of [[8, eight, eightActions], [12, twelve, twelveActions]]) {
    const board = row.boards[size];
    const before = previous?.boards[size];
    assert.equal(board.games, games, '板型轮换不符');
    const types = board.actionTypes;
    const actions = checkActions(types, before?.actionTypes, games);
    for (const [type, n] of Object.entries(types)) {
      assert(allowed.has(type), size + ' 人局非法动作 ' + type);
      totals[type] = (totals[type] ?? 0) + n;
    }
    const added = games - (before?.games ?? 0);
    if (!added) assert.deepEqual(types, before?.actionTypes ?? {}, '该板型未新增局时动作不应变化');
    if (size === 8) {
      const prior = Object.values(before?.actionTypes ?? {}).reduce((sum, n) => sum + n, 0);
      checkActivity(actions - prior, added, early);
    } else {
      // 狼队固定每晚刀好人，每天放逐一狼。守卫存活四天，警选报名决定第二个窗口。
      const get = k => types[k] ?? 0;
      assert.equal(get('GUARD_ACT') + get('GUARD_PASS'), 4 * games, '守卫行动次数不符');
      assert.equal(get('SHERIFF_JOIN') + get('SHERIFF_DECLINE'), games, '警长报名次数不符');
      assert.equal(get('SHERIFF_SPEAK'), get('SHERIFF_JOIN'), '警上发言次数不符');
      assert.equal(get('SHERIFF_VOTE'), get('SHERIFF_DECLINE'), '警下投票次数不符');
      assert.equal(get('DAY_SPEAK'), 4 * games, '十二人发言次数不符');
      assert.equal(get('DAY_VOTE') + get('DAY_VOTE_ABSTAIN'), 4 * games, '十二人放逐投票次数不符');
    }
  }
  assert.deepEqual(row.actionTypes, totals, '两种板型动作分项之和不符');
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
  const eight = config.mixed ? Math.ceil(n / 2) : n;
  const twelve = n - eight;
  const byRole = roles.slice(0, eight).map((r, i) => [r, Math.ceil((eight - i) / roles.length)]);
  if (twelve) byRole.push(['GUARD', twelve]);
  assert.deepEqual(row.roles, Object.fromEntries(byRole), '角色轮换不符');
  assert.equal(row.actions, checkActions(row.actionTypes, previous?.actionTypes, n), '动作合计不符');
  assert.equal(row.duplicates, row.actions, '去重核对次数不符');
  const early = checkEarlyEndings(row, previous, config);
  if (config.mixed) checkBoards(row, previous, eight, twelve, early);
  else {
    assert(!Object.hasOwn(row, 'boards'), '单板型日志带有双板型分项');
    for (const key of Object.keys(row.actionTypes)) assert(eightActions.has(key), '八人局非法动作 ' + key);
  }
  if (previous) {
    // 首夜刀、救、验的询问都在公布死亡之前。
    const delta = key => (row.actionTypes[key] ?? 0) - (previous.actionTypes[key] ?? 0);
    checkActivity(row.actions - previous.actions, n - previous.games, early);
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
    assert.deepEqual(row.lastGame, soakGame(config, n - 1), '局序不符');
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
  if (config.mixed) assert(previous.games >= 2, '未完成一次双板型轮换');
  const { games, actions, duplicates, restarts, isolationChecks, batchCleanups, elapsedSeconds } = previous;
  return { games, actions, duplicates, restarts, isolationChecks, batchCleanups, elapsedSeconds,
    ...(previous.endedBeforeTurn?.length && { endedBeforeTurn: previous.endedBeforeTurn }),
    ...(config.mixed && { boards: previous.boards }), checkpoints, longestGapSeconds: Number(longestGap.toFixed(3)) };
}
