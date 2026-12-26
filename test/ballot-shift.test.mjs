import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { createDecider, versions, twelveVersions } from '../core/engine.mjs';

const speak = (seat, text, day = 2) => ({ type: 'speech', seat, day, round: 1, text });
const basis = result => result.audit.delivery.speech.answers.find(a => a.topic === 'basis')?.delivered;

function game(counts, role, active = true) {
  const seats = seatsFor(counts), alive = seats.filter(s => ![7, 8].includes(s));
  const tableModel = Object.assign(rows => Object.fromEntries(rows.map(({ seat }, i) => {
    const target = i > Math.floor((rows.length - 1) / 2) ? 4 : i === 1 ? 1 : 2;
    return [seat, Object.fromEntries(rows.map(s => [s.seat, Number(target === s.seat)]))];
  })), { boardSize: seats.length });
  const scoreSpeeches = lines => lines.map(text => text === '我不认同。' ? 3 : 0);
  const run = createDecider({ ...(counts === standardEight ? versions : twelveVersions),
    ...(active && { tableModel, tableVersion: 'test', scoreSpeeches, evidenceVersion: 'test' }) });
  const checks = role === 'SEER' ? [{ day: 1, seat: 4, wolf: true }, { day: 2, seat: 6, wolf: true }] : [];
  const base = { counts, role, alive, selfSeat: 3, sheriffSeat: null, day: 2, round: 1, phase: 'day', pk: false,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 240 }, privateInfo: { checks } };
  const spoken = alive.filter(s => s !== 3);
  const events = spoken.map(s => speak(s, s === 1 && role !== 'SEER' ? '我验6号是狼。' :
    s === 4 ? '我不认同。' : '我再想想。'));
  const speaking = { day: 2, round: 1, channel: 'day', source: 'board', complete: true,
    order: [...spoken, 3], spoken, pending: [3] };
  const first = { day: 2, round: 1, ...run({ ...base, events, speaking }) };
  assert.equal(first.audit.plan.target, 6);
  assert.equal(first.audit.plan.stance.strength, role === 'SEER' ? 'pledge' : 'lean');
  const all = [...events, speak(3, first.action.speech)];
  const vote = { day: 2, round: 1, ...run({ ...base, events: all, prior: [first], limits: { voteReason: 120 },
    options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] }) };
  assert.equal(vote.audit.selected.target, active ? 4 : 6);
  vote.action.voteReason = '私下标记';
  const view = { ...base, day: 3, prior: [first, vote],
    events: [...all, { type: 'vote', day: 2, round: 1, seat: 3, target: vote.audit.selected.target }] };
  const ask = (question = '昨天放逐首投为什么改投4号？', speech = 240) =>
    run({ ...view, limits: { speech }, events: [...view.events, speak(1, '3号，' + question, 3)] });
  return { ask, view, run };
}

for (const counts of [standardEight, standardTwelve]) {
  const n = seatsFor(counts).length;
  test(n + ' 人双查杀改票要从原票复算，不能把出局影响说成对手承诺', () => {
    const { ask, view, run } = game(counts, 'SEER');
    for (const limit of [40, 240]) {
      const r = ask(undefined, limit);
      const [q] = r.audit.plan.continuity.requests;
      assert.equal(q.driver, 'impact');
      assert.equal(r.action.speech.includes(q.correction.proof), limit === 240);
      assert.equal(basis(r), limit === 240);
      assert.doesNotMatch(r.action.speech, /按票型选择合票|私下标记/);
      const later = echo => run({ ...view, day: 4, prior: [...view.prior, { day: 3, round: 1, ...r }],
        events: [...view.events, ...(echo ? [speak(3, r.action.speech, 3)] : [])] });
      assert.equal(later(true).audit.plan.continuity.commitments[0].status, limit === 240 ? 'explained' : 'changed');
      assert.equal(later(false).audit.plan.continuity.commitments[0].status, 'changed');
    }
    view.prior[1].audit.tableVote.conditional[1][1] = 0.5;
    assert.equal(basis(ask()), false);
  });
  test(n + ' 人核对实发倾向和实投，原话缺失或撤回不把试探说成承诺', () => {
    const { ask, view } = game(counts, 'VILLAGER');
    const r = ask();
    assert.equal(basis(r), true);
    assert.equal(r.audit.plan.continuity.requests[0].driver,
      ask('昨天放逐首投为什么投4号？').audit.plan.continuity.requests[0].driver);
    assert.match(r.action.speech, /倾向6号，尚未定票/);
    assert.doesNotMatch(r.action.speech, /先前说投6号|私下标记/);
    assert.deepEqual(r.audit.plan.continuity.commitments, []);
    view.events.splice(-1, 0, speak(3, '我撤回刚才的说法。'));
    assert.equal(basis(ask()), false);
    view.events.splice(-3, 2);
    assert.equal(basis(ask()), false);
  });
  test(n + ' 人错误改票前提可以核实，明示竞选票不能借用放逐依据', () => {
    const { ask } = game(counts, 'SEER', false);
    assert.match(ask('昨天放逐首投为什么改投6号？').action.speech, /没有改票/);
    const election = ask('昨天警选首投为什么改投6号？');
    assert.doesNotMatch(election.action.speech, /没有改票|首投我投了6号/);
    assert.equal(basis(election), false);
  });
}
