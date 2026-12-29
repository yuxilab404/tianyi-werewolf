import assert from 'node:assert/strict';
import test from 'node:test';
import { eightSeats as alive, standardEight as counts } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { assessStance } from '../core/stance.mjs';

const view = { selfSeat: 3, role: 'VILLAGER', day: 2, phase: 'day', round: 1, counts, alive,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], events: [] };
const plan = { actionType: 'DAY_SPEAK', self: 3, target: 4, point: { kind: 'question' }, probe: true };
const talk = (seat, text, day = 2) => ({ type: 'speech', seat, text, day, round: 1 });
const vote = (seat, target, round = 1) => ({ type: 'vote', seat, target, day: 1, round });
const table = (...events) => readTable({ ...view, events });
const row = (target, score, own = score, support = 0) => ({ target, score, own, support });
const sources = (top, next, ...rest) => ({ compare: () => [top, next, ...rest],
  tied: () => top.score === next.score });
const ahead = sources(row(4, .5), row(7, .4));
const text = result => [...result.basis ?? [], ...result.condition ?? []].join('');

test('同分只靠轮序与只靠预测票领先，均不凭排序点人', () => {
  const tie = assessStance(view, plan, table(), sources(row(4, 1), row(7, 1), row(2, 1)));
  assert.deepEqual(tie.ties, [7, 2]);
  assert.deepEqual(tie.drivers, ['seat-order']);
  const forecast = assessStance(view, plan, table(), sources(row(4, 1.045, 1, 1), row(7, 1)));
  assert.deepEqual(forecast.drivers, ['predicted-support']);
  assert.match(text(forecast), /估计票/);
  for (const result of [tie, forecast]) {
    assert.equal(result.strength, 'none');
    assert.equal(result.topicSeat, null);
    assert.doesNotMatch(text(result), /号|承诺|定票|查杀/);
  }
});

test('去掉预测支持后还有其他并列者，不把前两席的差异当成唯一领先', () => {
  const result = assessStance(view, plan, table(), sources(row(4, 1.2, 1, 3), row(7, 1.1, .9, 2), row(2, 1)));
  assert.equal(result.strength, 'none');
  assert.equal(result.alternatives.length, 2);
});

test('可区分但无公开指控依据时只给关注、具体缺口和改判条件，狼队私有偏好不点人', () => {
  const evidence = table(talk(7, '我是平民。'), { ...talk(4, '我投8号。'), private: true });
  const info = { get privateInfo() { assert.fail('不能直接读取夜间记录'); } };
  const result = assessStance(Object.assign(Object.create(info), view), plan, evidence, ahead);
  assert.equal(result.strength, 'attention');
  assert.equal(result.topicSeat, 4);
  assert.equal(result.pledge, null);
  assert.match(result.basis[0], /7号.*自述.*单独指向4号/);
  assert.deepEqual(result.evidenceRefs, [0]);
  assert.match(result.condition[0], /若4号.*投票.*重新考虑/);
  assert.doesNotMatch(text(result), /8号|我投|查杀|金水|估值|概率|0\.5/);
  const wolf = assessStance({ ...view, role: 'WOLF' }, plan, evidence, ahead);
  assert.equal(wolf.strength, 'none');
  assert.doesNotMatch(text(wolf), /号|同伴|刀|神职/);
});

test('可引用集合只说明核实到哪些席位，不能靠它断言自报身份的人数', () => {
  const evidence = table(talk(7, '我是平民。'), talk(6, '我是猎人。'), talk(7, '我还是平民。'));
  for (const partial of [
    { ...evidence, claims: { 7: 'VILLAGER' } },
    { ...evidence, statements: evidence.statements.filter(s => s.actor === 7) },
  ]) {
    const stance = assessStance(view, plan, partial, ahead);
    assert.match(stance.basis[0], /7号.*自述/);
    assert.doesNotMatch(text(stance), /另有|人自报|6号|只有/);
    assert.equal(stance.evidenceRefs.length, 1);
  }
});

test('回查同一轮已生效的定票和实投，保留原始下标、轮次和弃票', () => {
  const evidence = table(talk(5, '未来', 3), talk(4, '我投2号。', 1), vote(4, null));
  const point = { kind: 'switch', eventIndex: 2 };
  const result = assessStance(view, { ...plan, lean: true, point }, evidence, ahead);
  assert.equal(result.strength, 'lean');
  assert.deepEqual(result.evidenceRefs, [1, 2]);
  for (const basis of result.basis) assert.match(basis, /4号第1天首投说投2号，实际弃票/);
  const another = table(talk(5, '未来', 3), talk(4, '我投2号。', 1), vote(4, 7, 2));
  const invalid = assessStance(view, { ...plan, lean: true, point }, another, ahead);
  assert.equal(invalid.strength, 'attention');
  assert.doesNotMatch(text(invalid), /说投|改票/);
});

