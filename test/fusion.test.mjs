import test from 'node:test';
import assert from 'node:assert/strict';
import { readTable } from '../core/evidence.mjs';
import { combine } from '../core/ensemble.mjs';
import { createDecider, versions } from '../core/engine.mjs';
import { scoreSpeech } from '../evaluation/speech.mjs';
import { standardEight } from '../core/board.mjs';

const view = { day: 1, round: 1, selfSeat: 1, role: 'VILLAGER', counts: standardEight, alive: [1, 2, 3, 4, 5, 6, 7, 8],
  privateInfo: { checks: [], teammates: [] }, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
  limits: { speech: 200 }, prior: [], events: [] };
const limits = { sequenceVote: .95, relationVote: .8, relationReport: .6 };
const talk = (seat, text, day = 1) => ({ type: 'speech', day, round: 1, seat, text });
const ballot = (seat, target, day = 1) => ({ type: 'vote', day, round: 1, seat, target });

// 按原文中第 n 次出现的文字定位，模拟序列模型给出的命中。
function hit(text, kind, target, { at = String(target), nth = 0, score = .97, ...rest } = {}) {
  let start = -1;
  for (let i = 0; i <= nth; i++) start = text.indexOf(at, start + 1);
  assert(start >= 0, text);
  return { kind, target, score, anchor: [start, start + at.length], ...rest };
}
const claim = role => ({ kind: role, target: 0, score: .97, anchor: [0, 1] });
const lookup = map => ({ text }) => map[text] ?? [];
const read = (events, map, extra) => readTable({ ...view, ...extra, events }, lookup(map));

test('同一目标的定票和倾向合并为一条，方向不同仍按冲突处理', () => {
  const text = '我投4号，5号再看。';
  for (const [vote, lean, label] of [[.97, .8, 'vote'], [.7, .9, 'lean'], [.9, .9, 'lean']]) {
    const hits = [hit(text, 'vote', 4, { score: vote }), hit(text, 'lean', 4, { score: lean })];
    for (const list of [hits, hits.toReversed()]) {
      const result = read([talk(3, text)], { [text]: list });
      assert.deepEqual(result.tentative, { 3: 4 });
      const kept = result.statements.filter(s => !s.estimate.withheld);
      assert.deepEqual(kept.map(s => s.estimate.label), [label]);
      assert.equal(result.statements.find(s => s !== kept[0]).estimate.withheld, 'duplicate');
    }
  }
  const split = read([talk(3, text)], { [text]: [hit(text, 'vote', 4), hit(text, 'lean', 5)] });
  assert.deepEqual(split.tentative, {});
  assert(split.statements.every(s => s.estimate.conflict));
});

test('同一目标的转述只由归属核对解除冲突，降级、条件和否认都不能借此计票', () => {
  const text = '2号说投4号。我投4号。';
  const report = hit(text, 'reported', 4, { owner: 2 });
  const own = extra => hit(text, 'vote', 4, { nth: 1, ...extra });
  const run = (hits, format) => readTable({ ...view, events: [talk(3, text)] },
    speech => combine(hits, [], speech, limits, format)).tentative;
  assert.deepEqual(run([report, own()], 'seat-ensemble-v2'), { 3: 4 });
  assert.deepEqual(run([report, own()], 'seat-ensemble-v1'), {});
  assert.deepEqual(run([report, own({ score: .7 })], 'seat-ensemble-v2'), {});
  for (const kind of ['conditional', 'denied', 'withdraw']) {
    assert.deepEqual(run([report, own(), hit(text, kind, 4)], 'seat-ensemble-v2'), {});
  }
  assert.deepEqual(run([own(), hit(text, 'conditional', 4)], 'seat-ensemble-v2'), { 3: 4 });
});

test('v3 按提及位置区分转述和本人票意，同一次提及和来源不明的转述仍排除', () => {
  const text = '2号说投4号。我投4号。';
  const report = hit(text, 'reported', 4, { owner: 2 });
  const own = extra => hit(text, 'vote', 4, { nth: 1, ...extra });
  const run = (hits, relations = []) => readTable({ ...view, events: [talk(3, text)] },
    speech => combine(hits, relations, speech, limits, 'seat-ensemble-v3')).tentative;
  assert.deepEqual(run([report, own()]), { 3: 4 });
  assert.deepEqual(run([report, own({ kind: 'lean' })]), { 3: 4 });
  assert.deepEqual(run([report, own({ nth: 0 })]), {});
  assert.deepEqual(run([report, own({ score: .7 })]), {});
  assert.deepEqual(run([own()], [report]), {});
  for (const kind of ['denied', 'withdraw']) assert.deepEqual(run([report, own(), hit(text, kind, 4)]), {});
});

