import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { planSpeech } from '../core/plans.mjs';
import { deliver } from '../core/speech.mjs';
import { planSpeechAction, reviewAppeals } from '../evaluation/speech-action.mjs';

const say = (seat, text, day = 2) => ({ type: 'speech', day, round: 1, seat, text });
const vote = (seat, target, day = 1, round = 1) => ({ type: 'vote', day, round, seat, target });

// 全合成。同一目标有获准的言票分歧，3 号主动追问过本席原票。
function position(n = 5) {
  const order = [2, 3, 4, 5, 6];
  order.splice(n, 0, 1);
  return { counts: standardEight, selfSeat: 1, day: 2, phase: 'day', round: 1, pk: false,
    alive: [1, 2, 3, 4, 5, 6], role: 'VILLAGER', privateInfo: {},
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 190 },
    speaking: { source: 'board', complete: true, channel: 'day', day: 2, round: 1, order,
      spoken: order.slice(0, n), pending: order.slice(n) },
    events: [say(5, '我投4号。', 1), vote(5, 2), vote(1, 4), vote(2, 4), vote(6, 1),
      ...[say(2, '我投1号。'), say(3, '1号，你昨天投了谁？我倾向投1号。'), say(4, '我投1号。'),
        say(5, '我投1号。'), say(6, '我投5号。')].slice(0, n)] };
}

function planFor(view, target = 5) {
  const table = readTable(view);
  const { predictions } = forecastVotes(view, table, view.pk ? view.pkSeats : view.alive);
  return planSpeech(view, { actionType: 'DAY_SPEAK', target }, table, [], null,
    { prediction: s => predictions[s] });
}
const study = (v, options) => planSpeechAction(v, reviewAppeals(v, planFor(v)), options);
const seat = (result, actor) => result.listeners.find(l => l.actor === actor);
const request = (r, actor) => r.candidates.find(c => c.kind === 'appeal' && c.actor === actor);

test('原批准集无法定向回应摇摆席，单独复核菜单后才有该选项。硬性答复和可核据点保留', () => {
  const v = position(), p = planFor(v);
  const copy = structuredClone({ v, p });
  const strict = planSpeechAction(v, p);
  assert.equal(request(strict, 3), undefined);
  const expanded = study(v);
  assert.deepEqual({ v, p }, copy);
  assert.equal(expanded.selected.kind, 'appeal');
  assert.equal(expanded.selected.actor, 3);
  assert.equal(expanded.selected.prediction.answers, true);
  assert.equal(seat(expanded, 3).state, 'tentative');
  assert.equal(seat(expanded, 3).canReply, false);
  assert.ok(expanded.selected.gain > strict.selected.gain);
  assert.equal(expanded.candidates.find(c => c.kind === 'generic').admissible, false);
  assert.match(expanded.text, /回应3号，第1天首投我投了4号/);
  assert.match(expanded.text, /5号第1天首投说投4号，实际投了2号/);
  assert.match(expanded.text, /【争票】3号，.*考虑投5号/);
  assert.doesNotMatch(expanded.text, /平票|你已投|改票必胜/);
  assert.equal(deliver(expanded.plan, v.limits.speech).text, expanded.text);
});

test('只改一名听众，四比二能追平，复投双方无票，再平无人出局。首轮倾向不是事实', () => {
  const v = position();
  const r = study(v, { samples: 1 });
  const { votes, changed, destination, before, after } = request(r, 3).example;
  assert.deepEqual(changed, [3]);
  assert.equal(before.first.exile, 1);
  assert.equal(before.first.highest, 4);
  assert.equal(after.first.kind, 'pk');
  assert.deepEqual(after.first.leaders, [1, 5]);
  assert.deepEqual(after.first.nextVoters, [2, 3, 4, 6]);
  assert.equal(after.last.kind, 'repeatTie');
  assert.equal(after.last.exile, undefined);
  const tally = ballots => resolveBallot({ alive: v.alive, targets: v.alive, ballots });
  assert.deepEqual(before.first, tally(votes));
  assert.deepEqual(after.first, tally({ ...votes, 3: destination }));
  assert.equal(request(r, 3).favorable.targetOut, 0);
  assert.equal(request(r, 3).favorable.selfOut, 0);
  assert.ok(request(r, 3).gain > 0);
  assert.equal(readTable(v).ballots.some(b => b.day === v.day), false);
});

