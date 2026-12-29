import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { planSpeech } from '../core/plans.mjs';
import { deliver } from '../core/speech.mjs';

const speech = { actionType: 'DAY_SPEAK', targets: [] };
const vote = (seat, target, round = 1) => ({ type: 'vote', day: 1, round, seat, target });
const gone = { type: 'death', day: 1, seat: 2, cause: 'exile' };
const ask = (seat, a, b) => ({ type: 'speech', day: 3, round: 1, seat,
  text: '3号请明确对' + a + '、' + b + '的态度。' });
const row = (target, own) => ({ actionType: 'DAY_SPEAK', target, own, score: own + .8, impact: 0, support: 0 });

for (const counts of [standardEight, standardTwelve]) {
  const seats = seatsFor(counts);
  const n = seats.length;
  const target = n - 1, peer = n, rival = n - 2;
  const ballots = [vote(target, 2), vote(rival, 4), vote(peer, 2), vote(5, 2), vote(2, target)];
  const question = ask(1, target, peer);
  const table = [...ballots, gone];
  const alive = seats.filter(s => s !== 2);
  function run(events, { living = alive, limit = 210, certainty, role = 'VILLAGER' } = {}) {
    const view = { counts, selfSeat: 3, role, alive: living, day: 3, phase: 'day', round: 1,
      sheriffSeat: null, options: [speech], events, limits: { speech: limit } };
    const rows = living.filter(s => s !== 3).map(s => row(s, s === target ? .5 : s === rival ? .2 : .1))
      .sort((a, b) => b.score - a.score);
    const plan = planSpeech(view, rows[0], readTable(view), [], undefined, {
      compare: () => rows,
      estimate: s => ({ wolf: s === target ? .75 : .55, certain: { wolf: s === peer ? certainty ?? null : null } }),
    });
    return { plan, ...deliver(plan, limit) };
  }

  test(n + '席只对仍参与判断且身份未知的两席比较狼嫌', () => {
    const past = [...table, { type: 'death', day: 2, cause: 'night', seat: peer }];
    for (const result of [
      run([...past, question], { living: alive.filter(s => s !== peer) }),
      run([...table, { type: 'reveal', day: 2, seat: peer, role: 'WOLF' }, question]),
      run([...table, { type: 'reveal', day: 2, seat: target, role: 'HUNTER' }, question]),
      run([...table, question], { certainty: false }),
      run([...table, question], { certainty: true }),
      run([...table, question], { role: 'WOLF' }),
    ]) {
      const item = result.plan.assessments[0];
      assert.doesNotMatch(item.text.join(''), /更怀疑|定为狼/);
      assert.equal(item.shared, undefined);
    }
  });

  test(n + '席同轮投票与放逐取原始下标，复投与警选独立', () => {
    for (const round of [1, 2]) {
      const votes = ballots.map(v => v.seat === 2 ? v : { ...v, round });
      if (round === 2) votes.unshift(votes.pop());
      const events = [{ ...vote(1, 4), private: true }, ...votes,
        { ...gone, pk: round === 2 }, question];
      const { plan, text } = run(events);
      assert.ok(plan.stance.suspicionSeats.includes(peer));
      assert.ok(plan.stance.suspicionSeats.includes(target));
      assert.deepEqual(plan.assessments[0].eventIndices, round === 1 ? [1, 3, 5, 6] : [2, 4, 6]);
      assert.ok(text.includes('两人里我更怀疑' + target + '号'));
      assert.equal(text.includes('，2号投了' + target + '号'), round === 1);
      assert.doesNotMatch(text, /模型|概率|估值|合票|私聊|刀口/);
    }
    for (const events of [
      [...ballots, { ...gone, round: 2 }], [...ballots, { ...gone, pk: true }],
      [...ballots.map(v => ({ ...v, round: 2 })), { ...gone, pk: true }],
      [...ballots, { type: 'missedVote', day: 1, round: 2, seat: 1 }, gone],
      [...ballots, { type: 'exileRunoff', day: 1, round: 2, seats: [2, 4] }, gone],
      [...ballots, { ...gone, day: 2 }], [...ballots, { ...gone, cause: 'night' }],
      [ballots[0], ballots[1], gone, ...ballots.slice(2)],
      ...[{ sheriff: true }, { type: 'sheriffVote' }, { round: 2 }, { day: 2 }, { private: true }]
        .map(change => table.map(e => e.seat === peer ? { ...e, ...change } : e)),
    ]) {
      const { plan } = run([...events, question]);
      assert.equal(plan.assessments[0].shared, undefined, JSON.stringify(events));
      assert.doesNotMatch(plan.assessments[0].text[0], /随后被放逐|更怀疑/);
    }
  });

  test(n + '席多组同票只共享同一组证据，另一组按实发文字单独记答', () => {
    const events = [...table, ask(5, target, 5), question, ask(4, peer, target)];
    const observed = new Set();
    for (const limit of [24, 68, 100, 210]) {
      const { plan, delivery, text } = run(events, { limit });
      assert.equal(plan.assessments.length, 3);
      const shared = plan.assessments.filter(a => a.shared);
      assert.equal(shared.length, 2);
      assert.deepEqual(shared[0].text, shared[1].text);
      assert.deepEqual(shared[0].eventIndices, shared[1].eventIndices);
      for (const item of plan.assessments) {
        const answer = plan.answers.find(a => a.id === item.id);
        const selected = delivery.selected.find(s => s.field === answer.field);
        const sent = !!selected && answer.variants.includes(selected.variant);
        assert.equal(sent, item.text.some(t => text.includes(t)), text);
        if (!item.shared) {
          assert.equal(answer.field, '回应提问');
          observed.add(sent);
        }
      }
    }
    assert.equal(observed.size, 2);
  });
}
