import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readTable } from '../core/evidence.mjs';
import { pairFeatures } from '../core/pair-weight.mjs';
import { ballotColumns, createVoteEstimator } from '../core/ballot-forecast.mjs';
import { createBallotProjector } from '../core/ballot-distribution.mjs';
import { standardEight } from '../core/board.mjs';
import { createClassifier } from '../core/cnn.mjs';
import { loadPlayer, rules } from '../adapters/dsh/local-model.mjs';
import { playTask } from '../adapters/dsh/player.mjs';
import { table } from '../evaluation/table.mjs';
import { replayPoints } from '../evaluation/scoring.mjs';

function tensor(size, entries = {}) {
  const data = Buffer.alloc(size * 4);
  for (const [i, value] of Object.entries(entries)) data.writeFloatLE(value, i * 4);
  return data.toString('base64');
}

// 虚构一层九通道网络。第九通道读前一个字、当前席号与常数，验证整组和尾部计算。
function sample(dim = 9) {
  const fields = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF', 'good', 'wolf', 'save', 'poison',
    'suspect', 'trust', 'vote', 'lean', 'conditional', 'reported', 'denied', 'withdraw'];
  const threshold = fields.map(k => k === 'good' ? 5 : null);
  const last = dim - 1;
  return { format: 'seat-cnn-v1', boardSize: 8, dim, alphabet: ['验'], fields, threshold,
    embedding: tensor(5 * dim, { [3 * dim + last]: 1, [4 * dim]: 2 }),
    layers: [{ dilation: 1, kernel: tensor(3 * dim * dim, { [last]: 1 }),
      bias: tensor(dim, { [last]: .25 }) }],
    head: tensor(dim * fields.length, { [last * fields.length + fields.indexOf('good')]: 2 }),
    bias: tensor(fields.length, { [fields.indexOf('poison')]: 60 }),
  };
}

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'tianyi-cnn-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'fixture.json');
  function save(data) {
    const bytes = Buffer.from(JSON.stringify(data));
    writeFileSync(file, bytes);
    return { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: createHash('sha256').update(bytes).digest('hex') };
  }
  return { directory, file, save };
}

test('合成权重与手算相符，归一化保留 UTF-16 位置，席位和数字串有界', () => {
  for (const dim of [8, 9, 16]) {
    const classify = createClassifier(sample(dim));
    const text = '灯💡验３号，验四号，验3号，验12号，验5号。';
    const hits = classify({ seat: 5, text });
    assert.deepEqual(hits, [
      { kind: 'good', score: 5.5, target: 3, anchor: [4, 5] },
      { kind: 'good', score: 5.5, target: 4, anchor: [8, 9] },
    ]);
    assert.deepEqual(hits.map(h => text.slice(...h.anchor)), ['３', '四']);
    assert.deepEqual(classify({ seat: 5, text: '3号验，验了55，验９号。' }), []);
    assert.throws(() => classify({ seat: 0, text }), /INVALID_SPEECH/);
    assert.throws(() => classify({ seat: 3, text: [] }), /INVALID_SPEECH/);
  }
});

test('拒绝错序、非法结构、错误张量和非有限权重，不执行模型中的文本', () => {
  for (const change of [
    m => { m.dim = 97; }, m => { m.fields.reverse(); }, m => { m.layers[0].dilation = 0; },
    m => { m.embedding = ''; }, m => { m.alphabet.push('验'); }, m => { m.threshold[0] = '0'; },
    m => { m.bias = tensor(m.fields.length, { 3: Infinity }); }, m => { m.layers = [null]; },
    m => { m.head = tensor(m.dim * m.fields.length, { 0: NaN }); }, m => { m.format = 'code'; },
  ]) {
    const bad = sample();
    change(bad);
    assert.throws(() => createClassifier(bad), /INVALID_SEMANTIC_MODEL/);
  }
});

