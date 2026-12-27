import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { infer } from '../core/worlds.mjs';
import { twelveEvidence } from '../core/twelve-likelihood.mjs';

const say = (text, day = 2, seat = 2) => ({ type: 'speech', day, seat, text, round: 1 });
const view = (events, counts = standardEight) => ({
  selfSeat: 1, role: 'VILLAGER', day: 3, round: 1, phase: 'day', sheriffSeat: null,
  counts, alive: seatsFor(counts), events, privateInfo: {}, limits: { voteReason: 120 },
  options: [{ actionType: 'DAY_VOTE', targets: seatsFor(counts) }],
});
const model = ({ text }) => [...text.matchAll(/(\d+)号(查杀|金水)/gu)].map(m => ({
  kind: m[2] === '查杀' ? 'wolf' : 'good', target: +m[1], score: 0.97, anchor: [m.index, m.index + m[1].length],
}));
const hit = '首夜我验3号查杀。';
const seer = '我是预言家。';
const first = say(seer + hit, 1);
const rival = say(seer, 1, 3);
const repeat = say(hit);
const report = ({ signals }) => signals.filter(s => s.kind === 'checkWolf' || s.kind === 'checkGood')
  .map(s => [s.eventIndex, s.night, s.target, s.kind]);
const checked = ({ claimEvidence }) => claimEvidence.find(s => s.seat === 3).checked;
const run = (events, classify) => {
  const state = view(events);
  return infer(state, readTable(state, classify), [], true);
};

test('八人补跳顺序用当前同一报验的有效起点，审计仍指向最新出处', () => {
  const hidden = { ...say('我撤回首夜的查验。', 1), private: true };
  const initial = [hidden, first, first, rival];
  const before = decide(view(initial));
  const after = decide(view([...initial, repeat, say('我再说一遍。' + hit, 3)]));
  assert.equal(checked(before.audit), true);
  assert.equal(checked(after.audit), true);
  assert.deepEqual(after.audit.wolfProbabilities, before.audit.wolfProbabilities);
  assert.deepEqual(after.audit.roleCertainty, before.audit.roleCertainty);
  assert.deepEqual(after.action, before.action);
  assert.deepEqual(report(after.audit.evidence), [[5, 1, 3, 'checkWolf']]);
  assert.deepEqual(after.audit.evidence.statements.filter(s => s.kind === 'checkWolf')
    .map(s => s.eventIndex), [1, 4, 5]);
  assert.ok(after.audit.evidence.statements.every(s => !Object.hasOwn(s, 'source')));
});

test('八人补跳不借已撤回、反口、未认领或另一夜的旧报验，未标夜次不补全', () => {
  for (const classify of [undefined, model]) {
    const trial = (...events) => checked(run(events, classify));
    assert.equal(trial(first, rival, repeat), true);
    assert.equal(trial(first, rival, say('前晚我验3号查杀。')), true);
    assert.equal(trial(first, rival, say('第二夜我验3号查杀。')), false);
    assert.equal(trial(first, rival, say('我验3号查杀。')), false);
    assert.equal(trial(say(seer + '我验3号查杀。', 1), rival, say('我验3号查杀。')), true);
    assert.equal(trial(first, rival, say('第二夜我验4号金水。'), say(hit, 3)), true);
    assert.equal(trial(first, rival, say('我撤回第二夜的查验。'), say(hit, 3)), true);
    assert.equal(trial(first, rival, say('我撤回首夜的查验。'), say(hit, 3)), false);
    assert.equal(trial(first, rival, say('我撤回首夜的查验。' + hit)), false);
    assert.equal(trial(first, rival, say('我收回昨天公布的查验。'), say(hit, 3)), false);
    assert.equal(trial(first, rival, say('我收回今天公布的查验。'), say(hit, 3)), true);
    assert.equal(trial(first, rival, say('首夜我验4号金水。'), say(hit, 3)), false);
    assert.equal(trial(first, rival, say('首夜我验4号金水。'), say('我更正：' + hit, 3)), false);
    assert.equal(trial(first, rival, say('我更正：首夜我验3号金水。'), say('我更正：' + hit, 3)), false);
    assert.equal(trial(say(seer + '我验3号查杀。', 1), rival, say('我验3号金水。'), say('我验3号查杀。', 3)), false);
    assert.equal(trial(first, rival, say('我验3号金水。'), say(hit, 3)), false);
    assert.equal(trial(first, rival, say('第二夜我验3号金水。'), say(hit, 3)), false);
    assert.equal(trial(say(seer + '如果' + hit, 1), rival, repeat), false);
    assert.equal(trial(say(seer + '4号说：“' + hit + '”', 1), rival, repeat), false);
    assert.equal(trial(say(seer, 1), rival, repeat), false);
  }
});