test('同一窗口同时比较守、澄清、争票、质询和泛泛，答复只计实发栏目', () => {
  const r = study(position(3));
  assert.deepEqual(new Set(r.candidates.map(c => c.kind)),
    new Set(['generic', 'defend', 'clarify', 'appeal', 'question']));
  assert.ok(r.candidates.find(c => c.kind === 'clarify').covered.some(a => a.topic === 'history'));
  const ask = r.candidates.find(c => c.kind === 'question');
  assert.equal(ask.actor, 5);
  assert.deepEqual(ask.prediction.actors, [6]);
  assert.equal(ask.prediction.destination, 5);
  assert.ok(r.candidates.every(c => c.prediction.accept + c.prediction.counter <= 1));
});

test('首位同证据只换发言顺序。反驳先后改变风险，无人可接话时不虚构后续传播', () => {
  const first = position(0);
  const a = study(first);
  assert.equal(request(a, 2).prediction.rebuttalAfterAudience, true);
  assert.equal(request(a, 2).prediction.follower, 3);
  const second = structuredClone(first);
  second.speaking.order = second.speaking.pending = [1, 5, 2, 3, 4, 6];
  const b = study(second);
  assert.equal(request(b, 2).prediction.rebuttalAfterAudience, false);
  assert.ok(request(a, 2).prediction.counter > request(b, 2).prediction.counter);
  assert.ok(request(a, 2).gain < request(b, 2).gain);
  const c = position(0);
  c.speaking.order = c.speaking.pending = [1, 2, 3, 4, 6, 5];
  const late = study(c).candidates.find(d => d.kind === 'question').prediction;
  assert.equal(late.relay, 0);
  assert.ok(late.actors.length && !late.actors.includes(5));
  const invalid = position(0);
  invalid.speaking.complete = false;
  const unknown = study(invalid);
  assert.equal(seat(unknown, 2).canReply, null);
  assert.ok(unknown.candidates.every(c => c.kind !== 'question' && !c.prediction.follower));
});

test('反驳和本席重选有代价。在强反制下不强求改票，不能用假设收益证明真实胜率', () => {
  const v = position(0);
  const weak = study(v, { rebuttal: 0 }), strong = study(v, { rebuttal: 3 });
  assert.equal(weak.selected.kind, 'appeal');
  assert.equal(strong.selected.kind, 'generic');
  assert.ok(request(weak, 2).gain > 0 && request(strong, 2).gain < 0);
  const fixed = study(position(), { ownFollow: 1 });
  const newVote = study(position(), { ownFollow: 0 });
  assert.ok(request(newVote, 3).gain < request(fixed, 3).gain);
  assert.throws(() => study(v, { ownFollow: 2 }), /无效/);
});

test('复投资格、首投记录、已公开复投和未投严格区分。同席缺失或重复时退回原计划', () => {
  const v = position();
  Object.assign(v, { pk: true, pkSeats: [1, 5], round: 2, speaking: undefined,
    events: [vote(1, 5, 2), vote(2, 1, 2), vote(3, 1, 2), vote(4, 5, 2), vote(5, 1, 2), vote(6, 5, 2),
      vote(2, 1, 2, 2), { type: 'missedVote', day: 2, seat: 6, round: 2 }] });
  const r = study(v);
  assert.deepEqual(r.listeners.map(l => l.actor), [2, 3, 4]);
  assert.equal(seat(r, 2).state, 'cast');
  assert.equal(seat(r, 3).history.runoff, true);
  for (const { example } of r.candidates) {
    assert.deepEqual(Object.keys(example.votes), ['2', '3', '4']);
    assert.ok(!example.changed.includes(2));
  }
  v.events.push(vote(6, 5, 2, 2));
  assert.equal(study(v).selected.reason, 'unknown-contract');
});

