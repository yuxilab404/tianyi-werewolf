import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTableModel } from '../core/table-model.mjs';
import { contextShape } from '../core/table-input.mjs';
import { eightSeats, standardEight, standardTwelve } from '../core/board.mjs';
import { evaluateTableVotes, scoreTableAction } from '../evaluation/table-vote.mjs';
import { loadPlayer, rules } from '../adapters/dsh/local-model.mjs';
import { playTask } from '../adapters/dsh/player.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';
import { tableFixture } from './table-fixtures.mjs';

const speeches = [{ seat: 12, text: '我投10号。' }, { seat: 10, text: '先听12号。' }, { seat: 8, text: null }];
function patch(layer, field, index, value) {
  const bytes = Buffer.from(layer[field], 'base64');
  bytes.writeFloatLE(value, index * 4);
  layer[field] = bytes.toString('base64');
}

// 只接通“投”字紧邻目标前一位这条路径。两成员先均分，温度再缩小一半。
test('可逐项核对非零参数的方向、相对位置、模型平均与温度', () => {
  const fixture = tableFixture();
  const [member] = fixture.members;
  const id = 5 + '投'.codePointAt(0) % (contextShape.buckets - 5);
  patch(member, 'embedding', id * 8, 2);
  patch(member.read, 'weight', (contextShape.left - 1) * 8, 1);
  patch(member.phrase, 'weight', 0, 1);
  patch(member.edge, 'weight', 10, 1);
  patch(member.relation, 'weight', 0, 1);
  patch(member.table, 'weight', 0, 1);
  patch(member.score, 'weight', 0, 2);
  fixture.temperature = 2;
  fixture.members.push(tableFixture().members[0]);
  const estimate = createTableModel(fixture);
  const p = estimate(speeches);
  assert.ok(Math.abs(p[12][10] - Math.E / (Math.E + 2)) < 1e-12);
  assert.ok(Math.abs(p[12][12] - 1 / (Math.E + 2)) < 1e-12);
  assert.equal(p[10][12], 1 / 3);
  assert.equal(p[8][12], 1 / 3);
  // 输出与原始权重对象都不能污染下一次推理。
  p[12][10] = -1;
  member.table.weight = '';
  assert.ok(estimate(speeches)[12][10] > 0.5);
});

test('整桌模型拒绝非法形状、板型、温度、填充、非有限数和不规范编码', () => {
  const fixture = tableFixture();
  for (const data of [null, {}, ...[
    { format: 'seat-table-v2' }, { boardSize: 8 }, { members: [] }, { members: [null] },
    { members: Array(9).fill(fixture.members[0]) }, { temperature: '1' }, { temperature: 0 },
    { temperature: NaN }, { temperature: Infinity }, { temperature: 4.001 },
  ].map(p => ({ ...fixture, ...p }))]) assert.throws(() => createTableModel(data), /INVALID_TABLE_MODEL/);
  for (const change of [
    m => { delete m.edge; }, m => { m.score.weight = m.score.bias; },
    m => { patch(m, 'embedding', 1, 0.1); }, m => { patch(m, 'embedding', 8, Infinity); },
    m => { patch(m.table, 'bias', 0, -65); }, m => { patch(m.read, 'weight', 0, NaN); },
    m => { m.score.bias = 'AAAAAB=='; },
  ]) {
    const f = tableFixture();
    change(f.members[0]);
    assert.throws(() => createTableModel(f), /INVALID_TABLE_MODEL/);
  }
});

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-table-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const save = (name, model) => {
    const file = join(directory, name);
    const bytes = JSON.stringify(model);
    const hash = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    return { TIANYI_TWELVE_TABLE_FILE: file, TIANYI_TWELVE_TABLE_SHA256: hash };
  };
  return { directory, save, env: save('zero.json', tableFixture()) };
}

test('整桌权重按启动配置核对路径与摘要，出错拒绝加载且不披露文件内容', t => {
  const { directory, save, env } = setup(t);
  for (const key of Object.keys(env)) {
    for (const x of [undefined, null, '', key.endsWith('_FILE') ? 'relative.json' : 'A'.repeat(64)]) {
      assert.throws(() => loadPlayer({ ...env, [key]: x }), { message: 'TABLE_CONFIG' });
    }
  }
  const invalid = config => assert.throws(() => loadPlayer(config), { message: 'INVALID_TABLE_MODEL' });
  invalid({ ...env, TIANYI_TWELVE_TABLE_FILE: directory });
  invalid({ ...env, TIANYI_TWELVE_TABLE_FILE: join(directory, 'missing') });
  invalid({ ...env, TIANYI_TWELVE_TABLE_SHA256: '0'.repeat(64) });
  invalid(save('wrong.json', { ...tableFixture(), boardSize: 8 }));
  invalid(save('too-large.json', { ...tableFixture(), extra: 'x'.repeat(2 ** 21) }));
  if (process.platform !== 'win32') {
    const link = join(directory, 'link');
    symlinkSync(env.TIANYI_TWELVE_TABLE_FILE, link);
    invalid({ ...env, TIANYI_TWELVE_TABLE_FILE: link });
  }
});

