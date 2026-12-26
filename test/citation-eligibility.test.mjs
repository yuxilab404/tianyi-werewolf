import test from 'node:test';
import assert from 'node:assert/strict';
import { eightSeats, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const say = (seat, text, day = 1, round = 1) => ({ type: 'speech', seat, text, day, round });
const vote = (seat, target, day = 1, round = 1) => ({ type: 'vote', seat, target, day, round });
const speak = { counts: standardEight, alive: eightSeats, selfSeat: 8, role: 'VILLAGER', day: 1, round: 1,
  phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
  privateInfo: { checks: [] } };
const withdrawn = say(1, '我投3号。刚才那句作废。');
const order = [8, 1, 2, 3, 4, 5, 6];
const second = { ...speak, day: 2, alive: order,
  speaking: { order, spoken: [], pending: order, complete: true, source: 'board', channel: 'day', day: 2, round: 1 },
  events: [withdrawn, ...[2, 7, 7, 7, 7, 3, 3, 7].map((n, i) => vote(i + 1, n)),
    { type: 'death', seat: 7, day: 1, cause: 'exile' }] };

test('次日首麦与投票理由都只引用实投，撤回的承诺不构成改票或争票依据', () => {
  for (const view of [second, { ...second, options: [{ actionType: 'DAY_VOTE', targets: [1] }],
    limits: { voteReason: 180 } }]) {
    const { action, audit } = decide(view);
    assert.equal(audit.evidence.ballots[0].promised, null);
    assert.equal(audit.evidence.ballots[0].promiseEventIndex, undefined);
    assert.equal(audit.evidence.ballots[0].target, 2);
    assert.equal(audit.plan.point.kind, 'ballot');
    assert.equal(audit.plan.point.to, 2);
    assert.doesNotMatch(action.speech ?? action.voteReason, /说投3号|改投|改票|表态和实投/);
    assert.notEqual(audit.plan.outreach?.inquiry?.kind, 'switch');
    if (view === second) assert.equal(audit.plan.outreach.appeal, undefined);
  }
});

test('过半假设、预测和估值都只计仍有效的表态', () => {
  const view = { ...speak, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 5, wolf: true }] },
    events: [5, 5, 5, 8, 8, 8, 8].map((target, i) => say(i + 1, `我投${target}号。`)) };
  const baseline = decide({ ...view, events: [say(1, '我还没定票。'), ...view.events.slice(1)] }).audit;
  const { action, audit } = decide({ ...view, events: [say(1, '我投5号。刚才那句作废。'), ...view.events.slice(1)] });
  assert.deepEqual(audit.votePredictions, baseline.votePredictions);
  assert.deepEqual(audit.alternatives, baseline.alternatives);
  assert.equal(audit.evidence.announced[1], undefined);
  assert.equal(audit.plan.outreach.scenario.assumed[1], undefined);
  assert.equal(audit.plan.outreach.scenario.assumed[2], 5);
  assert.doesNotMatch(action.speech, /8票里就占5票/);
});

test('本席与他席的承诺、倾向、条件票同步失效，原表含审计下标保持不变', () => {
  const events = [{ ...say(1, '我投7号。'), private: true }, withdrawn, withdrawn,
    say(8, '我倾向投5号。'), say(2, '3号不解释我才投3号。刚才那句作废。'),
    say(8, '刚才那句作废。'), say(3, '我投5号。'), { ...say(3, '作废。'), private: true }, say(3, '作废。', 2)];
  const table = readTable({ ...speak, events });
  const original = structuredClone(table);
  const shown = citationTable(table);
  assert.deepEqual(shown.announced, { 3: 5 });
  assert.deepEqual(shown.tentative, {});
  assert.deepEqual(shown.signals.map(s => s.eventIndex), [6]);
  assert.ok(!shown.statements.some(s => s.kind === 'vote' && s.mode === 'conditional'));
  assert.deepEqual(table, original);
});

