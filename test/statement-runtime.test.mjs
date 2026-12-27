import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { speechTokens } from '../core/seat-text.mjs';
import { statementTokenizer, wrapStatement } from '../adapters/dsh/statement.mjs';
import { statementFixture } from './evidence-fixtures.mjs';

const say = (text, seat = 3) => ({ type: 'speech', day: 1, round: 1, text, seat });
const view = (counts, ...events) => ({ counts, events, selfSeat: 1, day: 1, round: 1, phase: 'day',
  options: [{ actionType: 'DAY_SPEAK' }] });
const model = (size, fn = () => []) => ({ semanticVersion: 'origin',
  classify: Object.assign(fn, { boardSize: size, ...(size === 12 && { voteSource: 'rules' }) }) });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'ty-statement-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return statementFixture(folder, [8, 12]);
}

test('整段分词保留数字，排除本席和板外编号，超长发言不得截掉句尾', () => {
  const vocab = '[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n11\n2\n号\n1\n##2\n';
  const encode = size => statementTokenizer(vocab, size);
  const input = say('十一号 １２号2号102号', 2);
  const twelve = encode(12)(input);
  assert.deepEqual(twelve.ids, [2, 5, 7, 8, 9, 7, 6, 7, 1, 7, 3]);
  assert.deepEqual(twelve.slots, [0, 11, 0, 12, 12, 0, 0, 0, 0, 0, 0]);
  assert(encode(8)(input).slots.every(x => x === 0));
  assert.equal(encode(12)(say('号'.repeat(318))).ids.length, 320);
  for (const text of ['号'.repeat(319), '[PAD]我投2号', '2a4']) assert.equal(encode(12)(say(text)), undefined);
});

test('两板整段模型绑定原语义、板型、完整清单及文件摘要', t => {
  const env = fixture(t);
  const base = model(8);
  assert.equal(wrapStatement({}, 8, base).classify, base.classify);
  assert.throws(() => wrapStatement(env, 8, null), /STATEMENT_CONFIG/);
  assert.throws(() => wrapStatement({ ...env, TIANYI_EIGHT_STATEMENT_FILE: 'relative' }, 8, base), /STATEMENT_CONFIG/);
  assert.throws(() => wrapStatement({ ...env, TIANYI_EIGHT_STATEMENT_FILE: env.TIANYI_TWELVE_STATEMENT_FILE,
    TIANYI_EIGHT_STATEMENT_SHA256: env.TIANYI_TWELVE_STATEMENT_SHA256 }, 8, base), /INVALID_STATEMENT_MODEL/);
  assert.throws(() => wrapStatement({ ...env, TIANYI_EIGHT_STATEMENT_SHA256: '0'.repeat(64) }, 8, base),
    /INVALID_STATEMENT_MODEL/);
  const loaded = wrapStatement(env, 8, base);
  assert.equal(loaded.semanticVersion, 'origin+statement-v2:' + env.TIANYI_EIGHT_STATEMENT_SHA256);
  writeFileSync(join(dirname(env.TIANYI_EIGHT_STATEMENT_FILE), 'model.onnx'), 'wrong');
  assert.throws(() => loaded.classify(say('我验2号')), /STATEMENT_INFERENCE_FAILED/);
  assert.throws(() => wrapStatement(env, 8, base), /INVALID_STATEMENT_MODEL/);
});

test('训练分词与原文席号边界不一致时保留原查杀，不用缺槽分数否定本人报验', t => {
  const env = fixture(t);
  for (const [size, counts, variants] of [
    [8, standardEight, ['二 号', '二　号', '2 号']],
    [12, standardTwelve, ['1 2号', '１　２号', '十 二号']],
  ]) {
    const base = model(size, ({ text }) => {
      const { target, start, end } = speechTokens(text, size).find(m => m.target);
      return [{ kind: 'wolf', target, anchor: [start, end], score: 1 }];
    });
    const loaded = wrapStatement(env, size, base);
    for (const name of variants) {
      const speech = say('我验' + name + '查杀。');
      const prior = base.classify(speech);
      assert.deepEqual(loaded.classify(speech).filter(m => m.kind === 'wolf'), prior, name);
      const v = view(counts, speech);
      assert.deepEqual(readTable(v, loaded.classify).confirmed.signals,
        readTable(v, base.classify).confirmed.signals, name);
    }
  }
});

