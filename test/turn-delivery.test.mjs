import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { playTask, playTaskForStream } from '../adapters/dsh/player.mjs';
import { eightSeats as alive, standardEight as counts } from '../core/board.mjs';
import { compareRecords } from '../evaluation/compare.mjs';
import { replayPoints } from '../evaluation/scoring.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';

// 只替代宿主基类，实际注册和逐次拉取都经过插件入口。
const hooks = registerHooks({ resolve(name, context, next) {
  return name === '@deepseek-ai/dsh-llm'
    ? { shortCircuit: true, url: 'data:text/javascript,export class LlmAdapter {}' }
    : next(name, context);
} });
const { apply } = await import('../adapters/dsh/index.mjs').finally(() => hooks.deregister());

const view = { selfSeat: 8, role: 'VILLAGER', privateInfo: { teammates: [], checks: [] },
  counts, alive, day: 1, round: 1, phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }],
  limits: { speech: 120 }, events: [{ type: 'speech', day: 1, round: 1, seat: 3, text: '我是预言家。首夜我验了2号，是狼人。' }] };
const speech = turn(view, 1000);
const retry = '【纠错重试】上条回复没有被系统接受，原因：格式有误\n\n' + turn(view, 2000);
const vote = turn({ ...view, options: [{ actionType: 'DAY_VOTE', targets: alive.filter(s => s !== 2) }],
  limits: { voteReason: 120 } });

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-delivery-'));
  const options = { directory, sessionId: 'synthetic', text: speech, now: () => 999 };
  const send = (text, extra) => playTask({ ...options, text, ...extra });
  send(opening(view));
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'));
  const read = () => db.prepare('SELECT session,kind,data FROM decisions ORDER BY id').all()
    .map(({ session, kind, data }) => ({ session, kind, ...JSON.parse(data) }));
  const env = process.env;
  process.env = { TIANYI_AGENT_ID: '90001', TIANYI_STATE_DIR: directory };
  t.after(() => {
    process.env = env;
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let adapter;
  apply({ llm: { registerAdapter(ids, player) { adapter = player; } } });
  const stream = (text, signal) => adapter.stream({ model: 'player', sessionId: options.sessionId, signal,
    messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }] });
  return { options, send, db, read, stream };
}

function verifyUnanswered({ send, read }, correcting = false) {
  const last = read().at(-1);
  assert.equal(last.action, undefined);
  assert.equal(last.type, 'rejection');
  assert.equal(last.audit.selected.target, 2);
  assert.equal(send(speech), null);
  if (correcting) {
    assert.equal(send(retry), null);
    assert.equal(last.supersedes, read()[1].kind);
    assert.throws(() => send('上次输出未通过校验：缺字段。请只输出一个合法 JSON，字段见上一条任务。',
      { previousText: retry }), /RETRY/);
  } else assert.throws(() => send(retry), /RETRY/);
  assert.throws(() => send(turn(view, 3000)), /SLOT_CONFLICT/);
  send(vote);
  const rows = read();
  assert.equal(rows.at(-1).audit.change, null);
  assert.deepEqual(replayPoints(rows).at(-1).view.prior, []);
  const { all } = compareRecords(rows);
  assert.equal(all.decisionPoints, 1);
  assert.equal(all.rejectedDecisions, Number(correcting));
}

for (const cancel of [false, true]) test('提交后' + (cancel ? '取消' : '逾期') + '的发言不参与计划和评分', async t => {
  const game = setup(t);
  const control = new AbortController();
  let calls = 0;
  const now = () => {
    if (++calls === 3 && cancel) control.abort();
    return calls < 4 || cancel ? 999 : 1000;
  };
  await assert.rejects(playTaskForStream({ ...game.options, now, signal: control.signal }),
    cancel ? { name: 'AbortError' } : /EXPIRED/);
  verifyUnanswered(game);
});

for (const cancel of [false, true]) test('纠错流暂挂后' + (cancel ? '取消' : '到原截止') + '不能恢复被拒的动作', async t => {
  const game = setup(t);
  const control = new AbortController();
  let now = 999;
  t.mock.method(Date, 'now', () => now);
  game.send(speech);
  const stream = game.stream(retry, control.signal);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.db.exec('BEGIN EXCLUSIVE; ROLLBACK');
  if (cancel) control.abort();
  else now = 1000;
  await assert.rejects(stream.next(), cancel ? { name: 'AbortError' } : /EXPIRED/);
  verifyUnanswered(game, true);
});

test('异步返回前取消，跨轮仍保留已收到的查验', async t => {
  const game = setup(t);
  const seer = { ...view, role: 'SEER', privateInfo: { teammates: [], checks: [{ day: 1, seat: 7, wolf: true }] } };
  const other = { sessionId: 'seer' };
  game.send(opening(seer), other);
  const shown = turn(seer, 1000);
  const control = new AbortController();
  const pending = playTaskForStream({ ...game.options, ...other, text: shown, signal: control.signal });
  control.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  game.send(vote.replace('角色 平民', '角色 预言家'), other);
  assert.deepEqual(game.read().at(-1).view.privateInfo.checks, seer.privateInfo.checks);
});