test('只有同时给出本地文件和正确摘要才可启用，异常不透露路径和输入', t => {
  const { save, file, directory } = workspace(t);
  const config = save(sample());
  assert.equal(loadPlayer({}), rules);
  for (const env of [
    { TIANYI_SEMANTIC_FILE: file }, { TIANYI_SEMANTIC_SHA256: config.TIANYI_SEMANTIC_SHA256 },
    { ...config, TIANYI_SEMANTIC_FILE: 'relative' }, { ...config, TIANYI_SEMANTIC_FILE: 'https://invalid.invalid' },
    { ...config, TIANYI_SEMANTIC_SHA256: '' },
  ]) assert.throws(() => loadPlayer(env), { message: 'SEMANTIC_CONFIG' });
  for (const env of [{ ...config, TIANYI_SEMANTIC_SHA256: '0'.repeat(64) },
    { ...config, TIANYI_SEMANTIC_FILE: directory }, { ...config, TIANYI_SEMANTIC_FILE: file + '.none' }]) {
    assert.throws(() => loadPlayer(env), { message: 'INVALID_SEMANTIC_MODEL' });
  }
  const malformed = save({ private: 'synthetic' });
  assert.throws(() => loadPlayer(malformed), { message: 'INVALID_SEMANTIC_MODEL' });
  writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.throws(() => loadPlayer(config), { message: 'INVALID_SEMANTIC_MODEL' });
});

test('八人合成整局固定模型版本，换文件不能续局，恢复原件可重启、去重和逐题复算', t => {
  const { directory, save } = workspace(t);
  const config = save(sample());
  const player = loadPlayer(config);
  const game = table();
  const send = (text, runtime, sessionId = 'sample') =>
    playTask({ directory, sessionId, agentId: '90001', text, player: runtime });
  const brief = game.next().value.prompt;
  const first = send(brief, player);
  let step = game.next(first);
  const other = loadPlayer(save(sample(8)));
  assert.throws(() => loadPlayer(config), /INVALID_SEMANTIC_MODEL/);
  assert.throws(() => send(step.value.prompt, rules), /VERSION_MISMATCH/);
  assert.throws(() => send(step.value.prompt, other), /VERSION_MISMATCH/);
  const restored = loadPlayer(save(sample()));
  assert.deepEqual(player.versions, restored.versions);
  while (!step.done) {
    const { prompt } = step.value;
    const action = send(prompt, restored);
    assert(!action.audit && !action.versions);
    assert.equal(send(prompt, restored), null);
    step = game.next(action);
  }
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
  let records;
  try {
    records = db.prepare('SELECT kind,data FROM decisions ORDER BY id').all()
      .map(r => ({ kind: r.kind, ...JSON.parse(r.data) }));
  } finally { db.close(); }
  assert.equal(records.length, step.value.summary.accepted);
  assert(records.every(r => r.versions.semanticVersion === 'seat-cnn-v1:' + config.TIANYI_SEMANTIC_SHA256));
  const points = replayPoints(records, restored.decide);
  assert(points.length > 0);
  for (const p of points) {
    assert.equal(p.replay.audit.semanticVersion, restored.versions.semanticVersion);
    assert.deepEqual(p.original, p.replay);
  }
  assert.deepEqual(send(brief, other, 'new-game'), first);
  assert.deepEqual(send(brief, rules, 'rollback'), first);
});

test('十二人权重逐席汇总到完整目标，接入不支持的板型在开局前拒绝', t => {
  const data = { ...sample(), boardSize: 12 };
  const fn = createClassifier(data);
  const text = '我验十号，验１１号，验十二号，验二十一号。';
  const output = fn({ seat: 9, text });
  assert.deepEqual(output.map(x => x.target), [10, 11, 12]);
  assert.deepEqual(output.map(x => text.slice(...x.anchor)), ['十', '１１', '十二']);
  assert.equal(fn.boardSize, 12);
  assert.throws(() => createClassifier({ ...data, boardSize: 7 }), /INVALID_SEMANTIC_MODEL/);
  const { save } = workspace(t);
  assert.throws(() => loadPlayer(save(data)), /INVALID_SEMANTIC_MODEL/);
  delete data.boardSize;
  assert.throws(() => loadPlayer(save(data)), /INVALID_SEMANTIC_MODEL/);
});