test('合成整段头只替换适用的身份估计，查杀需要原锚点，金水冲突仍交给核心', async t => {
  const env = fixture(t);
  const base = model(8, ({ text }) => {
    const found = (kind, target) => ({ kind, target, anchor: [text.indexOf(target), text.indexOf(target) + 1], score: .99 });
    return [found('wolf', 2), found('wolf', 4), found('wolf', 6), found('good', 6), found('suspect', 4)];
  });
  const loaded = wrapStatement(env, 8, base);
  const speech = say('2号、4号和6号');
  const current = view(standardEight, speech);
  await loaded.prepare(current)({ async: true, remaining: 5000 });
  assert.equal(loaded.prepare(current), undefined);
  assert.deepEqual(loaded.classify(speech).map(m => [m.kind, m.target]),
    [['wolf', 2], ['wolf', 6], ['good', 6], ['suspect', 4], ['VILLAGER', 0]]);
  const twelve = wrapStatement(env, 12, model(12));
  assert.equal(twelve.classify.voteSource, 'rules');
  const table = readTable(view(standardTwelve, say('我是女巫，我验2号查杀。')), twelve.classify);
  assert.deepEqual(table.claims, { 3: 'WITCH' });
  assert.deepEqual(table.confirmed.claims, { 3: 'WITCH' });
  assert(!table.confirmed.statements.some(s => s.kind === 'checkWolf'));
  assert.deepEqual(twelve.classify(speech).map(m => m.kind), ['GUARD', 'VILLAGER']);
});

test('整段命中不能把引述、否定或撤回的查杀当成可公开举证的报验', t => {
  const env = fixture(t);
  const base = model(8, ({ text }) => [{ kind: 'wolf', target: 2,
    anchor: [text.indexOf('2'), text.indexOf('2') + 1], score: .98 }]);
  const loaded = wrapStatement(env, 8, base);
  const current = view(standardEight, say('我验2号查杀。', 4), say('4号说：“我验2号查杀。”', 5),
    say('我没说过我验2号查杀。', 6), say('我验2号查杀。我收回查杀。', 7));
  loaded.prepare(current)({ async: false });
  const table = readTable(current, loaded.classify);
  assert.deepEqual(table.confirmed.signals.filter(s => s.kind === 'checkWolf').map(s => s.actor), [4]);
  assert.deepEqual(table.confirmed.claims, {});
});

test('只缓存本席当前可见发言，重复窗口与板型作用域不触发多余推理', async t => {
  const env = fixture(t);
  const scope = { ...env, TIANYI_TWELVE_SEMANTIC_SCOPE: 'skills-v1' };
  const budgets = [];
  const { prepare } = wrapStatement(scope, 12, model(12), v => v.testEvidence && (b => budgets.push(b.remaining)));
  const current = view(standardTwelve, say('我是平民。'));
  assert.equal(prepare(current), undefined);
  prepare({ ...current, testEvidence: true })({ remaining: 90 });
  assert.deepEqual(budgets, [90]);
  const skill = { ...current, day: 2, options: [{ actionType: 'GUARD_ACT' }] };
  const hidden = [{ ...say('2号'), private: true }, { ...say('11号'), day: 3 }];
  assert.equal(prepare({ ...skill, events: hidden }), undefined);
  await prepare({ ...skill, testEvidence: true })({ async: true, remaining: 5000 });
  assert(budgets[1] > 0 && budgets[1] < 5000);
  assert.equal(prepare({ ...skill, events: [...current.events, ...hidden] }), undefined);
  assert.equal(typeof prepare({ ...skill, events: [say('11号')] }), 'function');
});

test('新推理遵守截止和取消，未完成时不缓存，单板并发有上限', async t => {
  const env = fixture(t);
  const { prepare } = wrapStatement(env, 8, model(8));
  const current = view(standardEight, say('我投2号'));
  const job = prepare(current);
  assert.throws(() => job({ remaining: 0 }), /EXPIRED/);
  const controller = new AbortController();
  const work = job({ async: true, signal: controller.signal });
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(typeof prepare(current), 'function');
  const a = job({ async: true }), b = job({ async: true });
  assert.throws(() => job({ async: true }), /STATEMENT_BUSY/);
  await Promise.all([a, b]);
  assert.equal(prepare(current), undefined);
});