test('流暂挂时新窗口先到，旧窗口不能追补', async t => {
  const game = setup(t);
  t.mock.method(Date, 'now', () => 999);
  const stream = game.stream(speech);
  assert.equal((await stream.next()).value.type, 'block-start');
  assert.equal(game.send(speech), null);
  game.send(vote);
  assert.equal(game.read().at(-1).audit.change, null);
  await assert.rejects(stream.next(), /STALE_TASK/);
  assert.deepEqual(game.read().slice(-2).map(r => r.type), ['rejection', 'turn']);
});

test('另一会话的写入不阻止当前交付，首段正文已交出后中断仍保留未确认决定', async t => {
  const game = setup(t);
  const control = new AbortController();
  t.mock.method(Date, 'now', () => 999);
  const stream = game.stream(speech, control.signal);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.send(opening(view), { sessionId: 'other' });
  const delta = (await stream.next()).value;
  assert.equal(delta.type, 'text-delta');
  assert.deepEqual(JSON.parse(delta.text), game.read()[1].action);
  control.abort();
  await assert.rejects(stream.next(), { name: 'AbortError' });
  assert.equal(game.send(speech), null);
  game.send(vote);
  assert.equal(game.read().at(-1).audit.change.from, 2);
  assert.equal(compareRecords(game.read()).all.decisionPoints, 2);
});

test('补全动作提交时逾期，其他读者只能看到恢复后的未答', t => {
  const game = setup(t);
  let calls = 0;
  assert.throws(() => game.send(speech, { now: () => {
    if (++calls < 7) return 999;
    assert.throws(game.read, { errcode: 5 });
    return 1000;
  } }), /EXPIRED/);
  verifyUnanswered(game);
});

test('短读锁释放后拉取同一段正文，事件循环能继续推进，重投静默', async t => {
  const game = setup(t);
  const input = turn(view, Date.now() + 3000);
  const stream = game.stream(input);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.db.exec('BEGIN; SELECT COUNT(*) FROM decisions');
  const unlock = setTimeout(() => game.db.exec('ROLLBACK'), 6);
  try {
    const delta = (await stream.next()).value;
    assert.equal(delta.type, 'text-delta');
    assert.deepEqual(JSON.parse(delta.text), game.read().at(-1).action);
    assert.equal(game.send(input), null);
  } finally {
    clearTimeout(unlock);
    if (game.db.isTransaction) game.db.exec('ROLLBACK');
  }
});

for (const cancel of [false, true]) test('等待补全锁时' + (cancel ? '取消' : '到原截止') + '不交付纠错', async t => {
  const game = setup(t);
  const control = new AbortController();
  let now = 950;
  t.mock.method(Date, 'now', () => now);
  game.send(speech);
  const stream = game.stream(retry, control.signal);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.db.exec('BEGIN IMMEDIATE');
  try {
    const pending = stream.next();
    queueMicrotask(() => {
      if (cancel) control.abort();
      else now = 1000;
    });
    await assert.rejects(pending, cancel ? { name: 'AbortError' } : /EXPIRED/);
  } finally {
    game.db.exec('ROLLBACK');
  }
  verifyUnanswered(game, true);
});

test('未声明截止的补全也有等待上限，超时保留未答', async t => {
  const game = setup(t);
  const input = turn(view);
  const stream = game.stream(input);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.db.exec('BEGIN IMMEDIATE');
  try {
    await assert.rejects(stream.next(), /LEDGER_BUSY/);
  } finally {
    game.db.exec('ROLLBACK');
  }
  assert.equal(game.send(input), null);
  assert.equal(game.read().at(-1).type, 'rejection');
});

test('调用者改动动作对象时保留原始投票及审计，已交付的回合不能再补全', async t => {
  const game = setup(t);
  const result = await playTaskForStream({ ...game.options, text: vote }, { deferDelivery: true });
  const original = structuredClone(result.action);
  result.action.actionData.targetSeat = 2;
  await result.deliver();
  const row = game.read().at(-1);
  assert.deepEqual(row.action, original);
  assert.equal(row.action.actionData.targetSeat, row.audit.selected.target);
  await assert.rejects(async () => result.deliver(), /STALE_TASK/);
  assert.deepEqual(game.read().at(-1), row);
});

test('等待补全锁时同会话已推进，取锁后不得追补旧窗口', async t => {
  const game = setup(t);
  const input = turn(view, Date.now() + 3000);
  const stream = game.stream(input);
  assert.equal((await stream.next()).value.type, 'block-start');
  game.db.exec('BEGIN IMMEDIATE');
  const pending = stream.next();
  game.db.exec('ROLLBACK');
  game.send(vote);
  await assert.rejects(pending, /STALE_TASK/);
  assert.equal(game.read().at(-1).audit.change, null);
  assert.equal(game.send(input), null);
});
