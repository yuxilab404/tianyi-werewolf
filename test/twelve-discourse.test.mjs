import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';
import { continuityFor } from '../core/continuity.mjs';
import { interpret } from '../core/language.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { appealFor } from '../core/appeal.mjs';
import { citationTable } from '../core/citations.mjs';

const day = events => ({ selfSeat: 12, role: 'VILLAGER', counts: standardTwelve, alive: twelveSeats,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], phase: 'day', day: 2, round: 1,
  privateInfo: { checks: [], teammates: [] }, limits: { speech: 200 }, sheriffSeat: null, events });
const say = (text, extra = {}) => ({ type: 'speech', seat: 2, day: 2, round: 1, text, ...extra });
const vote = (target, round = 1, seat = 12) => ({ type: 'vote', seat, day: 1, round, target });
const elect = (target, round) => ({ ...vote(target, round), type: 'sheriffVote' });

function history(events, text) {
  const view = day([...events, say('12号，' + text)]);
  const table = readTable(view);
  const questions = questionsFor(view, table);
  return { questions, ...continuityFor(view, { actionType: 'DAY_SPEAK', questions }, table) };
}

test('日间回应只按公开选警票核对竞选，不借用同日放逐实投', () => {
  const events = [elect(9), vote(3), say('12号，昨天警长竞选你投了谁？')];
  const { action, audit } = decide(day(events));
  assert.match(action.speech, /警长竞选首投我投了9号/);
  assert.doesNotMatch(action.speech, /投了3号/);
  assert.equal(audit.plan.questions[0].ballot.eventIndex, 0);
  assert.deepEqual(audit.plan.continuity.requests[0].ballotEventIndices, [0]);
  assert.deepEqual(audit.evidence.ballots.map(b => b.target), [3]);
  assert.deepEqual(audit.evidence.sheriffBallots, [
    { day: 1, round: 1, actor: 12, target: 9, eventIndex: 0, sheriff: true },
  ]);
  assert(audit.delivery.speech.answers.every(a => a.delivered));
});

test('省略票种时以唯一匹配的票作答，同日两张票均符合时不擅自认领或否定前提', () => {
  const records = [elect(7), vote(4)];
  const ask = text => history(records, text);
  const which = ask('昨天首投为什么投7号？');
  assert.equal(which.questions[0].ballot.sheriff, true);
  assert.deepEqual(which.requests[0].ballotEventIndices, [0]);
  assert.match(which.history[0], /竞选首投我投了7号/);
  assert.doesNotMatch(which.history[0], /记录不符|投了4号/);
  assert.match(ask('昨天首投为什么投4号？').history[0], /放逐首投我投了4号/);
  for (const text of ['昨天首投为什么投6号？', '昨天首投我想问你投给谁？', '昨天首投投了谁？']) {
    const h = ask(text);
    for (const q of h.requests) assert.equal(q.ballot, 'unknown');
  }
  assert.match(history([elect(7), vote(7)], '昨天首投为什么投7号？').history[0], /竞选票还是放逐票/);
});

test('警徽票首轮、重投、弃票和未核实按轮分开，主动追问两种票也不混用', () => {
  const events = [{ ...elect(4), private: true }, elect(9), elect(9), elect(null, 2), vote(3), vote(5, 2)];
  const first = history(events, '昨天警徽票首轮你投了谁？');
  assert.deepEqual(first.requests[0].ballotEventIndices, [1]);
  assert.doesNotMatch(first.history[0], /复投/);
  const again = history(events, '选警长时，重投你投了谁？');
  assert.equal(again.questions[0].ballot.target, null);
  assert.match(again.history[0], /警长竞选复投我弃票/);
  const both = history(events, '昨天警选首投和复投各投谁？为什么换人？昨天放逐你投了谁？');
  assert.deepEqual(both.requests.map(r => r.ballotEventIndices), [[1, 3], [4, 5]]);
  for (const reply of both.history) {
    assert.match(reply, /竞选.*首投.*9号.*复投.*弃票.*放逐.*首投.*3号.*复投.*5号/);
    assert.doesNotMatch(reply, /4号|不在复投候选/);
  }
  for (const event of [{ ...elect(7, 2), private: true }, { ...elect(7, 2), day: 3 },
    { type: 'missedVote', day: 1, seat: 12, round: 2, sheriff: true }]) {
    const missing = history([elect(9), event, vote(3, 2)], '昨天选警长复投你投了谁？');
    assert.equal(missing.questions[0].ballot, undefined);
    assert.deepEqual(missing.requests[0].missing, [2]);
    assert.match(missing.history[0], /警长竞选复投没有可核对/);
    assert.doesNotMatch(missing.history[0], /[379]号|弃票/);
  }
  assert.throws(() => readTable(day([elect(1), elect(2)])), /同轮实投记录冲突/);
});

