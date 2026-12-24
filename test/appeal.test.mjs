import test from 'node:test';
import assert from 'node:assert/strict';
import { appealFor } from '../core/appeal.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { resolveBallot } from '../core/consequences.mjs';

const say = (seat, text, day = 2, round = 1) => ({ type: 'speech', seat, text, day, round });
const vote = (seat, target, day = 2, round = 1) => ({ type: 'vote', seat, target, day, round });
const speak = { actionType: 'DAY_SPEAK', targets: [] };
const pledge = { strength: 'pledge', topicSeat: 5, pledge: 5 };
const setup = { selfSeat: 4, day: 2, phase: 'day', alive: [1, 2, 3, 4, 5],
  options: [speak], pk: false, round: 1, events: [] };
function run(input, overrides = {}, classify) {
  const view = { ...setup, ...input };
  const plan = { self: view.selfSeat, target: 5, actionType: 'DAY_SPEAK',
    defense: view.pk, stance: view.pk ? undefined : pledge, ...overrides };
  const table = readTable(view, classify);
  const { predictions } = forecastVotes(view, table, view.pk ? view.pkSeats : view.alive);
  return appealFor(view, plan, table.confirmed ?? table, { prediction: s => predictions[s] });
}

test('条件票能争取。实投、表态和临界票分支分开，反事实只换听众的一票', () => {
  const events = [say(1, '我投5号。'), say(2, '3号不解释我才投3号。')];
  const result = run({ events });
  assert.equal(result.audience, 2);
  assert.deepEqual(result.scenario, { cast: {}, assumed: { 1: 5, 4: 5 } });
  assert.deepEqual(result.candidates, [2, 3]);
  const two = result.listeners.find(l => l.actor === 2);
  assert.equal(two.state, 'conditional');
  assert.equal(two.eventIndex, 1);
  assert.equal(two.target, 3);
  assert.match(result.appeal[0], /若你我和1号都投5号，5票里就占3票/);
  const { rival, otherVotes, before, after } = two.opportunity;
  assert.equal(rival, 3);
  for (const [target, outcome] of [[rival, before], [5, after]]) {
    assert.deepEqual(outcome, resolveBallot({ alive: setup.alive, targets: setup.alive,
      ballots: { ...otherVotes, 2: target } }));
  }
  assert.notEqual(before.exile, 5);
  assert.equal(after.exile, 5);
  for (const line of result.appeal) {
    assert.match(line, /2号.*投5号/);
    assert.doesNotMatch(line, /3号|已投|定票|必出/);
  }
});

test('明确反对、条件压力、倾向、撤回、未定和未知分别审计，转述不归给说话人', () => {
  const events = [say(1, '我投4号。'), say(2, '4号不解释我才投4号。'), say(3, '我倾向投4号。'),
    say(5, '我投4号。撤票。'), say(6, '我还没定票。'), say(7, '2号说我投4号。')];
  const result = run({ events, alive: [1, 2, 3, 4, 5, 6, 7, 8] });
  assert.deepEqual(result.listeners.map(l => l.state),
    ['announced', 'conditional', 'tentative', 'withdrawn', 'open', 'unknown', 'unknown']);
  assert.deepEqual(result.listeners.filter(l => l.pressure).map(l => l.actor), [1, 2, 3]);
  assert.deepEqual(result.scenario.assumed, { 1: 4, 4: 5 });
  assert.equal(result.audience, 2);
});

test('三人残局只争取另一位听众，票数依赖双方都投，核对问题登记', () => {
  const result = run({ alive: [2, 4, 5] }, { questions: [{ actor: 2, topics: ['plan'], eventIndex: 0 }] });
  assert.equal(result.audience, 2);
  assert.equal(result.listeners[0].asked, true);
  assert.match(result.appeal[0], /都投5号.*2票/);
  assert.equal(result.probe, undefined);
});

test('发言时按公开依据争票。私下信息及未核准的条件不改变说辞', () => {
  const input = { events: [say(1, '我投4号。'), say(2, '我还没定票。')] };
  const result = run(input);
  assert.deepEqual(run({ ...input, privateInfo: { teammates: [2], proposal: 3, victim: 1 },
    events: [...input.events, { ...say(2, '我投5号。暗号。'), private: true }, say(2, '我投5号。', 3)] }), result);
  for (const strength of ['none', 'attention']) assert.equal(run(input, { stance: { strength } }).appeal, undefined);
  for (const target of [null, 4, 7]) assert.equal(run(input, { target }).appeal, undefined);
  assert.equal(run({ phase: 'night' }).appeal, undefined);
  assert.equal(run({}, { stance: { ...pledge, topicSeat: 3 } }).appeal, undefined);
  assert.equal(run({}, { stance: { ...pledge, pledge: 3 } }).appeal, undefined);
  assert.equal(run({}, { self: 1 }).appeal, undefined);
  assert.equal(run({}, { actionType: 'LAST_WORD' }).appeal, undefined);
  assert.equal(run({ options: [{ actionType: 'DAY_VOTE', targets: setup.alive }] }).appeal, undefined);
});

