import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight } from '../core/board.mjs';
import { createDecider, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';
import { permitsForecast } from '../core/language.mjs';

const say = (seat, text, day = 2) => ({ type: 'speech', seat, day, round: 1, text });
const order = [2, 3, 4, 5, 6, 1];
function position(statement) {
  return {
    day: 2, selfSeat: 1, role: 'VILLAGER', counts: standardEight, phase: 'day', round: 1,
    pk: false, alive: order, sheriffSeat: null, privateInfo: {}, prior: [], limits: { speech: 210 },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    speaking: { day: 2, round: 1, complete: true, channel: 'day', source: 'board', order,
      spoken: order.slice(0, -1), pending: [1] },
    events: [
      ...[2, 4, 5, 6].map(s => say(s, '我是平民。', 1)),
      ...[8, 8, 8, 1, 8, 1, 1, 5].map((target, i) => ({ type: 'vote', seat: i + 1, day: 1, round: 1, target })),
      { type: 'death', cause: 'exile', seat: 8, day: 1 },
      { type: 'reveal', seat: 8, day: 1, role: 'VILLAGER' },
      { type: 'death', cause: 'night', seat: 7, day: 2 },
      say(2, '我投5号。'), say(3, '过。'), say(4, statement), say(5, '我投1号。'), say(6, '我投5号。'),
    ],
  };
}

// 故意让模型漏掉修饰和后续改口，只命中某次席号。
const one = (text, target) => {
  const i = text.indexOf(String(target));
  return [{ kind: 'vote', target, score: 0.9, anchor: [i, i + 1] }];
};
const classify = ({ seat, text }) => text.includes('号') && seat !== 3 ? one(text, [2, 6].includes(seat) ? 5 : 1) : [];
const run = createDecider({ ...versions, semanticVersion: 'test-vote', classify });

test('争票推演区分个人预测、公开意向、实投，不能从某一个估计补齐承诺', () => {
  const view = position('我的票先搁1号。');
  const { audit, action } = run(view);
  const { outreach } = audit.plan;
  assert.equal(outreach.audience, 4);
  assert.equal(outreach.pressure.forecast[4].target, 1);
  assert.deepEqual(outreach.pressure.hold, [2, 6]);
  assert.equal(outreach.listeners.find(l => l.actor === 4).state, 'unknown');
  assert.deepEqual(outreach.scenario.assumed, { 1: 5, 2: 5, 5: 1, 6: 5 });
  assert.equal(outreach.selection.before.kind, 'pk');
  assert.equal(outreach.selection.after.exile, 5);
  assert.match(action.speech, /【争票】.*4号.*5号/);
  assert.doesNotMatch(action.speech, /4号[^。！【]*(?:说要投|已经投|承诺|改票)/);
  const table = readTable(view, classify).confirmed;
  assert.equal(table.announced[4], undefined);
  assert.equal(table.tentative[4], undefined);
  assert.ok(table.statements.some(s => s.actor === 4 && s.kind === 'invalidate' && s.mode === 'uncertain'));
  assert.ok(!table.statements.some(s => s.actor === 4 && s.kind === 'withdraw'));
});

test('争票压力测试逐席复核预测，不继承另一种推演里的未确认定向', () => {
  const view = position('我的票先搁1号。');
  view.events.find(e => e.day === 2 && e.seat === 2).text = '我投5号。我的票改给1号。';
  const { plan } = run(view).audit;
  assert.equal(plan.outreach.pressure, undefined);
  assert.notEqual(plan.stance.strength, 'lean');
});

test('标准估值在去掉预测支持后换人，才能把换人归因于合票', () => {
  const view = position('过。');
  view.events = [...view.events.filter(e => e.day === 1), ...[2, 3, 4, 5].map(seat => say(seat, '我投4号。'))];
  const { action, audit } = createDecider(versions)(view);
  assert.equal(audit.plan.target, 4);
  assert.match(action.speech, /拿掉合票/);
  const control = createDecider({ ...versions, predict: () => ({}) })(view);
  assert.equal(control.audit.plan.target, 5);
  assert.deepEqual(control.audit.wolfProbabilities, audit.wolfProbabilities);
  assert.doesNotMatch(control.action.speech, /拿掉合票/);
});

test('自定义估值和排序不能套用标准估值的合票归因和一票敏感度', () => {
  const view = position('过。');
  for (const e of view.events) if (e.day === 2 && [2, 6].includes(e.seat)) e.text = '我投3号。';
  const score = ({ target }) => target === 3 ? 100 : target === 5 ? 1 : 0;
  for (const options of [{ value: score }, { value: row => ({ score: score(row) }) },
    { rank: rows => rows.toSorted((a, b) => score(b) - score(a)) }]) {
    const { action, audit } = createDecider({ ...versions, ...options })(view);
    assert.equal(audit.plan.target, 3);
    assert.doesNotMatch(action.speech, /拿掉合票|会换一个/);
    assert.equal(audit.plan.stance.comparison, undefined);
  }
});

test('实发的同票比较能回答指定对象的怀疑，不能替代全桌排序', () => {
  for (const question of ['你为什么怀疑5号？', '你最怀疑谁？']) {
    const view = position('我的票先搁1号。');
    view.events.find(e => e.day === 2 && e.seat === 3).text = '1号，5号和2号怎么定？' + question;
    for (const speech of [24, 72, 210]) {
      const { audit, action } = run({ ...view, limits: { speech } });
      const reply = audit.delivery.speech.answers.find(a => a.topic === 'suspicion');
      const pair = /两人里我更怀疑5号|比起2号，我更怀疑5号/.test(action.speech);
      const general = /(?:^|[。】])我更怀疑5号。/.test(action.speech);
      if (speech === 72) assert.ok(pair && !general);
      assert.equal(reply.delivered, general || pair && question.includes('5号'), action.speech);
    }
  }
});

test('引语、否定、条件、往日实投、多目标和改口不能被模型错认驱动争票', () => {
  for (const line of ['我不投1号。', '5号说他投1号。', '如果不解释我就投1号。', '我投1号。我改投2号。',
    '我昨天投了1号。', '我的票不在1号。', '“我投1号。”', '我票给1号或2号。', '我投1号吗？',
    '如果他不解释，我投1号。', '我投1号。这句只是举例。', '我票给1号。撤回。']) {
    const { audit } = run(position(line));
    assert.equal(audit.plan.outreach.pressure, undefined, line);
    assert.notEqual(audit.plan.stance.strength, 'lean', line);
  }
});

test('仅核对模型锚定的完整席号与所属分句，不能从相邻分句借票', () => {
  for (const [size, target] of [[8, 6], [12, 11]]) {
    const row = say(4, '我没有投' + target + '号。我投' + target + '号。');
    const token = String(target);
    const permit = (at, end) => permitsForecast(row, size, target, [at, end]);
    const first = row.text.indexOf(token), last = row.text.lastIndexOf(token);
    assert.ok(!permit(first, first + token.length));
    assert.ok(permit(last, last + token.length));
    assert.ok(permit(last, last + token.length + 1));
    assert.ok(!permit(first, last + token.length));
    assert.ok(!permit(last - 1, last + token.length));
    const election = say(4, '警徽票，我投11号。');
    const start = election.text.indexOf('11');
    assert.equal(permitsForecast(election, 12, 11, [start, start + 2]), false);
  }
});

test('作用域不明保留本人提及，后续明确表态可恢复承诺，撤回或实投后不追责', () => {
  const inspect = (...extra) => {
    const view = position('谈不拢或不表态，我投1号。');
    view.events.push(...extra);
    if (extra.at(-1)?.type === 'vote') view.day = 3;
    const raw = readTable(view);
    const index = view.events.findIndex(e => e.type === 'speech' && e.day === 2 && e.seat === 4);
    return { raw, proof: citationTable(raw), index };
  };
  const { raw, proof, index } = inspect();
  assert.equal(raw.announced[4], 1);
  assert.equal(proof.announced[4], undefined);
  assert.deepEqual(proof.voteMentions, { 4: { target: 1, eventIndex: index } });
  const reply = run(position('说不清楚，我投1号。'));
  assert.equal(reply.audit.plan.outreach.listeners.find(l => l.actor === 4).state, 'mentioned');
  assert.match(reply.action.speech, /4号提到投我/);
  assert.doesNotMatch(reply.action.speech, /4号说要投我|4号倾向投我/);
  assert.equal(reply.audit.plan.outreach.pressure, undefined);
  const withdrawn = inspect(say(4, '我撤回投1号。')).proof;
  assert.equal(withdrawn.voteMentions, undefined);
  const renewed = inspect(say(4, '我投1号。')).proof;
  assert.equal(renewed.announced[4], 1);
  assert.equal(renewed.voteMentions, undefined);
  const actual = inspect({ type: 'vote', seat: 4, day: 2, round: 1, target: 6 }).proof;
  assert.equal(actual.ballots.at(-1).day, 2);
  assert.equal(actual.ballots.at(-1).promised, null);
  assert.equal(actual.voteMentions, undefined);
  const noPressure = { ...position('过。'), events: [say(4, '说不清楚，我投1号。')] };
  const clarification = createDecider(versions)(noPressure);
  assert.equal(clarification.audit.plan.rebuttal, undefined);
  assert.match(clarification.action.speech, /4号提到投我，指的是这轮放逐吗/);
  assert.doesNotMatch(clarification.action.speech, /我不同意|像狼|核对我|要投我|倾向投我/);
});
