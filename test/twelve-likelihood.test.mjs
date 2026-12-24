import test from 'node:test';
import assert from 'node:assert/strict';
import { standardTwelve as counts, twelveSeats as seats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { infer } from '../core/worlds.mjs';
import { readTable } from '../core/evidence.mjs';
import { twelveEvidence, twelveLikelihood } from '../core/twelve-likelihood.mjs';

const speech = (seat, text, day = 1) => ({ type: 'speech', seat, day, round: 1, text });
const vote = (seat, target, day = 1, round = 1) => ({ type: 'vote', seat, day, round, target });
const death = (seat, cause, day = 1) => ({ type: 'death', seat, day, cause });
const viewOf = (events, input = {}) => ({ counts, day: 2, round: 1, phase: 'day', alive: seats, selfSeat: 12,
  role: 'VILLAGER', publicHunter: true, events, options: [], ...input,
  privateInfo: { checks: [], teammates: [], ...input.privateInfo } });
function run(events, input) {
  const view = viewOf(events, input);
  return infer(view, readTable(view), view.privateInfo.checks, true);
}
const items = (events, input) => {
  const view = viewOf(events, input);
  return twelveEvidence(view, readTable(view));
};
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b);

test('认民降低狼面，发过言却没报身份抬高狼面，还没发言的人不按未报处理', () => {
  const events = [speech(1, '我是平民。'), speech(2, '过。')];
  const { estimates, claimEvidence } = run(events, { day: 1 });
  assert.ok(estimates[1].wolf < estimates[3].wolf);
  assert.ok(estimates[3].wolf < estimates[2].wolf);
  assert.deepEqual(claimEvidence, [{ seat: 1, claimed: 'VILLAGER', exiled: false }, { seat: 2, claimed: 'none', exiled: false }]);
  for (const s of seats.slice(3, 11)) close(estimates[s].wolf, estimates[3].wolf);
});

test('认民者超过四名平民名额时，各认民者的狼面随人数上升', () => {
  const wolf = n => run(seats.slice(0, n).map(s => speech(s, '我是平民。')), { day: 1 }).estimates[1].wolf;
  assert.ok(wolf(3) < wolf(5));
  assert.ok(wolf(5) < wolf(7));
});

test('单跳预言家可信但不确定，报出的狼随之升高，对跳后两人都回落', () => {
  const one = [speech(1, '我是预言家。我验4号是狼人。')];
  const alone = run(one, { day: 1 }).estimates;
  assert.ok(alone[1].seer > 0.7 && alone[1].seer < 0.97);
  assert.ok(alone[4].wolf > 0.8);
  assert.equal(alone[1].certain.seer, null);
  const both = run([...one, speech(2, '我是预言家。我验1号是狼人。')], { day: 1 }).estimates;
  assert.ok(both[1].seer < alone[1].seer);
  assert.ok(both[4].wolf < alone[4].wolf);
  assert.ok(both[1].wolf > both[5].wolf);
  assert.ok(both[1].seer + both[2].seer > 0.9);
});

test('白狼王与普狼的认民习惯不同，自称平民的狼更可能是普狼', () => {
  const { estimates } = run([speech(1, '我是平民。'), speech(2, '过。')], { day: 1 });
  assert.ok(estimates[1].king / estimates[1].wolf < 0.25);
  assert.ok(estimates[2].king / estimates[2].wolf > 0.25);
  close(seats.reduce((sum, s) => sum + estimates[s].king, 0), 1);
});

test('同向表态只计首次，报验带出的立场不重复计，复投不当成第二张票', () => {
  const events = [speech(1, '我怀疑5号。'), speech(1, '我怀疑5号。', 2),
    speech(2, '我是预言家。我验6号是狼人。我怀疑6号。'), vote(3, 5), vote(3, 4, 1, 2)];
  const { choices, reports } = items(events);
  assert.deepEqual(choices.map(c => [c.actor, c.target, c.kind]), [[1, 5, 'suspect'], [3, 5, 'vote']]);
  assert.deepEqual(reports.map(r => [r.actor, r.target, r.kind]), [[2, 6, 'checkWolf']]);
});

test('可选范围只含当时在场的人，本轮放逐者仍是当轮票的可选目标', () => {
  const alive = seats.filter(s => s !== 5 && s !== 7);
  const events = [death(7, 'night'), vote(3, 5), vote(4, 7), death(5, 'exile'), speech(6, '我怀疑5号。', 2), speech(6, '我怀疑3号。', 2)];
  const { choices } = items(events, { alive });
  assert.deepEqual(choices.map(c => [c.actor, c.target]), [[6, 3], [3, 5]]);
  assert.ok(choices[1].options.includes(5) && !choices[1].options.includes(7));
  assert.ok(!choices[0].options.includes(5));
});