test('只撤销相应投票窗口内、实投之前的表态，不抹去实投和其他窗口记录', () => {
  const events = [say(1, '我投2号。'), vote(1, 3), say(1, '作废。'),
    say(1, '我投5号。', 1, 2), say(1, '刚才那句作废。', 1, 2), vote(1, 3, 1, 2),
    say(1, '我投4号。', 2), vote(1, 2, 2), say(1, '作废。', 3)];
  const raw = readTable({ events, day: 3 });
  const shown = citationTable(raw);
  assert.deepEqual(shown.ballots.map(b => [b.promised, b.promiseEventIndex, b.target]),
    [[2, 0, 3], [null, undefined, 3], [4, 6, 2]]);
  assert.ok(!Object.hasOwn(shown.ballots[1], 'promiseEventIndex'));
  assert.equal(raw.ballots[1].promised, 5);
  assert.deepEqual(shown.cast, raw.cast);
});

test('新方向可重新引用，限定对象、转述、条件和警选撤回不波及放逐票', () => {
  for (const text of ['我投3号。刚才那句作废。我投5号。', '我投5号。我撤回投3号。',
    '我投5号。2号说：“刚才那句作废。”', '我投5号。如果我撤回，你会怎么办？',
    '我投5号。警选，我撤回投5号。', '我投5号。我撤回身份声明。', '我投5号。警选，刚才那句作废。',
    '我投5号。我没有撤回。', '我投5号。你撤回吗？', '我投5号。刚才那句作废。我投5号。']) {
    const view = { counts: standardTwelve, events: [say(1, text)], day: 1, round: 1 };
    const shown = citationTable(readTable(view), view.counts);
    assert.deepEqual(shown.announced, { 1: 5 }, text);
    assert.equal(shown.signals[0]?.target, 5, text);
  }
  const events = [say(1, '我投5号。'), { ...say(1, '刚才那句作废。'), sheriff: true },
    { ...vote(1, 3), type: 'sheriffVote' }, vote(1, 4)];
  const shown = citationTable(readTable({ counts: standardTwelve, events, day: 2 }), standardTwelve);
  assert.equal(shown.ballots[0].promised, 5);
  assert.equal(shown.sheriffBallots[0].target, 3);
});

test('组合模型确认过的承诺可撤回，之后未获认可的方向不能重新补入', () => {
  const classify = ({ text }) => [{ kind: 'vote', target: 3, anchor: [2, 4], score: 1 }];
  for (const text of [withdrawn.text, withdrawn.text + '我投5号。']) {
    const events = [say(1, text), vote(1, 4)];
    const table = readTable({ events, day: 2 }, classify);
    const raw = structuredClone(table);
    assert.equal(table.confirmed.ballots[0].promised, null);
    assert.equal(table.statements.find(s => s.estimate).estimate.withheld, 'withdrawn');
    const shown = citationTable(table.confirmed);
    assert.equal(shown.ballots[0].promised, null);
    assert.deepEqual(table, raw);
    const active = citationTable(readTable({ ...speak, events }, classify).confirmed);
    assert.deepEqual(active.announced, {});
    assert.deepEqual(active.signals, []);
  }
});

test('本席旧表态已撤回时，只模拟本轮拟投的查杀，保留原表的本席记录', () => {
  const view = { ...speak, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 5, wolf: true }] },
    events: [say(8, '我投3号。刚才那句作废。')] };
  const { audit, action } = decide(view);
  assert.equal(audit.evidence.announced[8], undefined);
  assert.deepEqual(audit.evidence.statements.map(s => [s.kind, s.target]), [['vote', 3], ['withdraw', 3]]);
  assert.equal(audit.plan.outreach.scenario.assumed[8], 5);
  assert.doesNotMatch(action.speech, /我投3号/);
});

test('复投表态撤回后不会借首投同目标重新计入预测或假设，保留首投事实', () => {
  const events = [5, 5, 5, 5, 8, 8, 8, 8].map((n, i) => vote(i + 1, n));
  const pk = { ...speak, pk: true, round: 2, pkSeats: [5, 8], events: [...events,
    { ...say(1, '我投8号。', 1, 2), private: true }, say(1, '我投5号。刚才那句作废。', 1, 2)] };
  const table = readTable(pk);
  assert.deepEqual(citationTable(table).voteRevisions, { 1: 9 });
  assert.equal(table.voteRevisions, undefined);
  const { audit } = decide(pk);
  const { scenario, listeners } = audit.plan.outreach;
  const one = listeners.find(l => l.actor === 1);
  assert.equal(audit.votePredictions[1], undefined);
  assert.equal(one.first.target, 5);
  assert.equal(one.state, 'withdrawn');
  assert.equal(one.eventIndex, 9);
  assert.equal(scenario.assumed[1], undefined);
  assert.equal(scenario.assumed[2], 5);
  const renewed = citationTable(readTable({ ...pk, events: [...pk.events, say(1, '我改投8号。', 1, 2)] }));
  assert.equal(renewed.announced[1], 8);
  assert.equal(renewed.voteRevisions?.[1], undefined);
});