// 模拟本地分类器，故意将所有带席号的投票提及都送给合并层。
const votes = ({ text }) => [...text.matchAll(/(\d+)号/g)].map(match => ({
  kind: 'vote', score: 0.9, target: +match[1], anchor: [match.index, match.index + match[0].length],
}));

test('白天提及竞选和票种不清的句子不进入预测、承诺、争票和公开改票指控', () => {
  for (const text of ['竞选警长时，我投9号。', '警徽票，我投9号。', '警徽票和放逐票，我投9号。',
    '警徽票：\n我投9号。', '警徽票，2号说：“我投9号。”',
    '我投9号，说的是警徽票。', '警选，如果他解释，我投9号。', '警徽票，我倾向投9号。']) {
    assert.deepEqual(interpret([say(text)], 12).intents, {}, text);
    for (const classify of [undefined, votes]) {
      const view = day([say(text)]);
      const table = readTable(view, classify);
      assert.deepEqual(forecastVotes(view, table, twelveSeats).predictions, {}, text);
      const visible = table.confirmed ?? table;
      assert.deepEqual([visible.announced, visible.tentative, visible.signals], [{}, {}, []], text);
      const audience = appealFor(view, { actionType: 'DAY_SPEAK', self: 12 }, visible);
      assert.equal(audience.listeners.find(l => l.actor === 2).state, 'unknown', text);
      const cast = readTable(day([say(text, { day: 1 }), vote(3, 1, 2)]), classify);
      assert.equal((cast.confirmed ?? cast).ballots[0].promised, null, text);
    }
  }
  const { action, audit } = decide(day([say('警徽票，我投9号。', { day: 1 }), vote(3, 1, 2)]));
  assert.notEqual(audit.plan.point?.kind, 'switch');
  assert.doesNotMatch(action.speech, /说投9号|改投3号/);
});

test('按原文范围分别处理投法，警选与放逐同目标也不会重复计数或串改', () => {
  for (const text of ['竞选警长时，我投9号。今天我投3号。', '警徽票，我投9号，放逐票，我投3号。',
    '我投3号，警徽票，我投9号。', '警选，我投9号，白天我投3号。',
    '我投3号。警徽票，我投9号。', '警徽票，我投3号。放逐我投3号。', '警选，我投9号。【行动计划】我投3号。',
    '我投3号。警选，我撤回投3号。', '警徽票，我投9号；放逐，我投3号。']) {
    const view = day([say(text)]);
    const table = readTable(view, votes);
    assert.deepEqual(interpret(view.events, 12).intents, { 2: 3 }, text);
    assert.deepEqual(table.tentative, { 2: 3 }, text);
    assert.deepEqual(table.confirmed.announced, { 2: 3 }, text);
    assert.deepEqual(forecastVotes(view, table, twelveSeats).predictions, { 2: 3 }, text);
    assert.equal(table.confirmed.signals.length, 1);
  }
  const text = '警选，我投9号。我投3号。';
  const wide = readTable(day([say(text)]), () => [{ kind: 'vote', score: 1, target: 3, anchor: [0, text.length] }]);
  assert.deepEqual(wide.tentative, {});
  assert.deepEqual(wide.confirmed.announced, {});
});

test('核对本席旧承诺同样取实发原文里的票种，竞选票不触发改票说明', () => {
  const text = '警徽票，我投9号。';
  const view = day([say(text, { seat: 12, day: 1 }), vote(3)]);
  view.prior = [{ day: 1, action: { actionType: 'DAY_SPEAK', speech: text },
    audit: { plan: { committed: true, target: 9, fields: { 行动计划: [text] } } } }];
  const answer = continuityFor(view, { actionType: 'DAY_SPEAK' }, readTable(view));
  assert.deepEqual(answer.commitments, []);
  assert.equal(answer.correction, undefined);
  const mixed = text + '【行动计划】我投9号。';
  view.events[0].text = mixed;
  view.prior[0].action.speech = mixed;
  view.prior[0].audit.plan.fields.行动计划 = ['我投9号。'];
  const valid = continuityFor(view, { actionType: 'DAY_SPEAK' }, readTable(view, () => []).confirmed);
  assert.equal(valid.commitments[0].status, 'changed');
});

