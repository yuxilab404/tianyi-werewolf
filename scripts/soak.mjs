import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { soakGame } from '../evaluation/soak-games.mjs';
import { twelveTable } from '../evaluation/twelve-table.mjs';
import { table } from '../evaluation/table.mjs';

const filename = fileURLToPath(import.meta.url);
const maxRssMiB = () => Math.round(process.resourceUsage().maxRSS / 1024);

// 独立进程加载真实的本地插件逻辑。渠道只传合成任务与动作，不经过网络。
async function worker(directory) {
  const { playTask } = await import('../adapters/dsh/player.mjs');
  process.on('disconnect', () => process.exit(0));
  process.on('message', ({ sessionId, text }) => {
    const start = performance.now();
    const reply = {};
    try {
      reply.action = playTask({ directory, sessionId, text, agentId: '90001' });
    } catch (error) {
      reply.error = error.message;
    }
    process.send({ ...reply, rssMiB: maxRssMiB(), elapsedMs: performance.now() - start });
  });
}

function startWorker(directory) {
  const child = fork(filename, ['--worker', directory], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    execArgv: [...process.execArgv, '--disable-warning=ExperimentalWarning'],
  });
  // 保留退出句柄，确保回收完毕后才能清理 SQLite 文件或启动下一进程。
  const closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', () => {}); // 当轮请求会收到相同错误并立即失败。
  return { child, closed };
}

function request(worker, sessionId, text) {
  const { child } = worker;
  return new Promise((resolve, reject) => {
    function finish(callback, value) {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', exited);
      child.off('error', failed);
      callback(value);
    }
    const receive = value => finish(resolve, value);
    const failed = error => finish(reject, error);
    const exited = (code, signal) => failed(new Error(`回放进程异常退出: ${code ?? signal}`));
    const timer = setTimeout(() => failed(new Error('回放进程响应超时')), 20000);
    child.once('message', receive);
    child.once('exit', exited);
    child.once('error', failed);
    child.send({ sessionId, text }, error => { if (error) failed(error); });
  });
}

async function stopWorker(worker, abrupt = false) {
  if (!worker) return;
  if (worker.child.exitCode === null && worker.child.signalCode === null)
    worker.child.kill(abrupt ? 'SIGKILL' : 'SIGTERM');
  await worker.closed;
}

function configuration() {
  const { values } = parseArgs({ options: {
    seconds: { type: 'string', default: '10' },
    'interval-seconds': { type: 'string', default: '3' },
    'progress-seconds': { type: 'string', default: '60' },
    'batch-games': { type: 'string', default: '10' },
    seed: { type: 'string', default: '127' },
    mixed: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/soak.mjs [--mixed] [--seconds 10] [--interval-seconds 3] [--progress-seconds 60] [--batch-games 10] [--seed 127]');
    return null;
  }
  const { mixed, ...numbers } = values;
  const config = Object.fromEntries(Object.entries(numbers).map(([name, v]) => [name, Number(v)]));
  for (const key of ['seconds', 'progress-seconds', 'interval-seconds'])
    assert(Number.isFinite(config[key]) && config[key] >= 0 && (key === 'interval-seconds' || config[key] > 0), `无效参数 --${key}`);
  assert(Number.isSafeInteger(config['batch-games']) && config['batch-games'] > 0, '无效参数 --batch-games');
  assert(Number.isSafeInteger(config.seed) && config.seed >= 0 && config.seed <= 0xffffffff, '无效参数 --seed');
  if (mixed) config.mixed = true;
  return config;
}

async function checkLedger(directory, expected) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare('SELECT COUNT(*) AS actions FROM decisions GROUP BY session ORDER BY MIN(id)').all();
    assert.deepEqual(rows.map(row => row.actions), expected, 'SQLite 会话数或各局动作数不符');
  } finally {
    db.close();
  }
}

