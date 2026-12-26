import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight as counts, eightSeats as alive } from '../core/board.mjs';
import { permitsForecast } from '../core/language.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { createDecider, versions } from '../core/engine.mjs';
import { earlyPressure } from '../core/early-pressure.mjs';
import { assessStance } from '../core/stance.mjs';

const example = '我先说疑点。我的怀疑先放在3、6号：两人还没说，若只总结不给票向我才考虑投他们。';
const talk = (seat, text) => ({ type: 'speech', seat, text, day: 1, round: 1 });
const plan = { self: 3, actionType: 'DAY_SPEAK', target: 1, point: { kind: 'question' }, probe: true };
const approved = { supports: () => true };
function state(text = example) {
  const events = [{ ...talk(7, '私密短语'), private: true }, talk(1, text), talk(2, '暂不表态。')];
  return { day: 1, phase: 'day', round: 1, role: 'VILLAGER', selfSeat: 3, counts, alive,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], events,
    speaking: { channel: 'day', day: 1, round: 1, source: 'board', complete: true,
      order: alive, spoken: [1, 2], pending: alive.slice(2) } };
}
function read(view, sources = approved) {
  const table = readTable(view);
  return earlyPressure({ ...view, events: table.events }, 1, table, sources);
}

test('只引用完整的本人怀疑，从原始下标和 UTF-16 范围可回查，条件票不进入引用', () => {
  const seen = [];
  const item = read(state(), { supports(...args) { seen.push(args); return true; } });
  assert.deepEqual(seen, [[1, 'suspect', 3], [1, 'suspect', 6]]);
  assert.equal(item.eventIndex, 1);
  assert.equal(item.actor, 1);
  assert.deepEqual(item.targets, [3, 6]);
  assert.equal(example.slice(item.span.start, item.span.end), '我的怀疑先放在3、6号');
  assert.doesNotMatch(JSON.stringify(item), /私密|才考虑投/);
  const spaced = '【当前判断】 我先怀疑 ３号和六号。';
  const { span } = read(state(spaced));
  assert.equal(spaced.slice(span.start, span.end), '我先怀疑 ３号和六号');
  assert.deepEqual(read(state('我先把疑点放在2、3、6号。')).targets, [2, 3, 6]);
});

test('整段仅摘出无条件怀疑，保留前后观点，独立理由和条件票不改变怀疑主句', () => {
  const direct = '我的怀疑先放在4、5号';
  const context = '我认同2号前半段。' + direct +
    '：不是说他们没说话就一定是狼，而是他们靠后，若只复述不报方向我才考虑压票。其余人我再听。';
  for (const text of [context, '“他曾说过。我怀疑2、6号。”。' + direct + '。还没定票。',
    '前面的票我先记下。' + direct + '：他们在后位，若听完还不肯表态，我会优先把票给这两位。理由还可以讨论。',
    '先看票型。\n' + direct + '，因为他们昨天改票。明天再聊。']) {
    const item = read(state(text));
    assert.deepEqual(item.targets, [4, 5]);
    assert.equal(text.slice(item.span.start, item.span.end), direct);
  }
});

test('名单不能截取前两席，拒绝转述、否定、撤回、条件和非本人判断', () => {
  for (const text of [
    '有人说我怀疑3、6号。', '他说：“我怀疑3、6号。”', '我不怀疑3、6号。', '我怀疑3、6号吗？',
    '如果没人报验，我怀疑3、6号。', '我怀疑3、6号，除非有人解释。', '我怀疑3、6号的是不是别人？',
    '我怀疑3、6号。撤回对6号的判断。', '我怀疑3、6号。其实我不再怀疑6号。', example + '我收回。',
    '他说：“先看票型。我怀疑3、6号。你们呢？”', '这是7号的原话。我怀疑3、6号。',
    '他说：\n我怀疑3、6号。', '我怀疑3、6号。以上只是转述。', '我怀疑3、6号。除非他们解释。',
    '我怀疑3、6号，这句话不是我说的。', '我怀疑3、6号，才怪。', '我怀疑3、6号。刚才是开玩笑。',
    '我怀疑3、6号，这是反话。', '我怀疑3、6号。现在我排除他们。',
    '我怀疑3、6号。那句话是7号说的。', '我怀疑3、6号。不是我的判断。',
    '我怀疑3、6号的说法。', '我怀疑3、6号是好人。', '我怀疑3、6号：若他们不报身份我才怀疑。',
    '我怀疑3、6号：若他们不给解释我才怀疑并投他们。',
    '我怀疑3号。', '我怀疑3、3号。', '我怀疑3、6号、9号。', '我怀疑3、6号、12号。', '我怀疑3、6、7。',
    '我怀疑3、6、7号，两人都没发言。', '我怀疑3、6号和其他人。', '我怀疑3、6号、1号。',
  ]) assert.equal(read(state(text)), undefined, text);
});