test('真实分类器将超过各自阈值的冲突都交给理解层，不按遍历顺序决定立场和票向', () => {
  const data = sample(8);
  data.head = tensor(8 * data.fields.length);
  data.bias = tensor(data.fields.length);
  data.threshold = data.fields.map(k => ['SEER', 'HUNTER', 'vote', 'good', 'wolf', 'suspect', 'trust'].includes(k) ? 0 : null);
  const classify = createClassifier(data);
  for (const text of ['投4还是投5', '投5还是投4']) {
    const table = readTable({ day: 1, events: [{ type: 'speech', seat: 3, day: 1, text }] }, classify);
    assert.deepEqual(table.tentative, {});
    assert.deepEqual(table.claims, {});
    assert.deepEqual(table.signals, []);
    assert.equal(table.statements.length, 12);
    assert(table.statements.every(s => s.estimate.conflict));
  }
});

test('双狼权重与语义摘要成对，平民首投生效且整局不能更换', t => {
  const { directory, save } = workspace(t);
  const semantic = save(sample());
  const pure = loadPlayer(semantic);
  const file = join(directory, 'pairs.json');
  const data = { version: 'pair-logit-v2', board: { players: 8, wolves: 2, villagers: 3 },
    semantic: true, semanticVersion: pure.versions.semanticVersion,
    coefficients: Object.fromEntries(pairFeatures.map(k => [k, 0])) };
  const savePair = data => {
    const bytes = Buffer.from(JSON.stringify(data));
    writeFileSync(file, bytes);
    return { TIANYI_PAIR_FILE: file, TIANYI_PAIR_SHA256: createHash('sha256').update(bytes).digest('hex') };
  };
  const broken = savePair({ ...data, semanticVersion: 'seat-cnn-v1:' + 'f'.repeat(64) });
  assert.throws(() => loadPlayer({ ...semantic, ...broken }), /INVALID_PAIR_MODEL/);
  assert.throws(() => loadPlayer({ ...semantic, TIANYI_PAIR_FILE: file }), /PAIR_CONFIG/);
  assert.throws(() => loadPlayer(broken), /PAIR_CONFIG/);
  const pair = savePair(data);
  assert.throws(() => loadPlayer({ ...semantic, ...broken }), /INVALID_PAIR_MODEL/);
  const player = loadPlayer({ ...semantic, ...pair });
  const game = table({ role: 'VILLAGER' });
  const send = (prompt, player) => playTask({ directory, sessionId: 'combo', agentId: '90001', text: prompt, player });
  let step = game.next();
  step = game.next(send(step.value.prompt, player));
  assert.throws(() => send(step.value.prompt, pure), /VERSION_MISMATCH/);
  const other = savePair({ ...data, coefficients: { ...data.coefficients, [pairFeatures[0]]: .2 } });
  assert.throws(() => send(step.value.prompt, loadPlayer({ ...semantic, ...other })), /VERSION_MISMATCH/);
  const restarted = loadPlayer({ ...semantic, ...savePair(data) });
  while (!step.done) {
    const { prompt } = step.value;
    const action = send(prompt, restarted);
    assert(!action.audit && !action.pair && !JSON.stringify(action).includes(pair.TIANYI_PAIR_SHA256));
    assert.equal(send(prompt, restarted), null);
    step = game.next(action);
  }
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
  try {
    const records = db.prepare('SELECT kind,data FROM decisions ORDER BY id').all()
      .map(r => ({ kind: r.kind, ...JSON.parse(r.data) }));
    const version = 'pair-logit-v2:' + pair.TIANYI_PAIR_SHA256;
    assert(records.every(r => r.versions.pairVersion === version));
    const points = replayPoints(records, player.decide);
    assert(points.some(p => p.replay.audit.pair.applied));
    assert(points.some(p => !p.replay.audit.pair.applied));
    for (const { original, replay, view } of points) {
      assert.deepEqual(original, replay);
      assert.equal(replay.audit.pair.version, version);
      if (replay.audit.pair.applied) {
        assert.equal(view.round, 1);
        assert.equal(Object.keys(replay.audit.pair.logits).length, 28);
        assert(Object.values(replay.audit.pair.logits).every(x => x === 0));
        assert.equal(replay.audit.roleCertainty[view.selfSeat].wolf, false);
      } else {
        const old = pure.decide(view);
        assert.deepEqual(replay.action, old.action);
        assert.deepEqual(replay.audit.wolfProbabilities, old.audit.wolfProbabilities);
      }
    }
  } finally { db.close(); }
});