test('PK 只争台下，优先首投给我的席位，上一轮实投不算这轮承诺', () => {
  const input = { pk: true, pkSeats: [4, 5], round: 2, alive: [1, 2, 3, 4, 5, 6],
    events: [vote(1, 4), vote(2, 4), vote(3, 5), vote(4, 5), vote(5, 4), vote(6, 5), vote(7, 4, 1)] };
  const result = run(input);
  assert.deepEqual(result.listeners.map(l => l.actor), [1, 2, 3, 6]);
  assert.deepEqual(result.candidates, [1, 2]);
  assert.deepEqual(result.scenario, { cast: {}, assumed: { 1: 4, 2: 4, 3: 5, 6: 5 } });
  assert.equal(result.audience, 1);
  assert.equal(result.listeners[0].opportunity.before.kind, 'repeatTie');
  assert.equal(result.listeners[0].opportunity.after.exile, 5);
  assert.match(result.appeal[0], /1号.*首投.*复投5号/);
  assert.doesNotMatch(result.appeal.join(''), /我投|跟我/);
  for (const pkSeats of [[], [4, 3], [5, 6], [4, 5, 5], [4, 5, 7]]) {
    assert.equal(run({ ...input, pkSeats }).appeal, undefined);
  }
});

test('复投已揭晓的票固定，无法改变结局时不喊话', () => {
  const events = [vote(1, 4, 2, 2), vote(2, 4, 2, 2)];
  const result = run({ events, pk: true, round: 2, pkSeats: [4, 5] });
  assert.deepEqual(result.candidates, [3]);
  assert.deepEqual(result.scenario.cast, { 1: 4, 2: 4 });
  assert.equal(result.appeal, undefined);
  const conflict = run({ events: [vote(1, 3, 2, 2)], pk: true, round: 2, pkSeats: [4, 5] });
  assert.deepEqual(conflict, { skipped: 'ballot-conflict' });
});

test('只有天亮记录时保留空审计，不读取额外估计', () => {
  const unused = new Proxy({}, { get() { assert.fail('无可核票型'); } });
  assert.deepEqual(appealFor(setup, { self: 4, actionType: 'DAY_SPEAK' }, { events: [] }, unused), {});
});

test('核实改票后向仍能答的当事人追问，已问过或本轮发言过时停止', () => {
  const events = [say(5, '我投3号。', 1), vote(5, 2, 1)];
  const speaking = { pending: [4, 5], spoken: [1, 2, 3], complete: true };
  const options = { stance: { strength: 'lean', topicSeat: 5, drivers: ['switch'] },
    point: { kind: 'switch', eventIndex: 1, from: 3, to: 2, day: 1 } };
  const result = run({ events, speaking }, options);
  assert.equal(result.inquiry.actor, 5);
  assert.equal(result.inquiry.kind, 'switch');
  for (const line of result.probe) assert.match(line, /5号.*第1天首投.*3号.*改投2号/);
  for (const continuity of [{ suppressProbe: true }, { inquiries: [result.inquiry] }]) {
    assert.equal(run({ events, speaking }, { ...options, continuity }).probe, undefined);
  }
  assert.equal(run({ events: [...events, say(5, '因为我听到了新报验。')], speaking }, options).probe, undefined);
  assert.equal(run({ events: [say(5, '如果3号不解释，我投3号。', 1), events[1]], speaking },
    options).probe, undefined);
  for (const value of [undefined, { ...speaking, complete: false }, { ...speaking, round: 2 },
    { ...speaking, pending: [4] }, { ...speaking, pending: [5, 4] }]) {
    assert.equal(run({ events, speaking: value }, options).probe, undefined);
  }
});

test('无公开目标时不暴露内部排序。已有关注时向其他待发言者求证，问过的人不再问', () => {
  const speaking = { pending: [4, 1, 2, 5], spoken: [3], complete: true };
  const result = run({ speaking }, { stance: { strength: 'none' } });
  assert.equal(result.inquiry.target, null);
  assert.doesNotMatch(result.probe.join(''), /5号/);
  const next = run({ speaking }, { stance: { strength: 'none' }, continuity: { inquiries: [result.inquiry] } });
  assert.equal(next.inquiry.actor, 2);
  const attention = run({ speaking }, { stance: { strength: 'attention' } });
  assert.equal(attention.inquiry.target, 5);
  assert.match(attention.probe[0], /1号.*5号/);
  assert.equal(attention.appeal, undefined);
});

test('双路未确认的承诺和倾向不能进入过半条件。明确怀疑单独登记', () => {
  const events = [say(1, '我投5号。')];
  const rejected = run({ events }, {}, () => []);
  assert.deepEqual(rejected.scenario.assumed, { 4: 5 });
  assert.doesNotMatch(rejected.appeal[0], /票里/);
  const result = run({ events: [say(1, '我倾向投5号。'), say(2, '我怀疑4号。'), say(3, '我是平民。')] });
  assert.deepEqual(result.scenario.assumed, { 4: 5 });
  assert.doesNotMatch(result.appeal[0], /票里/);
  assert.deepEqual(result.listeners[1].challenge, { kind: 'suspect', eventIndex: 1 });
  assert.equal(result.listeners[1].state, 'unknown');
  assert.equal(result.listeners[2].spoke, true);
  assert.equal(result.listeners[3].spoke, false);
});
