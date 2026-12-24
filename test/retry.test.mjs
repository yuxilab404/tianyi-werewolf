import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { playTask } from '../adapters/dsh/player.mjs';
import { play } from '../evaluation/referee.mjs';
import { closing, opening, turn } from '../evaluation/tasks.mjs';
import { compareRecords } from '../evaluation/compare.mjs';
import { replayPoints } from '../evaluation/scoring.mjs';
import { versions } from '../core/engine.mjs';

const seer = play().next().value;
const start = opening(seer);
const night = turn(seer);
const say = turn({ ...seer, phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
const correction = (body, recovery = '') => [
  '【纠错重试】上条回复没有被系统接受，原因：动作字段有误', '请重新检查 JSON。', '',
  ...(recovery ? ['## 【本局规则/策略/身份（恢复）】', recovery, '## 【当前回合】'] : []), body,
].join('\n');
const reference = '上次输出未通过校验：缺字段。请只输出一个合法 JSON，字段见上一条任务。';
const confirm = action => ['你的确认格式不正确（多了字段）。只输出一个 JSON：', JSON.stringify(action),
  '不要输出其他内容。'].join('\n');

function ledger(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-retry-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const send = (text, args) => playTask({ directory, sessionId: 'retry-case', agentId: '90001', text, ...args });
  const query = (fn = db => db.prepare('SELECT kind,data FROM decisions ORDER BY id').all()
    .map(row => ({ ...JSON.parse(row.data), kind: row.kind }))) => {
    const db = new DatabaseSync(join(directory, 'decisions.sqlite'));
    try { return fn(db); } finally { db.close(); }
  };
  return { send, query };
}

test('明确拒绝的开局可更正一次，确认对象必须逐项一致，正文重投保持静默', t => {
  const { send, query } = ledger(t);
  const action = send(start);
  const retry = confirm(action);
  assert.throws(() => send(retry, { sessionId: 'unbound' }), /RETRY/);
  assert.throws(() => send(confirm({ ...action, hidden: true })), /RETRY/);
  assert.throws(() => send(retry.replace('"selfSeat":3', '"selfSeat":1')), /RETRY/);
  assert.deepEqual(send(retry), action);
  assert.equal(send(retry), null);
  assert.equal(send(start), null);
  assert.throws(() => send(start, { agentId: '91111' }), /WRONG_AGENT/);
  assert.equal(send(night).actionType, 'SEER_CHECK');
  const [brief, fixed, next] = query();
  assert.equal(fixed.supersedes, brief.kind);
  assert.deepEqual(fixed.brief, brief.brief);
  assert.deepEqual(next.versions, brief.versions);
});

test('只有最近一次被拒的窗口可以重答，恢复身份、目标和可见事实必须相符', t => {
  const { send, query } = ledger(t);
  send(start);
  assert.throws(() => send(correction(night)), /RETRY/);
  const action = send(night);
  const recovery = start.split('## 【输出格式】')[0].trim();
  assert.throws(() => send(correction(night, recovery.replace('90101', '90888'))), /RETRY/);
  assert.throws(() => send(correction(night.replaceAll('[1, 2, 4, 5, 6, 7, 8]', '[1, 2]')
    .replaceAll('[1,2,4,5,6,7,8]', '[1,2]'))), /RETRY/);
  assert.throws(() => send(correction(say)), /RETRY/);
  const retry = correction(night, recovery);
  assert.deepEqual(send(retry), action);
  assert.equal(send(retry), null);
  assert.equal(send(night), null);
  assert.throws(() => send(correction(night)), /RETRY/);
  send(say);
  assert.throws(() => send(correction(night, start)), /RETRY/);
  assert.equal(query().length, 4);
  const [first, fixed, last] = replayPoints(query());
  assert.equal(first.view.prior.length, 0);
  assert.equal(fixed.view.prior.length, 0);
  assert.equal(last.view.prior.length, 1);
  assert.deepEqual(last.replay, last.original);
});

test('无独立契约的纠错必须绑定宿主上条任务，不能重复开启窗口', t => {
  const { send, query } = ledger(t);
  send(start);
  const action = send(night);
  assert.throws(() => send(reference), /RETRY/);
  assert.throws(() => send(reference, { previousText: start }), /RETRY/);
  assert.throws(() => send(reference, { previousText: night }), /RETRY/);
  const second = correction(night);
  assert.deepEqual(send(second), action);
  assert.throws(() => send(reference, { previousText: night }), /RETRY/);
  assert.deepEqual(send(reference, { previousText: second }), action);
  assert.equal(send(reference, { previousText: reference }), null);
  const another = reference.replace('缺字段', '参数结构不正确');
  assert.deepEqual(send(another, { previousText: reference }), action);
  send(say);
  assert.equal(send(reference, { previousText: night }), null);
  assert.equal(query().length, 6);
  const points = replayPoints(query());
  assert.deepEqual(points.map(p => p.view.prior.length), [0, 0, 0, 0, 1]);
  assert.deepEqual(points.at(-1).original, points.at(-1).replay);
});

test('恢复标记缺失时仍须校验完整简报并且只执行当前回合', t => {
  const { send, query } = ledger(t);
  send(start);
  const action = send(night);
  const combined = correction([start, '## 【当前回合】', night].join('\n'));
  assert.throws(() => send(combined.replace('90101', '90322')), /RETRY/);
  assert.deepEqual(send(combined), action);
  assert.equal(query().length, 3);
});

test('重答沿用原截止时间，过期、取消和跨轮重发不能生成第二个有效决定', t => {
  const { send, query } = ledger(t);
  send(start);
  const original = turn(seer, 1200);
  const action = send(original, { now: () => 1100 });
  for (const [sessionId, body] of [['late', turn(seer, 5000)], ['boundary', night]]) {
    send(start, { sessionId });
    send(original, { sessionId, now: () => 1100 });
    assert.throws(() => send(correction(body), { sessionId, now: () => 1200 }), /EXPIRED/);
  }
  assert.throws(() => send(correction(night), { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(send(correction(night), { now: () => 1150 }), action);
  assert.equal(query().at(-1).deadlineMs, 1200);
  assert.equal(query().filter(r => r.action).length, 7);
});

test('明确拒绝后已过期也要撤销旧决定，后续本席历史和评分不采纳它', t => {
  const { send, query } = ledger(t);
  send(start);
  const view = { ...seer, phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    privateInfo: { ...seer.privateInfo, checks: [{ day: 1, seat: 7, wolf: true }] } };
  const request = turn(view, 1200);
  send(request, { now: () => 1100 });
  const retry = correction(request);
  assert.throws(() => send(retry, { now: () => 1300 }), /EXPIRED/);
  const vote = turn({ ...view, options: [{ actionType: 'DAY_VOTE', targets: [1, 2, 4, 5, 6, 8] }],
    limits: { voteReason: 100 } });
  send(vote, { now: () => 1400 });
  const rows = query().map(r => ({ ...r, session: 'synthetic' }));
  assert.equal(rows.at(-1).audit.change, null);
  assert.equal(rows.filter(r => r.action).length, 3);
  assert.equal(rows.find(r => r.type === 'rejection').supersedes, rows[1].kind);
  const points = replayPoints(rows);
  assert.deepEqual(points.at(-1).view.prior, []);
  const { all } = compareRecords(rows);
  assert.equal(all.decisionPoints, 1);
  assert.equal(all.rejectedDecisions, 1);
});

test('每局固定版本，历史重投仍然静默，换版本从新会话开局', t => {
  const { send, query } = ledger(t);
  send(start);
  assert.deepEqual(query()[0].versions, versions);
  query(db => db.exec("UPDATE decisions SET data=json_set(data,'$.versions.algorithmVersion','retired')"));
  assert.equal(send(start), null);
  assert.throws(() => send(night), /VERSION_MISMATCH/);
  query(db => db.exec("UPDATE decisions SET data=json_remove(data,'$.versions')"));
  assert.throws(() => send(night), /VERSION_MISMATCH/);
  send(start, { sessionId: 'another' });
  send(night, { sessionId: 'another' });
  assert.equal(query().length, 3);
});

test('赛后纠错只能替换同一轮的原始任务，第二轮后拒绝迟到的首轮', t => {
  const { send, query } = ledger(t);
  send(start);
  const game = play();
  let step = game.next();
  while (!step.done) {
    const v = step.value;
    const option = v.options.at(0);
    const action = { actionType: option.actionType, actionData: option.targets.length ? { targetSeat: option.targets[0] } : {} };
    for (const key of Object.keys(v.limits)) action[key] = '按本轮计划行动。';
    step = game.next(action);
  }
  const first = closing(step.value, 1);
  const second = closing(step.value, 2);
  const fix = first.replace('## 输出要求', '## 纠错说明\n上次回复没有被采用，具体错误：字段类型有误\n## 输出要求');
  assert.throws(() => send(fix), /RETRY/);
  assert.deepEqual([send(first), send(fix)].map(x => x.actionType), Array(2).fill('POSTGAME_REVIEW_SPEAK'));
  assert.equal(send(fix), null);
  send(second);
  assert.equal(query().length, 4);
  // 下一局首轮由平台兜底，本席先收到自己的第二轮，再收到迟到的首轮。
  const partial = { sessionId: 'partial' };
  const next = round => closing(step.value, round, 70002);
  send(start, partial);
  send(next(2), partial);
  assert.throws(() => send(next(1), partial), /STALE_TASK/);
});