test('支持不足的唯一定票作倾向，已有方向或候选不一致时只留审计', () => {
  const text = '4号或5号，我投4号。';
  const weak = target => hit(text, 'vote', target, { score: .7 });
  const run = (...hits) => combine(hits, [], { seat: 3, text }, limits).map(m => [m.kind, m.target, m.demoted, m.withheld]);
  assert.deepEqual(run(weak(4)), [['lean', 4, true, undefined]]);
  assert.deepEqual(run(weak(4), weak(5)).map(m => m[3]), ['insufficientSupport', 'insufficientSupport']);
  assert.deepEqual(run(weak(4), hit(text, 'lean', 5)), [['vote', 4, undefined, 'insufficientSupport'], ['lean', 5, undefined, undefined]]);
  const table = readTable({ ...view, events: [talk(3, text)] }, speech => combine([weak(4)], [], speech, limits));
  assert.deepEqual(table.tentative, { 3: 4 });
  assert.deepEqual(table.announced, {});
  assert.equal(table.statements[0].estimate.demoted, true);
  const wrong = { ...weak(4), demoted: true };
  assert.throws(() => read([talk(3, text)], { [text]: [wrong] }), /INVALID_SEMANTIC_RESULT/);
});

test('强调、撇号和漏写的后引号不影响本人票意，真正的引文仍排除', () => {
  const withheld = text => combine([hit(text, 'vote', 4, { score: .99 })], [], { seat: 3, text }, limits)[0].withheld;
  for (const text of ['我的票投“4号”。', '我投「4」号。', "I'm 3号，我投4号。", '他说“先听听。我投4号。', '“好人”先不谈，我投4号。']) {
    assert.equal(withheld(text), undefined, text);
  }
  for (const text of ['他说“我投4号”。', '他说“我投4号', '他说“听着，‘投4号’就行”。', '他说"我投4号"。', '他说“再等等。我投4号”。']) {
    assert.equal(withheld(text), 'quotation', text);
  }
});

test('规则补回退水、自称狼、弃票和撤票，不带入规则的票向和查验', () => {
  const jump = '我是预言家，昨晚验5号狼。';
  const map = { [jump]: [claim('SEER'), hit(jump, 'wolf', 5)] };
  assert.equal(read([talk(3, jump)], map).signals.length, 1);
  const out = read([talk(3, jump), talk(3, '我退水。')], map);
  assert.deepEqual(out.claims, {});
  assert.deepEqual(out.signals, []);
  assert.deepEqual(read([talk(6, '我是狼人。')], {}).claims, { 6: 'WOLF' });
  assert.deepEqual(read([talk(6, '他说“我是狼人”。')], {}).claims, {});
  const mixed = '我是猎人。';
  assert.deepEqual(read([talk(6, mixed)], { [mixed]: [claim('HUNTER'), claim('WITCH')] }).claims, { 6: 'HUNTER' });
  const vote = '我投4号。';
  for (const undo of ['我弃票。', '我撤回投票。']) {
    assert.deepEqual(read([talk(3, vote), talk(3, undo)], { [vote]: [hit(vote, 'vote', 4)] }).tentative, {}, undo);
  }
  const silent = read([talk(3, '我投4号。我验了5号是好人。')], {});
  assert.deepEqual([silent.tentative, silent.announced, silent.signals], [{}, {}, []]);
  assert(!JSON.stringify([out.statements, out.confirmed.statements]).includes('退水'), '审计不带原话');
});

test('同一段话里只作废撤回之前的票意，撤回后的新方向保留', () => {
  const after = '我投4号。我撤回投票。我投5号。';
  assert.deepEqual(read([talk(3, after)], { [after]: [hit(after, 'vote', 4), hit(after, 'vote', 5)] }).tentative, { 3: 5 });
  const before = '我投4号。我撤回投票。';
  const result = read([talk(3, before)], { [before]: [hit(before, 'vote', 4)] });
  assert.deepEqual(result.tentative, {});
  assert.equal(result.statements.at(-1).estimate.withheld, 'withdrawn');
});