test('整桌首投预测只使用已绑定的编码器和当日公开发言，不能跨日复用', () => {
  const bytes = Buffer.from(JSON.stringify(sample()));
  const model = { version: 'public-ballot-1', boardSize: 8, round: 1, temp: 1, threshold: 0.6,
    names: [...ballotColumns], trees: [[ballotColumns.indexOf('self'), 0.5, 0, 5]],
    cnnSha256: createHash('sha256').update(bytes).digest('hex') };
  const estimate = createVoteEstimator(model, bytes);
  const alive = [2, 3, 4];
  const day = { day: 1, alive, speeches: [{ seat: 2, text: '验3号' }] };
  const result = estimate(day);
  assert.deepEqual(result.predictions, { 2: 2 });
  assert.equal(result.day, 1);
  assert.equal(Object.keys(result.probabilities).length, alive.length);
  for (const row of Object.values(result.probabilities)) {
    assert(Math.abs(Object.values(row).reduce((a, b) => a + b) - 1) < 1e-12);
  }
  const bad = Buffer.from(JSON.stringify(sample(10)));
  assert.throws(() => createVoteEstimator(model, bad), /INVALID_VOTE_MODEL/);
  assert.throws(() => createVoteEstimator(model), /INVALID_VOTE_MODEL/);
  const second = { counts: standardEight, selfSeat: 2, role: 'VILLAGER', day: 2, phase: 'day', round: 1,
    pk: false, pkSeats: [], alive, events: [], options: [{ actionType: 'DAY_VOTE', targets: alive }] };
  assert.throws(() => createBallotProjector()(second, result), /窗口/);
  bytes.fill(0);
  model.trees.length = 0;
  for (const patch of [{ private: true }, { day: 2 }, { afterVote: true }, { round: 2 }, { lastWord: true }]) {
    assert.deepEqual(estimate({ ...day, speeches: [...day.speeches, { seat: 3, text: '验4号', ...patch }] }), result);
  }
  assert.deepEqual(estimate({ ...day, speeches: [...day.speeches, ...day.speeches] }).predictions, {});
});

test('卷积头按格式和完整字段校验，旧十二席权重与守卫布局都可回放', () => {
  const legacy = { ...sample(), boardSize: 12 };
  const speech = { text: '我是守卫，我验十二号，信十号。', seat: 11, lastWord: true };
  assert.deepEqual(createClassifier(legacy)(speech).map(m => [m.kind, m.target]), [['good', 12]]);
  const fields = [...legacy.fields];
  fields.splice(5, 0, 'GUARD');
  const model = { ...legacy, format: 'seat-cnn-v2', fields,
    threshold: fields.map(k => ['GUARD', 'vote', 'trust'].includes(k) ? 0 : null),
    bias: tensor(fields.length), head: tensor(legacy.dim * fields.length) };
  const hits = createClassifier(model)(speech);
  assert.deepEqual(hits.map(m => [m.kind, m.target]), [['GUARD', 0], ['trust', 12], ['trust', 10]]);
  for (const change of [{ boardSize: 8 }, { format: legacy.format }, { fields: legacy.fields },
    { head: legacy.head }, { fields: fields.toReversed() }, { threshold: legacy.threshold }]) {
    assert.throws(() => createClassifier({ ...model, ...change }), /INVALID_SEMANTIC_MODEL/);
  }
});
