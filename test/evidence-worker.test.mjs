import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadPlayer } from '../adapters/dsh/local-model.mjs';
import { playTask, playTaskAsync } from '../adapters/dsh/player.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { standardEight, eightSeats as alive } from '../core/board.mjs';
import { createDecider, versions } from '../core/engine.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';

const view = { counts: standardEight, role: 'VILLAGER', alive, selfSeat: 1, day: 1, round: 1, phase: 'day', pk: false,
  options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
  privateInfo: { teammates: [], checks: [] }, limits: { voteReason: 120 },
  events: alive.map(seat => ({ type: 'speech', day: 1, round: 1, seat, text: '我说' + seat + '。' })) };

test('八人系统占位只确认顺序，夜间普通发言拒收，轮次不明的额外发言不能进入模型', () => {
  const brief = parseTask(opening(view)).brief;
  const texts = ['我说1。', '系统熔断未发言', '系统异常未发言。', '系统超时未发言。', '系统异常未发言',
    '（Agent 连续未响应，已熔断）', 'Agent 超时未发言', '我说8。'];
  const task = turn({ ...view, events: view.events.map((e, i) => ({ ...e, text: texts[i] })) });
  const parsed = parseTask(task, brief).view;
  const decide = createDecider({ ...versions, evidenceVersion: 'test', scoreSpeeches: rows => {
    assert.deepEqual(rows, ['我说8。']);
    return [1];
  } });
  for (const round of [undefined, 0, -1, '1']) {
    const extra = { ...view.events[1], text: '额外内容', round };
    const { audit } = decide({ ...parsed, events: [...parsed.events, extra] });
    assert.deepEqual(Object.keys(audit.speechEvidence), ['8']);
  }
  const bad = task.replaceAll('第1天白天公开发言原文', '第1夜公开发言原文')
    .replaceAll('- 第1天 ', '- 第1夜 ');
  assert.notEqual(task, bad);
  assert.throws(() => parseTask(bad, brief), /SPEECH_GROUP/);
});

// 合成运行库模拟慢推理。真正的本机 ONNX 签名和数值由 evidence_loopback.py 另验。
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-worker-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const runtime = join(directory, 'node_modules', 'onnxruntime-node');
  const folder = join(directory, 'example');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(folder);
  writeFileSync(join(runtime, 'index.js'), `
    module.exports = {
      env: { versions: { node: '1.31.1' } },
      Tensor: class { constructor(type, data, dims) { this.dims = dims; } },
      InferenceSession: { async create() {
        return {
          async run({ input_ids }) {
            if (input_ids.dims[1] > 4) await new Promise(resolve => setTimeout(resolve, 350));
            return { logit: { data: [.25] } };
          },
          async release() {},
        };
      } },
    };
  `);
  function save(name, value) {
    writeFileSync(join(folder, name), value);
    return createHash('sha256').update(value).digest('hex');
  }
  const files = { 'vocab.txt': { sha256: save('vocab.txt', '[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n测\n试\n我\n说\nn\n。\n') },
    'model.onnx': { sha256: save('model.onnx', 'example') } };
  const manifest = JSON.stringify({ version: 'example', seats: [8], maxlen: 128, calib: { a: 1, b: 0, prior: .5 }, files });
  const player = loadPlayer({ TIANYI_EIGHT_EVIDENCE_FILE: join(folder, 'manifest.json'),
    TIANYI_EIGHT_EVIDENCE_SHA256: save('manifest.json', manifest),
    TIANYI_ONNX_ROOT: directory, TIANYI_EVIDENCE_DIR: directory });
  const options = { directory, player, sessionId: 'synthetic', text: turn(view) };
  playTask({ ...options, text: opening(view) });
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'));
  t.after(() => db.close());
  const rows = () => db.prepare('SELECT data FROM decisions ORDER BY id').all().map(row => JSON.parse(row.data));
  return { options, db, rows };
}