test('两板整桌文件按开局配额隔离，八人无警徽且仅好人首投启用', t => {
  const { save, env } = setup(t);
  const eight = config => ({ TIANYI_EIGHT_TABLE_FILE: config.TIANYI_TWELVE_TABLE_FILE,
    TIANYI_EIGHT_TABLE_SHA256: config.TIANYI_TWELVE_TABLE_SHA256 });
  const small = eight(save('small.json', tableFixture(8)));
  assert.throws(() => loadPlayer(eight(env)), /INVALID_TABLE_MODEL/);
  assert.throws(() => loadPlayer({ ...small, TIANYI_PAIR_FILE: small.TIANYI_EIGHT_TABLE_FILE }), /PAIR_CONFIG/);
  const models = loadPlayer({ ...env, ...small });
  assert.equal(models.forBoard(standardEight).versions.tableVersion, 'seat-table-v1:' + small.TIANYI_EIGHT_TABLE_SHA256);
  assert.equal(models.forBoard(standardTwelve).versions.tableVersion, 'seat-table-v1:' + env.TIANYI_TWELVE_TABLE_SHA256);
  assert.equal(loadPlayer(small).forBoard(standardTwelve), rules.forBoard(standardTwelve));
  const alive = [...eightSeats];
  const view = { counts: standardEight, selfSeat: 1, role: 'VILLAGER', alive, phase: 'day', day: 1,
    round: 1, pk: false, privateInfo: { teammates: [], checks: [] }, limits: { voteReason: 100 },
    events: alive.map(seat => ({ type: 'speech', day: 1, round: 1, seat, text: '我听完再投。' })),
    options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] };
  const { audit } = models.decide(view);
  assert.equal(audit.tableVote.sheriffSeat, null);
  assert.equal(audit.tableVote.conditional[1], undefined);
  assert.equal(audit.tableVote.conditional[2][7], 1 / 8);
  assert.ok(audit.alternatives.every(a => a.consequences.exileChange));
  assert.equal(models.decide({ ...view, role: 'WOLF', privateInfo: { teammates: [3], checks: [] } }).audit.tableVote,
    undefined);
  const roles = { 1: 'VILLAGER', 2: 'WOLF', 3: 'SEER', 4: 'VILLAGER', 5: 'WITCH', 6: 'HUNTER', 7: 'VILLAGER', 8: 'WOLF' };
  const actual = Object.fromEntries(alive.map(s => [s, s > 4 ? 2 : 7]));
  const scoring = scoreTableAction(view, audit, { roles, actual });
  assert.ok(Number.isFinite(scoring.brier));
  const day = { day: 1, alive, actual, missed: [], speeches: view.events.map(({ seat, text }) => ({ seat, text })) };
  const model = createTableModel(tableFixture(8), 8);
  assert.equal(evaluateTableVotes([{ boardSize: 8, days: [day] }], model).targeted, 8);
  assert.throws(() => evaluateTableVotes([{ boardSize: 12, days: [day] }], model), /板型/);
  assert.throws(() => model(speeches), /INVALID_VOTE_TABLE/);
});

test('只指定十二人权重时仅在该板绑定模型版本，局中不能启停或更换', t => {
  const { directory, save, env } = setup(t);
  const player = loadPlayer(env);
  assert.equal(player.forBoard(standardEight), rules.forBoard(standardEight));
  assert.deepEqual(player.forBoard(standardTwelve).versions, {
    ...rules.forBoard(standardTwelve).versions, tableVersion: 'seat-table-v1:' + env.TIANYI_TWELVE_TABLE_SHA256,
  });
  const guard = { selfSeat: 11, role: 'GUARD' };
  const send = (sessionId, text, chosen) => playTask({ directory, sessionId, text, player: chosen });
  const night = turn(guard, '第1夜守卫行动', { GUARD_ACT: [10], GUARD_PASS: [] });
  send('current', opening(guard), player);
  const other = loadPlayer(save('new.json', { ...tableFixture(), temperature: 1.1 }));
  for (const changed of [rules, other]) {
    assert.throws(() => send('current', night, changed), /VERSION_MISMATCH/);
  }
  assert.ok(send('current', night, loadPlayer(env)));
  assert.equal(send('current', night, player), null);
  send('old', opening(guard), rules);
  assert.throws(() => send('old', night, player), /VERSION_MISMATCH/);
  assert.ok(send('old', night, rules));
});
