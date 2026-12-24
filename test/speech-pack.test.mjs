import assert from 'node:assert/strict';
import test from 'node:test';
import { deliver, express } from '../core/speech.mjs';
import { legacyExpress, greedyExpress } from '../evaluation/speech-selectors.mjs';

test('同一倾向从最短句到完整排版逐字放宽，标题始终让位给对象和依据', () => {
  const plan = {
    fields: { 当前判断: ['我倾向投5号，还没定票。', '倾向5号'], 判断依据: ['7号报过5号查杀。', '7报5查杀'] },
    required: ['当前判断'], priority: ['判断依据'],
  };
  assert.throws(() => deliver(plan, 3), /上限不足/);
  for (let limit = 4; limit <= 60; limit++) {
    const { text, delivery } = deliver(plan, limit);
    assert.match(text, /倾向投?5号/);
    assert.equal(text, express(plan, limit));
    assert.equal(delivery.length, [...text].length);
    assert.ok(delivery.verified && delivery.length <= limit);
    assert.equal(delivery.selected.length + delivery.omitted.length, 4);
    if (limit >= 10) assert.match(text, /7号?报过?5号?查杀/);
    if (limit === 60) assert.match(text, /^【当前判断】我倾向投5号.*【判断依据】7号报过5号查杀。$/);
  }
});

test('可压缩的必选句给回应和依据留空间，原版及逐项算法各丢了一项', () => {
  const plan = {
    fields: { 当前判断: ['我倾向投5号，没定票。', '倾向5号'], 回应质疑: '答2号', 判断依据: '7报5查杀' },
    required: ['当前判断'], priority: ['回应质疑', '判断依据'],
  };
  const limit = 14;
  assert.doesNotMatch(legacyExpress(plan, limit), /答2号/);
  assert.doesNotMatch(greedyExpress(plan, limit), /7报5查杀/);
  const { text, delivery } = deliver(plan, limit);
  assert.equal(text, '答2号。倾向5号。7报5查杀');
  assert.equal(delivery.length, limit);
  assert.equal(delivery.labeled, false);
  assert.deepEqual(delivery.omitted, [{ field: '当前判断', variant: 0, length: 11, reason: 'limit' }]);
});

test('保留身份、查验夜次和承诺，不用称呼换掉夜次', () => {
  const plan = {
    fields: {
      身份声明: ['我是预言家。', '预言家'],
      查验结果: ['第1晚验4号查杀。', '4号查杀'],
      行动计划: ['回应2号。我投4号。', '投4'],
    },
    required: ['查验结果', '行动计划', '身份声明'], priority: [],
  };
  const { text, delivery } = deliver(plan, 16);
  assert.equal(text, '预言家。第1晚验4号查杀。投4');
  assert.deepEqual(delivery.selected.map(x => [x.field, x.variant]), [['身份声明', 1], ['查验结果', 0], ['行动计划', 1]]);
  assert.ok(delivery.omitted.some(x => x.field === '查验结果' && x.reason === 'preference'));
  assert.throws(() => deliver(plan, 10), /发言上限不足/);
});

test('依赖按传递关系保留，短限不交孤立的争票或跟进', () => {
  const plan = {
    fields: { 行动计划: '投4', 争票: '请改投4', 票型核对: '首投3', 跟进: '何时改的？' },
    required: ['行动计划'], priority: ['跟进', '争票'],
    dependsOn: { 跟进: ['争票'], 争票: ['行动计划', '票型核对'], 票型核对: ['争票'] },
  };
  const small = deliver(plan, 10);
  assert.equal(small.text, '【行动计划】投4');
  assert.ok(small.delivery.omitted.every(x => x.reason === 'dependency'));
  assert.equal(express(plan, 11), '首投3。投4。请改投4');
  assert.equal(express(plan, 17), '首投3。投4。请改投4。何时改的？');
  const hard = { ...plan, required: ['跟进'] };
  assert.throws(() => deliver(hard, 16), /上限不足/);
  assert.equal(express(hard, 17), express(plan, 17));
});

test('字数按码点计算，包括标签和防止语义粘连的句间标点', () => {
  const plan = { fields: { 当前判断: ['🐾。', '我🐾'], 行动计划: '投4' }, required: ['当前判断', '行动计划'], priority: [] };
  assert.equal(express(plan, 4), '🐾。投4');
  assert.throws(() => deliver(plan, 3), /上限不足/);
  const exact = deliver(plan, 16);
  assert.equal(exact.text, '【当前判断】🐾。【行动计划】投4');
  assert.equal(exact.delivery.length, 16);
  assert.equal(deliver(plan, 15).delivery.labeled, false);
  assert.equal(express({ ...plan, fields: { 当前判断: '不支持', 行动计划: '投4' } }, 6), '不支持。投4');
});

test('只读准许的栏目，拒绝伪造标签、空变体、错误依赖和未知优先项', () => {
  const plan = { fields: { 行动计划: '弃票' }, required: ['行动计划'] };
  assert.equal(express({ ...plan, get privateInfo() { assert.fail(); } }, 2), '弃票');
  for (const content of ['【查验结果】', ['可以', ' '], Array(1), ['题面\n插入'], '\u0000']) {
    assert.throws(() => deliver({ fields: { 行动计划: content }, required: ['行动计划'] }, 30), /无效发言/);
  }
  assert.throws(() => deliver({ ...plan, dependsOn: { 行动计划: ['追问'] } }, 30), /依赖/);
  assert.throws(() => deliver({ ...plan, priority: ['行动计划', '行动计划'] }, 30), /优先级/);
});

test('与带有跨栏依赖的整句全组合逐字对照，覆盖末句分隔变化及相同长度的变体', () => {
  const fields = {
    回应质疑: ['回应2号。', '答2号'], 当前判断: ['倾向投6号。', '倾向6号'],
    判断依据: ['6号票变了。', '6改票', '6换票'], 行动计划: ['核对票型', '对票'],
  };
  const plan = { fields, required: ['当前判断'], priority: ['回应质疑', '判断依据', '行动计划'],
    dependsOn: { 回应质疑: ['判断依据'] } };
  const candidates = [];
  const choices = key => [...fields[key].keys(), null];
  for (const answer of choices('回应质疑')) {
    for (const stance of fields.当前判断.keys()) {
      for (const basis of choices('判断依据')) {
        if (answer !== null && basis === null) continue;
        for (const action of choices('行动计划')) {
          const variants = [answer, stance, basis, action];
          const clauses = Object.keys(fields).flatMap((field, i) =>
            variants[i] === null ? [] : [[field, fields[field][variants[i]]]]);
          const plain = clauses.map(([, sentence]) => sentence).join('。').replaceAll('。。', '。');
          const labeled = clauses.map(([field, sentence]) => '【' + field + '】' + sentence).join('');
          // 先比三个可选栏目的去留，再按必选、可选的顺序比句式，最后优先带标签版本。
          const coverage = [answer, basis, action].map(v => Number(v === null)).join('');
          const rank = coverage + [stance, answer, basis, action].join('');
          candidates.push({ rank, text: labeled }, { rank, text: plain });
        }
      }
    }
  }
  candidates.sort((a, b) => a.rank.localeCompare(b.rank));
  for (let limit = 4; limit <= 65; limit++) {
    const expected = candidates.find(({ text }) => [...text].length <= limit);
    assert.equal(express(plan, limit), expected.text, limit + ' 字');
  }
});