test('等待推理不占账本，取消和截止均不落票，同窗并发仅接受一次', async t => {
  const { options, db, rows } = setup(t);
  const control = new AbortController();
  const pending = playTaskAsync({ ...options, signal: control.signal });
  db.exec('BEGIN IMMEDIATE; ROLLBACK');
  setTimeout(() => control.abort(), 20);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(rows().length, 1);
  await assert.rejects(playTaskAsync({ ...options, text: turn(view, Date.now() + 60) }), /EXPIRED/);
  assert.throws(() => playTask({ ...options, text: turn(view, Date.now() + 60) }), /EXPIRED/);
  assert.equal(rows().length, 1);
  const results = await Promise.all([playTaskAsync(options), playTaskAsync(options)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(rows().length, 2);
  assert.equal(rows()[1].audit.speechEvidence[2].logRatio, .25);
  assert.equal(await playTaskAsync(options), null);
});

for (const cancel of [true, false]) test('纠错推理' + (cancel ? '取消' : '失败') + '时原拒绝仍入账', async t => {
  const { options, rows } = setup(t);
  await playTaskAsync(options);
  const bound = options.player.forBoard(view.counts);
  const controller = new AbortController();
  const player = { ...bound, prepare: () => async () => {
    if (cancel) controller.abort();
    else throw new Error('EVIDENCE_INFERENCE_FAILED');
  } };
  const text = '【纠错重试】你刚才的行动没有被系统接受，原因：格式错误。\n\n' + options.text;
  await assert.rejects(playTaskAsync({ ...options, player, text, signal: controller.signal }),
    cancel ? { name: 'AbortError' } : /EVIDENCE_INFERENCE_FAILED/);
  const records = rows();
  assert.equal(records.length, 3);
  assert.equal(records[2].type, 'rejection');
  assert.equal(records[2].reason, cancel ? 'CANCELLED' : 'FAILED');
  assert.equal(records[2].action, undefined);
});

test('纠错释放锁前即排除旧投票，下一天先到时不得追补上一窗口', async t => {
  const { options, rows } = setup(t);
  await playTaskAsync(options);
  const bound = options.player.forBoard(view.counts);
  const loading = Promise.withResolvers(), release = Promise.withResolvers();
  const player = { ...bound, prepare: v => v.day === 1 ? () => {
    loading.resolve();
    return release.promise;
  } : undefined, decide: v => {
    assert.deepEqual(v.prior, []);
    return bound.decide(v);
  } };
  const text = '【纠错重试】你刚才的行动没有被系统接受，原因：格式错误。\n\n' + options.text;
  const pending = playTaskAsync({ ...options, player, text });
  await loading.promise;
  assert.equal(rows().at(-1).reason, 'UNANSWERED');
  assert.equal(await playTaskAsync({ ...options, player, text }), null);
  const next = turn({ ...view, day: 2, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 120 } });
  assert.equal((await playTaskAsync({ ...options, player, text: next })).actionType, 'DAY_SPEAK');
  release.resolve();
  await assert.rejects(pending, /STALE_TASK/);
  assert.deepEqual(rows().map(r => r.type), ['brief', 'turn', 'rejection', 'turn']);
});

test('另一连接持有读锁时，推理返回后仍须核对截止，过期不能落票', async t => {
  const { options, db, rows } = setup(t);
  let ready = false;
  const player = { ...options.player.forBoard(view.counts), prepare: () => ready ? undefined : async () => {
    db.exec('BEGIN; SELECT count(*) FROM decisions');
    ready = true;
  } };
  try {
    await assert.rejects(playTaskAsync({ ...options, player, text: turn(view, Date.now() + 120) }), /EXPIRED/);
    assert.equal(ready, true);
    assert.equal(rows().length, 1);
  } finally {
    if (ready) db.exec('ROLLBACK');
  }
});

test('读锁期间可以取消排队，单独投递也不能忽略任务区截止', async t => {
  const { db, options, rows } = setup(t);
  db.exec('BEGIN; SELECT count(*) FROM decisions');
  try {
    await assert.rejects(playTaskAsync({ ...options, text: turn(view, Date.now() + 45) }), /EXPIRED/);
    const control = new AbortController();
    const pending = playTaskAsync({ ...options, signal: control.signal });
    control.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(rows().length, 1);
  } finally {
    db.exec('ROLLBACK');
  }
});

test('八人不能把在场玩家的发言伪作晨间遗言，遗言日期须与已知死讯相符', () => {
  const brief = parseTask(opening(view)).brief;
  const extra = '### 第1夜出局遗言公开发言原文\n- 第1夜 2号遗言原文：“查杀3号。”\n';
  const text = turn(view).replace('## 六、本人记录', extra + '## 六、本人记录');
  assert.throws(() => parseTask(text, brief), /LAST_WORD_WINDOW/);
  const remaining = alive.filter(s => s !== 2);
  const dead = { ...view, day: 3, alive: remaining, options: [{ actionType: 'DAY_VOTE', targets: remaining }],
    events: [{ type: 'death', day: 1, seat: 2, phase: 'night', cause: 'night' },
      { type: 'speech', seat: 2, day: 1, lastWord: true, text: '查杀3号。' }] };
  const accepted = turn(dead);
  assert.equal(parseTask(accepted, brief).view.events.at(-1).phase, 'night');
  const forged = accepted.replaceAll('第1夜出局遗言', '第2夜出局遗言').replace('第1夜 2号遗言', '第2夜 2号遗言');
  assert.throws(() => parseTask(forged, brief), /LAST_WORD_WINDOW/);
  const excerpt = turn({ ...dead, events: [dead.events[1]] });
  assert.doesNotThrow(() => parseTask(excerpt, brief));
  assert.throws(() => parseTask(excerpt.replaceAll('第1夜', '第2夜'), brief), /LAST_WORD_WINDOW/);
});