test('条件被省略的模型票向不能公开转成承诺、改票或自相矛盾', () => {
  const events = [talk(4, '我投6号。', 1), vote(4, 7)];
  const evidence = readTable({ ...view, events }, () =>
    ['conditional', 'vote'].map(kind => ({ kind, target: 6, anchor: [2, 3], score: .98 })));
  assert.equal(evidence.confirmed.ballots[0].promised, null);
  const result = assessStance(view, { ...plan, lean: true, point: { kind: 'switch', eventIndex: 1 } },
    evidence.confirmed, ahead);
  assert.equal(result.strength, 'attention');
  assert.doesNotMatch(text(result), /6号|7号|说投|改票/);
});

test('本人报金水又表明要投同席可查证，撤票、软倾向和引述不冒充承诺', () => {
  const result = assessStance(view, plan, table(talk(4, '我验6号是好人。我投6号。')), ahead);
  assert.equal(result.strength, 'attention');
  assert.match(result.basis[0], /4号报6号金水.*说要投6号/);
  assert.deepEqual(result.evidenceRefs, [0]);
  for (const statement of ['我投6号。我不投6号。', '我倾向投6号。', '7号说他投6号。']) {
    const evidence = table(talk(4, '我验6号是好人。' + statement));
    const withheld = assessStance(view, plan, evidence, ahead);
    assert.doesNotMatch(text(withheld), /金水|说要投/);
  }
});

test('核实报验与反证，别人的查杀不晋升为本席承诺', () => {
  const point = { kind: 'accused', by: 2 };
  const accuser = talk(2, '我验4号是狼。');
  const accusation = assessStance(view, { ...plan, lean: true, point }, table(accuser), ahead);
  assert.equal(accusation.strength, 'lean');
  assert.equal(accusation.pledge, null);
  assert.match(accusation.basis[0], /2号报过4号查杀/);
  const conflict = assessStance(view, { ...plan, point: { kind: 'conflict', by: 2, against: 7 } },
    table(accuser, talk(7, '我验4号是好人。')), ahead);
  assert.equal(conflict.strength, 'attention');
  assert.deepEqual(conflict.evidenceRefs, [0, 1]);
  assert.match(conflict.basis[0], /2号报4号查杀.*7号.*金水.*冲突/);
  const counter = assessStance(view, { ...plan, point }, table(accuser),
    { ...ahead, estimate: () => ({ certain: { wolf: false } }) });
  assert.equal(counter.strength, 'none');
  assert.doesNotMatch(text(counter), /4号|金水|查杀/);
});

test('选中报验者时核对被验对象和双方说法，退水后不再引用', () => {
  const first = talk(4, '我是预言家。我验6号是好人。');
  const second = talk(2, '我是预言家。我验6号是狼。');
  const result = assessStance(view, plan, table(first, second), ahead);
  assert.equal(result.topicSeat, 4);
  assert.equal(result.strength, 'attention');
  assert.match(result.basis[0], /2号报6号查杀.*4号.*金水.*冲突/);
  const withdrawn = assessStance(view, plan, table(first, second, talk(2, '我退水。')), ahead);
  assert.doesNotMatch(text(withdrawn), /查杀|金水|冲突/);
});

test('报验和票向来自同一段原话时，不把预测支持多算为一条公开论据', () => {
  const evidence = table(talk(2, '我是预言家。我验4号是狼。我投4号。'));
  const point = { kind: 'accused', by: 2 };
  const queries = { ...sources(row(4, 1.1, 1, 1), row(7, .9)), prediction: seat => seat === 2 ? 4 : undefined };
  const result = assessStance(view, { ...plan, lean: true, point }, evidence, queries);
  assert.equal(result.strength, 'lean');
  assert.deepEqual(result.sharedRefs, [0]);
  assert.deepEqual(result.evidenceRefs, [0]);
  assert.ok(result.drivers.includes('shared-source'));
  assert.match(text(result), /2号报过4号查杀/);
  assert.doesNotMatch(text(result), /投4号|支持|合票/);
});

test('首位、PK 与查杀保留既有权限，无需比较候选', () => {
  const queries = { compare() { assert.fail('这些窗口不比较候选'); } };
  const hit = { ...plan, checkedWolf: true, probe: false, committed: true };
  assert.equal(assessStance(view, { ...plan, point: { kind: 'opening' } }, table(), queries).strength, 'none');
  assert.equal(assessStance({ ...view, pk: true }, hit, table(), queries).pledge, null);
  const seer = assessStance({ ...view, role: 'SEER' }, hit, table(), queries);
  assert.equal(seer.strength, 'pledge');
  assert.equal(seer.pledge, 4);
});