test('十二人警长一票半与普通票分别计算，未知警徽不推演', () => {
  const v = position();
  v.counts = standardTwelve;
  v.sheriffSeat = 3;
  assert.equal(request(study(v, { samples: 1 }), 3).example.after.first.exile, 5);
  v.sheriffSeat = null;
  assert.equal(request(study(v, { samples: 1 }), 3).example.after.first.kind, 'pk');
  delete v.sheriffSeat;
  assert.equal(study(v).selected.reason, 'unknown-contract');
});

test('同前缀改变未来、私聊、结算和未审批信息，策略与送达均不变。原话不进入模板', () => {
  const v = position(3);
  v.events[5].text += '附言不得复述暗语。';
  const p = planFor(v);
  const clean = planSpeechAction(v, reviewAppeals(v, p));
  const dirty = { ...v, events: [...v.events, { ...say(2, '我改投5号。'), private: true },
    say(5, '我投1号。'), vote(3, 5, 2), vote(2, 1, 3), { type: 'reveal', seat: 3, role: 'WOLF', day: 3 }] };
  for (const k of ['privateInfo', 'prior', 'role', 'winner', 'roles', 'actualVotes']) {
    Object.defineProperty(dirty, k, { get() { assert.fail('读取了非公开字段'); } });
  }
  const replay = planSpeechAction(dirty, reviewAppeals(dirty, p));
  assert.deepEqual(replay, clean);
  assert.doesNotMatch(JSON.stringify(replay), /暗语/);
  assert.throws(() => planSpeechAction({ ...v, phase: 'night' }, p), /同一窗口/);
  assert.throws(() => planSpeechAction(v, { ...p, self: 2 }), /同一窗口/);
});

test('撤回、转述和假设不获新争票许可。缺公开方向时原计划照常交付', () => {
  for (const text of ['我投4号。撤票。', '3号说他投4号。', '如果2号改票，我就投4号。']) {
    const v = position(0);
    v.events[0].text = text;
    const p = planFor(v);
    assert.equal(reviewAppeals(v, p), p);
    assert.equal(study(v).text, deliver(p, v.limits.speech).text);
  }
});

test('原模式能通过 createDecider 的原句白名单；短限保留披露义务和依赖', () => {
  const choose = createDecider({ ...versions, plan: (...args) => {
    const p = planSpeech(...args);
    return planSpeechAction(args[0], p).plan;
  } });
  for (const role of ['VILLAGER', 'SEER']) for (const speech of [28, 80, 190]) {
    const v = position(3);
    v.role = role;
    v.privateInfo.checks = role === 'SEER' ? [{ day: 1, seat: 5, wolf: true }] : [];
    v.limits.speech = speech;
    const prior = decide(v);
    const selected = choose(v);
    const result = planSpeechAction(v, prior.audit.plan);
    assert.equal(selected.action.speech, result.text);
    assert.ok([...result.text].length <= speech);
    for (const field of prior.audit.plan.required) assert.ok(result.delivery.selected.some(s => s.field === field));
    if (role === 'SEER') assert.match(result.text, /5号(?:查杀|是狼)/);
  }
});

test('方向全为明确表态时，原策略只批两人合流；新策略单列一票保平', () => {
  const v = position();
  v.events[6].text = '1号，你昨天投了谁？我投1号。';
  const prior = planFor(v);
  assert.equal(prior.outreach.selection.actors.length, 2);
  const changed = study(v, { samples: 1 });
  const one = changed.candidates.find(c => c.kind === 'appeal' && c.actors.length === 1 && c.actor === 3);
  assert.deepEqual(one.example.changed, [3]);
  assert.equal(one.example.after.first.kind, 'pk');
  // 多人方案也能只争取到其中一票。修正原先的整组接受率乘方后，两人合流更有利。
  assert.deepEqual(new Set(changed.selected.actors), new Set([2, 3]));
  assert.ok(changed.selected.gain > one.gain);
});