test('撤回沿用原分句的归属、席号和完整票种，否定只约束被否定的动作', () => {
  for (const tail of ['3号这票我撤回。', '３号那票作废。', '三号那票作废。', '我刚才那句作废不算数。',
    '刚才没想清楚所以撤回这票。', '我撤回这句话。']) {
    const events = [say(1, '我投3号。' + tail), vote(1, 2)];
    const table = readTable({ ...speak, day: 2, events });
    assert.equal(citationTable(table).ballots[0].promised, null, tail);
    const { action } = decide({ ...second, events: [events[0], ...second.events.slice(1)],
      options: [{ actionType: 'DAY_VOTE', targets: [1] }], limits: { voteReason: 180 } });
    assert.doesNotMatch(action.voteReason, /说投3号|说要投3号|改票|改投/);
  }
  for (const tail of ['我撤回对5号的质疑。', '请2号撤回刚才那句。', '上轮投5号的说法作废。',
    '有人说“作废。”', '我没说作废。', '刚才那句作废，说的是警徽票。']) {
    const table = readTable({ counts: standardTwelve, events: [say(1, '我投11号。' + tail)], day: 1, round: 1 });
    assert.deepEqual(citationTable(table, standardTwelve).announced, { 1: 11 }, tail);
  }
});

test('复投撤回条件方向后不沿用首投，当日撤销不影响次日表态', () => {
  const first = [5, 5, 5, 5, 8, 8, 8, 8].map((n, i) => vote(i + 1, n));
  const view = { ...speak, pk: true, round: 2, pkSeats: [5, 8],
    events: [...first, say(1, '5号不解释我才投5号。刚才那句作废。', 1, 2)] };
  const { listeners, scenario } = decide(view).audit.plan.outreach;
  assert.equal(listeners[0].state, 'withdrawn');
  assert.equal(scenario.assumed[1], undefined);
  assert.equal(scenario.assumed[2], 5);
  const later = readTable({ ...view, day: 2, round: 1, events: [...view.events, say(1, '我投5号。', 2)] });
  assert.equal(citationTable(later).announced[1], 5);
});

test('弃票之后否认单一方向不影响弃票，撤回则恢复未定', () => {
  const run = text => decide({ ...speak, role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 5, wolf: true }] },
    alive: [1, 2, 3, 5, 8], events: [say(1, text), ...[2, 3, 5].map(s => say(s, '我投8号。'))] }).audit.plan.outreach;
  assert.equal(run('我弃票。我不投5号。').scenario.assumed[1], null);
  assert.equal(run('我弃票。刚才那句作废。').scenario.assumed[1], undefined);
  assert.equal(run('我弃票。刚才那句作废。我投8号。').scenario.assumed[1], 8);
});

test('同一次发言对同一座位报验矛盾时，不凭最后一句公开女巫身份和药品', () => {
  for (const counts of [standardEight, standardTwelve]) {
    const view = { ...speak, counts, alive: counts === standardEight ? eightSeats : [...eightSeats, 9, 10, 11, 12],
      role: 'WITCH', privateInfo: { potions: [{ day: 1, kind: 'save', seat: 6 }] }, sheriffSeat: null,
      events: [say(5, '我验8号是好人。我验8号是狼。我验7号是好人。')] };
    const { audit, action } = decide(view);
    assert.equal(audit.evidence.signals.find(s => s.target === 8).kind, 'checkWolf');
    assert.equal(audit.plan.identity, undefined);
    assert.doesNotMatch(action.speech, /女巫|解药|用药记录|报我查杀/);
    assert.deepEqual(citationTable(readTable(view), counts).signals.map(s => s.target), [7]);
    const real = decide({ ...view, events: [...view.events, say(5, '我验8号是狼。')] });
    assert.equal(real.audit.plan.identity, 'WITCH');
  }
});