test('问句中日期和票种可前置，后置说明和下一句换话题分别核对', () => {
  const events = [elect(9), elect(11, 2), vote(3)];
  const result = history(events, '昨天选警长时，你首轮投给谁？复投呢？今天你准备投谁？');
  assert.deepEqual(result.requests[0].ballotEventIndices, [0, 1]);
  assert.ok(result.questions.some(q => q.topics.includes('plan')));
  const after = history(events, '昨天你投谁，警徽票？');
  assert.equal(after.questions.length, 1);
  assert.deepEqual(after.requests[0].ballotEventIndices, [0, 1]);
  const wrongDay = history(events, '第2天警长竞选时，你投给谁？');
  assert.deepEqual(wrongDay.requests[0].ballotEventIndices, []);
  assert.match(wrongDay.history[0], /第2天警长竞选没有可核对/);
});

test('独立的投票名词短语保留票种，调换点名和限定语的位置不改变选票', () => {
  const events = [elect(9), vote(3)];
  for (const [topic, target] of [['选警的时候', 9], ['昨天的警徽票', 9], ['警长竞选的投票', 9],
    ['放逐投票', 3], ['公投的时候', 3], ['第一天的放逐票', 3]]) {
    for (const lead of ['12号，' + topic, topic + '，12号']) {
      const { audit } = decide(day([...events, say(lead + '，你第一天投了谁？')]));
      const q = audit.plan.questions.find(x => x.topics.includes('history'));
      assert.equal(q?.ballot?.target, target, lead);
      assert.deepEqual(audit.plan.continuity.requests[0].ballotEventIndices, [target === 9 ? 0 : 1]);
    }
  }
});

test('警上退水保留预言家主张和报验，明确撤回身份仍然生效', () => {
  const claim = '我是预言家。我验10号查杀。';
  const classify = () => [{ kind: 'SEER', score: 1, target: 0, anchor: [2, 5] },
    { kind: 'wolf', score: 1, target: 10, anchor: [8, 10] }];
  for (const [sheriff, end, keep] of [
    [true, '我退水，不争警徽。', true], [true, '我退水。', true],
    [false, '我退水，不争警徽。', true], [true, '我退水。我撤回身份声明。', false],
    [true, '我退水。我不是预言家。', false],
  ]) {
    const event = say(claim + end, { day: 1, sheriff });
    const view = day([event, { type: 'sheriffWithdraw', day: 1, seat: 2 }]);
    const estimates = readTable(view, classify);
    for (const table of [readTable(view), estimates, estimates.confirmed, citationTable(estimates.confirmed)]) {
      assert.deepEqual(table.claims, keep ? { 2: 'SEER' } : {}, end);
      assert.deepEqual(table.signals.map(s => [s.kind, s.target]), keep ? [['checkWolf', 10]] : [], end);
    }
  }
  assert.deepEqual(interpret([say('我是预言家。我退水。')], 8).claims, {});
});

test('第一天首投仅排除投票前已由名单确认出局者，缺少一个在场席位就不解释候选变化', () => {
  const exit = { type: 'rosterExit', day: 1, phase: 'day', beforeVote: true, seat: 11 };
  const badge = { type: 'sheriffResult', day: 1, seat: 10 };
  const first = [5, 5, 6, 6, 6, 5, null, null, null, null].map((target, i) => vote(target, 1, i + 1));
  const ask = events => history([...events, vote(7), vote(5, 2)], '昨天首投和复投各投谁？为什么换人？');
  const complete = ask([badge, exit, ...first]);
  assert.deepEqual(complete.requests[0].tally.leaders, [5, 6]);
  assert.match(complete.history[0], /7号不在复投候选/);
  for (const events of [[badge, ...first], [badge, exit, ...first.slice(0, -1)],
    [exit, ...first], [{ ...badge, seat: 5 }, exit, ...first],
    [badge, { ...exit, beforeVote: false }, ...first], [badge, ...first, exit],
    [badge, { ...exit, day: 2 }, ...first], [badge, exit, ...first.slice(0, -1), vote(5, 1, 10)]]) {
    assert.doesNotMatch(ask(events).history[0], /候选/);
  }
});