test('重排到十二人多位席号后，听众、目标与原公开证据一并迁移', () => {
  const v = position();
  const move = s => ({ 1: 12, 2: 8, 3: 10, 4: 6, 5: 11, 6: 1 })[s];
  v.counts = standardTwelve;
  v.sheriffSeat = null;
  v.selfSeat = move(v.selfSeat);
  v.alive = v.alive.map(move);
  for (const k of ['order', 'spoken', 'pending']) v.speaking[k] = v.speaking[k].map(move);
  v.events = v.events.map(e => e.type === 'vote' ? { ...e, seat: move(e.seat), target: move(e.target) } :
    { ...e, seat: move(e.seat), text: e.text.replace(/\d+(?=号)/g, move) });
  const p = planFor(v, 11);
  const r = planSpeechAction(v, reviewAppeals(v, p));
  assert.equal(r.selected.actor, 10);
  assert.equal(r.selected.prediction.destination, 11);
  assert.match(r.text, /回应10号/);
  assert.equal(r.selected.example.after.first.kind, 'pk');
});

test('无效的顺位或来源不能擦除已有表态，不依赖完整标记单独授信', () => {
  const v = position(3), p = planFor(v);
  const from = speaking => {
    const input = { ...v, speaking };
    return planSpeechAction(input, reviewAppeals(input, p));
  };
  const baseline = from(undefined);
  assert.equal(seat(baseline, 2).state, 'announced');
  assert.equal(seat(baseline, 3).state, 'tentative');
  const stale = [{ day: 1 }, { round: 2 }, { source: 'fake' }, { channel: 'sheriff' }, { complete: false }];
  for (const change of [...stale, { order: [2, 3, 4, 1, 2, 3] }, { spoken: [3, 2, 4] }, { pending: [1, 2, 3] }]) {
    const order = { ...v.speaking, pending: [1, 2, 3], ...change };
    assert.deepEqual(from(order), baseline);
  }
  // 就算分区本身合法，待说者出现在应由别人发言的已知前缀中也不能删除。
  const mismatched = { ...v.speaking, order: [5, 3, 4, 1, 2, 6], spoken: [5, 3, 4], pending: [1, 2, 6] };
  assert.deepEqual(from(mismatched), baseline);
  v.events.push(say(5, '我投1号。'));
  const unverified = from(undefined);
  assert.equal(seat(unverified, 5).state, 'announced');
  for (const change of stale) assert.deepEqual(from({ ...v.speaking, ...change }), unverified);
});

test('完整顺位先与已发言前缀对齐，普通后置发言及缺轮次占位不改变决定', () => {
  const v = position(3), p = planFor(v);
  const clean = planSpeechAction(v, reviewAppeals(v, p));
  for (const type of ['speech', 'missedSpeech']) for (const round of [1, undefined, null]) {
    const dirty = { ...v, events: [...v.events, { ...say(6, '我投1号。'), type, round }] };
    assert.deepEqual(planSpeechAction(dirty, reviewAppeals(dirty, p)), clean);
  }
  const amended = { ...v, events: [...v.events, say(2, '我撤票。')] };
  const result = planSpeechAction(amended, reviewAppeals(amended, p));
  assert.equal(seat(result, 2).state, 'withdrawn');
  assert.equal(seat(result, 2).canReply, null);
});