for (const counts of [standardEight, standardTwelve]) {
  const size = seatsFor(counts).length;
  test(size + ' 人同义复述允许模型漏听后一句，漏听前一句不能提前，冲突仍冻结', () => {
    const onlyFirst = x => x.text === first.text ? model(x) : [];
    const onlyRepeat = x => x.text === repeat.text ? model(x) : [];
    const initial = [first, rival];
    const state = view([...initial, repeat], counts);
    for (const [classify, index] of [[undefined, 2], [model, 2], [onlyFirst, 0], [onlyRepeat, 2]]) {
      const table = readTable(state, classify);
      const result = infer(state, table, [], true);
      assert.deepEqual(report(table), [[index, 1, 3, 'checkWolf']]);
      if (classify) assert.deepEqual(report(table.confirmed), report(table));
      if (size === 8) assert.equal(checked(result), classify !== onlyRepeat);
      if (size === 12 || classify !== onlyRepeat) {
        const base = view(initial, counts);
        assert.deepEqual(result.estimates, infer(base, readTable(base), [], true).estimates);
      }
    }
    for (const text of ['我更正：' + hit, '首夜我验4号金水。', '我撤回首夜的报验。' + hit]) {
      const table = readTable(view([...initial, say(text)], counts), onlyFirst);
      assert.deepEqual(report(table), [], text);
      assert.deepEqual(report(table.confirmed), [], text);
    }
  });

  test(size + ' 人撤回刚才的查验只收回同次发言中的报验，明确全部撤回仍生效', () => {
    const old = say(seer + '首夜我验5号查杀。', 1);
    const other = '第二夜我验6号金水。';
    const recent = say(other + '我撤回刚才的查验。', 3);
    for (const classify of [undefined, model]) {
      const table = text => readTable(view([old, say(text, 3)], counts), classify);
      for (const text of [recent.text, other + '我收回刚才的金水。', other + '我撤回第二夜的查验。',
        '首夜我验6号金水。我撤回刚才的查验。', '首夜我验5号查杀。' + other + '我撤回刚才的查验。']) {
        const evidence = table(text);
        assert.deepEqual(report(evidence), [[0, 1, 5, 'checkWolf']], text);
        if (classify) assert.deepEqual(report(evidence.confirmed), report(evidence));
      }
      assert.deepEqual(report(table(other + '我撤回全部查验。')), []);
      assert.deepEqual(report(table(other + '我撤回刚才的查验。第三夜我验7号查杀。')),
        [[0, 1, 5, 'checkWolf'], [1, 3, 7, 'checkWolf']]);
    }
    const actual = decide(view([old, recent], counts));
    const control = decide(view([old], counts));
    assert.equal(control.action.actionData.targetSeat, 5);
    assert.deepEqual(actual.audit.wolfProbabilities, control.audit.wolfProbabilities);
    assert.deepEqual(actual.action, control.action);
  });
}

test('八人仅复述查杀，第一次报验同段的怀疑也不能再次加权，后续独立立场仍计分', () => {
  const start = say(seer + hit + '我怀疑3号。', 1);
  const base = run([start, rival]);
  assert.deepEqual(run([start, rival, repeat]).estimates, base.estimates);
  const separate = say('我怀疑3号。', 2);
  const changed = run([start, rival, separate, say(hit, 3)]);
  assert.notEqual(changed.estimates[3].wolf, base.estimates[3].wolf);
});

test('十二人只按仍采纳的报验消除同段衍生立场，不能吞掉已撤报验同段的独立判断', () => {
  const start = say(seer + hit + '我怀疑3号。', 1);
  const items = events => {
    const state = view(events, standardTwelve);
    return twelveEvidence(state, readTable(state));
  };
  const repeated = items([start, repeat]);
  assert.equal(repeated.reports.length, 1);
  assert.deepEqual(repeated.choices, []);
  for (const change of ['我撤回首夜的查验。', '我收回昨天公布的查验。']) {
    const after = items([start, say(change), say(hit, 3)]);
    assert.equal(after.reports.length, 1);
    assert.deepEqual(after.choices.map(s => [s.eventIndex, s.kind, s.target]), [[0, 'suspect', 3]]);
  }
});

test('模型漏掉另一夜的一方冲突时，已被规则冻结的反向报验不能重置首夜补跳顺序', () => {
  const second = say('第二夜我验3号金水。');
  const conflict = say('第二夜我验4号查杀。');
  const omitted = x => model(x).filter(s => s.target === 3);
  const hidden = { ...conflict, private: true };
  const history = [first, rival, hidden, second, conflict, say(hit, 3)];
  const control = run([first, rival], omitted);
  assert.deepEqual(run(history, omitted).estimates, control.estimates);
  assert.equal(checked(run(history, omitted)), true);
  assert.equal(checked(run([first, rival, second, hidden, say(hit, 3)], omitted)), false);
});