async function run(config) {
  const started = performance.now();
  const report = { games: 0, actions: 0, duplicates: 0, restarts: 0, isolationChecks: 0,
    batchCleanups: 0, workerPeakRssMiB: 0, maxActionMs: 0, errors: 0, roles: {}, actionTypes: {} };
  if (config.mixed) report.boards = { 8: { games: 0, actionTypes: {} }, 12: { games: 0, actionTypes: {} } };
  const elapsed = () => (performance.now() - started) / 1000;
  const emit = (type, extra = {}) => console.log(JSON.stringify({ type, elapsedSeconds: +elapsed().toFixed(3),
    ...report, parentPeakRssMiB: maxRssMiB(), ...extra }));
  let directory;
  let current;
  let previousTask;
  const batchActions = [];
  let stopSignal;
  let gameOptions;
  let nextProgress = config['progress-seconds'];
  const interrupt = signal => { stopSignal = signal; };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  async function cleanup() {
    await stopWorker(current);
    current = null;
    if (directory) {
      try {
        if (config.mixed && batchActions.length) await checkLedger(directory, batchActions);
      } finally {
        rmSync(directory, { recursive: true, force: true });
        directory = null;
        batchActions.length = 0;
        previousTask = null;
        report.batchCleanups++;
      }
    }
  }

  async function send(sessionId, text) {
    const reply = await request(current, sessionId, text);
    report.workerPeakRssMiB = Math.max(report.workerPeakRssMiB, reply.rssMiB);
    return reply;
  }

  async function checkDuplicate(sessionId, text) {
    const reply = await send(sessionId, text);
    assert.equal(reply.error, undefined, `重复任务失败: ${reply.error}`);
    assert.equal(reply.action, null, '重复任务生成了第二次动作');
    report.duplicates++;
  }

  emit('started', { config });
  let failure;
  try {
    do {
      if (!current) {
        directory = mkdtempSync(join(tmpdir(), 'tianyi-soak-'));
        current = startWorker(directory);
      }
      gameOptions = soakGame(config, report.games);
      const sessionId = `synthetic-${report.games}`;
      // 上一局保存的任务在同一数据库的新会话中不得借用旧身份信息。
      if (previousTask) {
        const reply = await send(sessionId, previousTask.prompt);
        assert.equal(reply.error, previousTask.rejection, '新局错误地继承了旧局身份');
        report.isolationChecks++;
      }

      // 同一数据库内的不同会话代表不同对局。两次复盘和重复投递必须保留本局的编号。
      const gameId = 70001 + report.games;
      const match = gameOptions.seats === 12 ? twelveTable(Date.now, gameId) : table(gameOptions, Date.now, gameId);
      const board = report.boards?.[gameOptions.seats];
      let step = match.next();
      let actionCount = 0;
      while (!step.done) {
        const { prompt, kind } = step.value;
        const reply = await send(sessionId, prompt);
        assert.equal(reply.error, undefined, `${kind}: ${reply.error}`);
        assert(reply.action, `${kind}: 未生成动作`);
        report.maxActionMs = Math.max(report.maxActionMs, Math.ceil(reply.elapsedMs));
        // 模拟动作生成后进程突然退出。裁判保留已生成的动作以便继续本局。
        if (actionCount === 1) {
          // 首夜直接结算时，第二条任务就是赛后发言，新会话必须拒绝其身份。
          const review = kind === 'POSTGAME_REVIEW_SPEAK';
          previousTask = { prompt, rejection: review ? 'POSTGAME_SEAT' : 'BRIEF_REQUIRED' };
          await stopWorker(current, true);
          current = startWorker(directory);
          report.restarts++;
        }
        await checkDuplicate(sessionId, prompt);
        step = match.next(reply.action); // 裁判独立校验合法性、信息边界和时效。
        report.actions++;
        const type = reply.action.actionType;
        report.actionTypes[type] = (report.actionTypes[type] ?? 0) + 1;
        if (board) board.actionTypes[type] = (board.actionTypes[type] ?? 0) + 1;
        actionCount++;
      }
      assert.equal(step.value.summary.accepted, actionCount);
      assert.equal(step.value.summary.reviews, 2);
      const { seats, selfSeat, role } = step.value.summary;
      assert.deepEqual({ seats, selfSeat, role }, {
        seats: gameOptions.seats ?? 8, selfSeat: gameOptions.selfSeat, role: gameOptions.role,
      }, '裁判的板型、席位或身份与轮换计划不符');
      if (actionCount === 3) (report.endedBeforeTurn ??= []).push(report.games + 1);
      if (board) board.games++;
      report.games++;
      report.roles[gameOptions.role] = (report.roles[gameOptions.role] ?? 0) + 1;
      batchActions.push(actionCount);
      if (batchActions.length >= config['batch-games']) await cleanup();
      if (elapsed() >= nextProgress) {
        emit('progress', { lastGame: gameOptions });
        nextProgress = elapsed() + config['progress-seconds'];
      }
      // 短测也要完成一次双板切换，首对之间省去等待。
      if (config.mixed && report.games === 1) continue;
      if (!stopSignal && elapsed() < config.seconds) {
        const seconds = Math.min(config['interval-seconds'], config.seconds - elapsed());
        if (seconds > 0) await sleep(seconds * 1000);
      }
    } while (!stopSignal && (elapsed() < config.seconds || config.mixed && report.games < 2));
  } catch (error) {
    report.errors++;
    failure = error.message;
  } finally {
    try { await cleanup(); } catch (error) {
      report.errors++;
      failure = failure ? `${failure}; 清理失败: ${error.message}` : error.message;
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  emit('summary', { status: failure ? 'failed' : stopSignal ? 'interrupted' : 'passed',
    ...(failure ? { error: failure, game: gameOptions } : {}), ...(stopSignal ? { signal: stopSignal } : {}) });
  if (failure) process.exitCode = 1;
  else if (stopSignal) process.exitCode = stopSignal === 'SIGINT' ? 130 : 143;
}

if (process.argv[2] === '--worker') await worker(process.argv[3]);
else {
  const config = configuration();
  if (config) await run(config);
}