test('合答一段只计一次，保留两席关切和不同的响应率', () => {
  const v = position(4);
  v.events[5].text = '1号，你昨天投了谁？我投1号。';
  v.events[6].text = '1号，你昨天投了谁？我投1号。';
  const { candidates } = study(v);
  assert.equal(new Set(candidates.map(c => c.text)).size, candidates.length);
  const replies = candidates.filter(c => c.kind === 'clarify');
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.deepEqual(reply.actors, [2, 3]);
  assert.deepEqual(reply.prediction.actors, [2, 3]);
  const { responses } = reply.prediction;
  assert.deepEqual(responses.map(r => r.actor), [2, 3]);
  assert.ok(responses.every(r => r.answers));
  assert.notEqual(responses[0].accept, responses[1].accept);
  const direct = candidates.find(c => c.kind === 'appeal' && c.actors.length === 1 && c.actor === 3);
  assert.deepEqual(direct.prediction.responses.map(r => [r.actor, r.destination]), [[2, null], [3, 5]]);
});

test('两席共同响应或相反响应均保持各自边际，单人改票和共同改票由独立计票复核', () => {
  const v = position();
  v.events[6].text = '1号，你昨天投了谁？我投1号。';
  const group = study(v, { samples: 1 }).selected;
  const { responses } = group.prediction;
  assert.equal(responses.length, 2);
  assert.equal(group.scenarios.length, 2);
  function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
  }
  for (const { outcomes, expected } of group.scenarios) {
    near(outcomes.reduce((sum, o) => sum + o.mass, 0), 1);
    for (const { actor, accept, counter } of responses) {
      const amount = to => outcomes.reduce((sum, r) =>
        sum + (r.moves.some(([s, t]) => s === actor && t === to) ? r.mass : 0), 0);
      near(amount(5), accept);
      near(amount(1), counter);
    }
    let runoff = 0, targetOut = 0, selfOut = 0;
    for (const { moves, mass } of outcomes) {
      assert.ok(mass > 0);
      assert.equal(new Set(moves.map(([s]) => s)).size, moves.length);
      const votes = { ...group.example.votes, ...Object.fromEntries(moves) };
      const first = resolveBallot({ alive: v.alive, targets: v.alive, ballots: votes });
      if (first.kind === 'pk') {
        const ballots = Object.fromEntries(first.nextVoters.map(s => [s, votes[s]]));
        const last = resolveBallot({ alive: v.alive, targets: first.leaders, pk: true, ballots });
        assert.equal(last.kind, 'repeatTie');
        runoff += mass;
      } else if (first.exile === 1) selfOut += mass;
      else if (first.exile === 5) targetOut += mass;
      else assert.fail('只有两名收票人');
    }
    near(expected.runoff, runoff);
    near(expected.net, targetOut - selfOut);
    near(expected.repeatTie, runoff);
  }
  const [together, opposite] = group.scenarios;
  near(together.expected.targetOut, Math.min(...responses.map(r => r.accept)));
  near(opposite.expected.targetOut, 0);
  assert.ok(opposite.expected.runoff > together.expected.runoff);
  near(group.gain, Math.min(...group.scenarios.map(s => s.gain)));
});

test('同一组听众排序对换不改变组合估值，合答中每一票最多改一次', () => {
  const v = position();
  v.events[6].text = '1号，你昨天投了谁？我投1号。';
  const p = planFor(v);
  const group = planSpeechAction(v, p).candidates.find(c => c.kind === 'appeal');
  p.outreach.selection.actors.reverse();
  const reversed = planSpeechAction(v, p).candidates.find(c => c.kind === 'appeal');
  assert.deepEqual(reversed.scenarios, group.scenarios);
  assert.equal(reversed.gain, group.gain);
  // 多席既收到答复又听到争票时，不把同一票重复用于传递。
  const pair = position(4);
  pair.events[5].text = pair.events[6].text = '1号，你昨天投了谁？我投1号。';
  for (const c of study(pair).candidates) {
    const { responses } = c.prediction;
    assert.equal(new Set(responses.map(r => r.actor)).size, responses.length);
    for (const { outcomes } of c.scenarios) for (const { moves } of outcomes) {
      assert.equal(moves.length, new Set(moves.map(([s]) => s)).size);
    }
  }
});