test('警上对跳追问按本人身份限定，守卫不索要查验', () => {
  const self = { role: 'GUARD', selfSeat: 11 };
  const hidden = '- 你此前的记录：第1夜你守护了2号。';
  const history = ['### 公开事件时间线', '- 第1天警长竞选报名：上警4号、11号',
    '### 第1天警上公开发言原文', '- 第1天警上 4号公开发言原文：“我是守卫。”'].join('\n');
  const task = turn(self, '第1天警长竞选平票PK发言', { SHERIFF_SPEAK: [] },
    { hidden, board: '- PK 台候选：4号、11号。', history });
  const result = decide(parseTask(task, parseTask(opening(self)).brief).view);
  assert.match(result.audit.plan.fields.追问, /4号.*守护/);
  assert.doesNotMatch(result.audit.plan.fields.追问, /选验|验人/);
});

test('核对未投时说明平台确认的原因，不能当作弃票、改票或过早交代', () => {
  for (const [outcome, label] of [['timeout', '超时'], ['error', '异常'], ['circuit', '熔断']]) {
    const missed = { type: 'missedVote', day: 1, seat: 12, round: 1, sheriff: false, outcome };
    const reply = history([missed, elect(5)], '昨天放逐首投你投了谁？');
    assert.deepEqual(reply.requests[0].ballotEventIndices, []);
    assert.deepEqual(reply.requests[0].missedEventIndices, [0]);
    assert.deepEqual(reply.requests[0].missing, []);
    for (const sentence of reply.history) {
      assert.ok(sentence.includes('放逐首投') && sentence.includes(label + '未投票'));
      assert.doesNotMatch(sentence, /5号|弃票|改票|没有可核对/);
    }
    const question = '昨天警选首投和复投你各投给谁？为什么改票？';
    const both = history([vote(6), elect(7), { ...missed, sheriff: true, round: 2 }], question);
    assert.deepEqual(both.requests[0].ballotEventIndices, [1]);
    assert.deepEqual(both.requests[0].missedEventIndices, [2]);
    for (const sentence of both.history) {
      assert.match(sentence, /警长竞选.*首投.*7号.*复投/);
      assert.ok(sentence.includes(label + '未投票'));
      assert.doesNotMatch(sentence, /6号|弃票|改票|没有变化/);
    }
    for (const bad of [{ ...missed, private: true }, { ...missed, seat: 11 }, { ...missed, day: 3 }]) {
      const unknown = history([bad], '昨天放逐首投你投了谁？');
      assert.match(unknown.history[0], /没有可核对/);
    }
    const future = decide(day([{ ...missed, day: 2 }, say('12号，今天放逐首投你投了谁？')]));
    assert.doesNotMatch(future.action.speech, /未投票/);
  }
});

test('竞选 PK 只向本轮还有发言机会的对手追问，保留查杀与争票', () => {
  const self = { role: 'SEER', selfSeat: 11 };
  const brief = parseTask(opening(self)).brief;
  const votes = twelveSeats.filter(s => ![4, 11].includes(s))
    .map((s, i) => `- 第1天警长竞选 ${s}号投票给${i % 2 ? 11 : 4}号`);
  const campaign = ['### 公开事件时间线', '- 第1天警长竞选报名：上警4号、11号', ...votes,
    '### 第1天警上公开发言原文', '- 第1天警上 4号公开发言原文：“争警徽。”',
    '- 第1天警上 11号公开发言原文：“我也参选。”'];
  const run = (hit, prior = []) => {
    const hidden = `- 你此前的记录：第1夜查验${hit}号为狼人。`;
    const history = [...campaign, ...prior].join('\n');
    const task = turn(self, '第1天警长竞选平票PK发言', { SHERIFF_SPEAK: [] },
      { hidden, board: '- PK 台候选：4号、11号。', history });
    const { action, audit } = decide(parseTask(task, brief).view);
    assert.match(action.speech, new RegExp(hit + '号是狼'));
    assert.match(action.speech, /警徽/);
    return audit.plan.fields.追问;
  };
  assert.equal(run(12), undefined);
  assert.match(run(4), /4号/);
  for (const line of ['我讲完了。', '系统超时未发言。']) {
    assert.equal(run(4, [`- 第1天警上 4号公开发言原文：“${line}”`]), undefined);
  }
});