test('本席的话和票不返作证据，自称狼人的原话留在审计中按未报计分', () => {
  const events = [speech(12, '我是平民。我怀疑5号。'), vote(12, 5)];
  assert.deepEqual(items(events), { claims: [], reports: [], choices: [], saves: [] });
  const claims = claimed => [{ seat: 1, claimed, exiled: false }];
  const factor = claimed => twelveLikelihood({ claims: claims(claimed), reports: [], choices: [], saves: [] });
  assert.equal(factor('WOLF').god(1, 'WITCH'), factor('none').god(1, 'WITCH'));
  assert.equal(items([speech(1, '我是狼人。')]).claims[0].claimed, 'WOLF');
});

test('女巫自己的银水降低狼面但不当成铁好人，狼人视角不使用银水', () => {
  const potions = [{ day: 1, kind: 'save', seat: 5 }];
  const witch = run([], { role: 'WITCH', privateInfo: { potions } });
  assert.ok(witch.estimates[5].wolf < witch.estimates[6].wolf / 2);
  assert.equal(witch.estimates[5].certain.wolf, null);
  const view = viewOf([], { role: 'WOLF' });
  const statements = [{ day: 1, speaker: 2, actor: 2, target: 5, kind: 'save', mode: 'direct', eventIndex: 0 }];
  const table = { ...readTable(view), statements };
  assert.deepEqual(twelveEvidence(view, table).saves, []);
  assert.equal(twelveEvidence({ ...view, role: 'VILLAGER' }, table).saves.length, 1);
});

test('长局累积大量矛盾证据时，概率仍为有限值且名额守恒', () => {
  const events = [];
  for (let day = 1; day <= 8; day++) for (const s of seats.slice(0, 11)) {
    events.push(speech(s, `我是预言家。我验${s % 11 + 1}号是${day % 2 ? '狼人' : '好人'}。我怀疑${(s + day) % 11 + 1}号。`, day), vote(s, s % 11 + 1, day));
  }
  const { estimates } = run(events, { day: 9 });
  for (const row of Object.values(estimates)) for (const [key, p] of Object.entries(row)) if (key !== 'certain') assert.ok(Number.isFinite(p));
  assert.ok(Math.abs(seats.reduce((sum, s) => sum + estimates[s].wolf, 0) - 4) < 1e-9);
});

test('只报查验没说身份的人按自称预言家计分，撤回后恢复为未报', () => {
  const claimed = events => items(events).claims.find(c => c.seat === 1).claimed;
  assert.equal(claimed([speech(1, '我验4号是狼人。')]), 'SEER');
  assert.equal(claimed([speech(1, '我验4号是狼人。'), speech(1, '我撤回身份声明。', 2)]), 'none');
});

test('历史里有重复发言时，出局先后仍按原始下标比较', () => {
  const alive = seats.filter(s => s !== 5);
  const core = [speech(2, '我怀疑5号。'), death(5, 'exile')];
  const again = Array(3).fill(speech(1, '过。'));
  const wolf = events => decide(viewOf(events, { alive, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    limits: { speech: 210 } })).audit.wolfProbabilities;
  assert.deepEqual(wolf([...again, ...core]), wolf([again[0], ...core]));
  const view = viewOf([...again, ...core], { alive });
  const table = readTable(view);
  const compact = twelveEvidence({ ...view, events: table.events }, table).choices;
  assert.deepEqual(compact.map(c => [c.actor, c.target]), [[2, 5]]);
  assert.ok(compact[0].options.includes(5));
});

test('首轮没有投票记录的人，复投票也不当成首轮票', () => {
  assert.deepEqual(items([vote(3, 4, 1, 2)]).choices, []);
  assert.equal(items([vote(3, 4, 1, 1)]).choices.length, 1);
});

test('没有计分的条件报验不吞掉同段的直接怀疑', () => {
  const targets = text => items([speech(1, text)]).choices.map(c => [c.actor, c.target, c.kind]);
  assert.deepEqual(targets('我是平民。我怀疑5号。'), [[1, 5, 'suspect']]);
  assert.deepEqual(targets('我是平民。如果我验5号是狼人。我怀疑5号。'), [[1, 5, 'suspect']]);
  const repeated = '我是预言家。我验5号是狼人。我怀疑5号。';
  assert.deepEqual(items([speech(1, repeated), speech(1, repeated, 2)]).choices, []);
});