test('公开举证须两路一致，任一路独有的命中不能用来指称他人', () => {
  const text = '我是预言家，昨晚验5号狼。';
  const hits = [claim('SEER'), hit(text, 'wolf', 5)];
  const run = (events, map) => createDecider({ ...versions, semanticVersion: 'fixture', classify: lookup(map) })({ ...view, events });
  const agreed = run([talk(3, text)], { [text]: hits });
  assert.match(agreed.action.speech, /3号报过5号查杀/);
  assert.equal(agreed.audit.evidence.confirmed.signals.length, 1);
  const vague = '五号昨晚被我看过，铁狼。';
  const only = { ...hits[1], anchor: [0, 1] };
  assert.doesNotMatch(run([talk(3, vague)], { [vague]: [claim('SEER'), only] }).action.speech, /查杀|预言家/);
  assert.doesNotMatch(run([talk(3, text)], {}).action.speech, /查杀/);
});

test('旧承诺只在两路没有更新票意时保留，不能误指别人改票', () => {
  const first = '我投4号。', later = '还是5号吧，票给他。';
  const map = { [first]: [hit(first, 'vote', 4)] };
  const promised = events => read(events, map, { day: 2, events }).confirmed.ballots[0].promised;
  assert.equal(promised([talk(3, first), ballot(3, 5)]), 4);
  map[later] = [hit(later, 'vote', 5)];
  assert.equal(promised([talk(3, first), talk(3, later), ballot(3, 5)]), null);
  delete map[later];
  const changed = '我投5号。';
  assert.equal(promised([talk(3, first), talk(3, changed), ballot(3, 5)]), null);
  assert.equal(promised([talk(3, changed), ballot(3, 6)]), null);
});

test('评分沿用运行端的降级、合并和规则补充', () => {
  const text = '我投4号。';
  const row = { seat: 3, text, annotated: ['claim', 'vote', 'lean'], labels: { vote: [4] } };
  const both = () => [hit(text, 'vote', 4), hit(text, 'lean', 4, { score: .6 })];
  const { metrics } = scoreSpeech([row], 8, both);
  assert.deepEqual([metrics.vote.tp, metrics.lean.fp], [1, 0]);
  const wolf = { seat: 3, text: '我是狼人。', annotated: ['claim'], includesWolf: true, labels: { claim: 'WOLF' } };
  assert.equal(scoreSpeech([wolf], 8, () => []).metrics.claim.tp, 1);
});

test('附条件的票意只作倾向，规则读成定票时也不能用来公开举证', () => {
  const text = '我投4号。';
  const run = (...extra) => read([talk(3, text)], { [text]: [hit(text, 'vote', 4), ...extra] });
  assert.deepEqual(run().confirmed.announced, { 3: 4 });
  const table = run(hit(text, 'conditional', 4));
  assert.deepEqual([table.announced, table.tentative], [{}, { 3: 4 }]);
  assert.deepEqual([table.confirmed.announced, table.confirmed.tentative], [{}, {}]);
  assert.deepEqual(table.statements.find(s => s.estimate.label === 'lean').estimate.conditional, true);
  // 只有条件、没有本人票意时，不凭空多出一条倾向。
  assert.deepEqual(read([talk(3, text)], { [text]: [hit(text, 'conditional', 4)] }).tentative, {});
});

test('支持不足而降级的票意不能印证规则读出的定票，公开发言不据此指称改票', () => {
  const text = '我投4号。', soft = '我倾向投4号。';
  const run = (words, hits) => read([talk(3, words), ballot(3, 5)],
    { [words]: combine(hits, [], { seat: 3, text: words }, limits) }, { day: 2 }).confirmed;
  assert.equal(run(text, [hit(text, 'vote', 4)]).ballots[0].promised, 4);
  assert.equal(run(text, [hit(text, 'vote', 4, { score: .7 })]).ballots[0].promised, null);
  assert.equal(run(text, [hit(text, 'lean', 4)]).ballots[0].promised, null);
  // 规则也只读出倾向时，模型的定票或倾向都可以印证，但仍不算承诺。
  const same = kind => read([talk(3, soft)], { [soft]: [hit(soft, kind, 4)] }).confirmed;
  for (const kind of ['vote', 'lean']) assert.deepEqual([same(kind).announced, same(kind).tentative], [{}, { 3: 4 }]);
});

test('同段先后两次表态时，未获认可的新票意作废此前承诺，之后认可的照常成立', () => {
  const text = '我投4号。我投5号。';
  const promised = (...hits) => read([talk(3, text), ballot(3, 6)], { [text]: hits }, { day: 2 }).confirmed.ballots[0].promised;
  assert.equal(promised(hit(text, 'vote', 4)), null);
  assert.equal(promised(hit(text, 'vote', 5)), 5);
  assert.equal(promised(hit(text, 'vote', 4), hit(text, 'vote', 5)), null);
});