test('只接受当轮平台完整顺位，不能照抄自述的时序，不能从不完整发言推断', () => {
  const view = state();
  for (const patch of [{ complete: false }, { round: 2 }, { day: 2 }, { source: 'player' }, { channel: 'pack' }]) {
    assert.equal(read({ ...view, speaking: { ...view.speaking, ...patch } }), undefined);
  }
  for (const patch of [{ pk: true }, { speaking: undefined }, { phase: 'night' },
    { events: [talk(1, example)] }, { events: [talk(2, '我先说'), talk(1, example)] },
    { events: [talk(1, example), talk(2, '我先说'), talk(1, '我收回。')] }]) {
    assert.equal(read({ ...view, ...patch }), undefined);
  }
  const before = { ...view, events: [talk(6, '已说过。'), talk(1, example)],
    speaking: { ...view.speaking, order: [6, 1, 3, 2, 4, 5, 7, 8], spoken: [6, 1], pending: [3, 2, 4, 5, 7, 8] } };
  assert.equal(read(before), undefined);
});

test('全部对象都要由同一事件印证，缺核验方法、只认其一或错事件都放弃', () => {
  for (const sources of [{}, { supports: (event, kind, target) => target === 3 },
    { supports: event => event === 0 }, { supports: () => undefined }]) {
    assert.equal(read(state(), sources), undefined);
  }
});

test('有独立估值优势时才给可推翻的倾向，预测支持、并列、无旁证均不能晋升', () => {
  const raw = state();
  const evidence = readTable(raw);
  const view = { ...raw, events: evidence.events };
  const first = { target: 1, own: .4, score: .4, support: 0 };
  const next = { target: 2, own: .35, score: .35, support: 0 };
  const assess = (row, sources = approved) => assessStance(view, plan, evidence,
    { ...sources, compare: () => [row, next] });
  const result = assess(first);
  assert.equal(result.strength, 'lean');
  assert.equal(result.pledge, null);
  assert.deepEqual(result.earlyPressure.targets, [3, 6]);
  assert.deepEqual(result.evidenceRefs, [1]);
  assert.match(result.condition[0], /当时.*核实.*重新考虑/);
  for (const basis of result.basis) {
    assert.match(basis, /1号.*3号、6号/);
    assert.doesNotMatch(basis, /投|总结|动机|狼人|私密/);
  }
  assert.equal(assess({ ...first, score: .35 }).strength, 'none');
  assert.equal(assess({ ...first, own: .35, support: 1 }).strength, 'none');
  assert.equal(assess(first, {}).strength, 'attention');
});

test('策略入口用同一事件核实每个对象，披露不改动候选或票向预测', () => {
  const view = { ...state(), limits: { speech: 210 }, privateInfo: { checks: [] } };
  for (const hits of [null, [3, 6], [3], []]) {
    const methods = { ...versions, value: c => c.target === 1 ? 1 : 0 };
    if (hits) Object.assign(methods, { semanticVersion: 'synthetic', classify: ({ text }) =>
      text === example ? hits.map(target => ({ kind: 'suspect', target, score: .99,
        anchor: [text.indexOf(target), text.indexOf(target) + 1] })) : [] });
    const decide = createDecider(methods);
    const { action, audit } = decide(view);
    const before = decide({ ...view, speaking: undefined }).audit;
    for (const key of ['alternatives', 'selected', 'wolfProbabilities', 'votePredictions']) {
      assert.deepEqual(audit[key], before[key]);
    }
    if (!hits || hits.length === 2) {
      assert.equal(audit.plan.stance.strength, 'lean');
      assert.match(action.speech, /倾向投1号.*1号点名怀疑3号、6号/);
      const event = talk(view.selfSeat, action.speech);
      const at = event.text.indexOf('倾向投1号') + '倾向投'.length;
      const evidence = citationTable(readTable({ counts, day: 1, round: 1, events: [event] }));
      assert.deepEqual(evidence.tentative, { [view.selfSeat]: 1 }, event.text);
      assert.deepEqual(evidence.announced, {}, event.text);
      assert.equal(permitsForecast(event, alive.length, 1, [at, at + 1]), true, event.text);
    } else {
      assert.equal(audit.plan.stance.strength, 'attention');
      assert.doesNotMatch(action.speech, /点名怀疑|倾向投1号/);
    }
    assert.doesNotMatch(action.speech, /才考虑投|总结|私密短语|说要投/);
  }
});
