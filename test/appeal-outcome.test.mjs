import assert from 'node:assert/strict';
import test from 'node:test';
import { appealFor } from '../core/appeal.mjs';
import { chooseAppeal } from '../core/appeal-outcome.mjs';
import { standardTwelve, standardEight, seatsFor } from '../core/board.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';

const say = (seat, text) => ({ seat, text, type: 'speech', day: 1, round: 1 });
const vote = (seat, target, round = 1) => ({ seat, target, type: 'vote', day: 1, round });
const speak = { actionType: 'DAY_SPEAK', targets: [] };
function day(counts, changes = {}) {
  const alive = seatsFor(counts);
  return { counts, alive, selfSeat: alive.at(-1), role: 'SEER', pk: false, round: 1, phase: 'day', day: 1,
    sheriffSeat: null, events: [], limits: { speech: 360 }, options: [speak],
    privateInfo: { checks: [{ day: 1, seat: 5, wolf: true }] }, ...changes };
}

function appeal(view, target = 5) {
  const table = readTable(view);
  const { predictions } = forecastVotes(view, table, view.pk ? view.pkSeats : view.alive);
  return appealFor(view, { self: view.selfSeat, actionType: 'DAY_SPEAK', target, defense: view.pk,
    stance: view.pk ? undefined : { strength: 'pledge', pledge: target, topicSeat: target } },
  table, { prediction: seat => predictions[seat] });
}

function checkWitness(view, result) {
  const { selection, scenario } = result;
  const { from, actors, otherVotes, before, after, target } = selection;
  const settle = changes => resolveBallot({ ...view, targets: view.pk ? view.pkSeats : view.alive,
    ballots: { ...otherVotes, ...changes }, missed: scenario.missed });
  assert.deepEqual(before, settle(from));
  assert.deepEqual(after, settle(Object.fromEntries(actors.map(s => [s, target]))));
  assert.notEqual(before.exile, target);
  assert.equal(after.exile, target);
  for (const s of actors) {
    assert(result.candidates.includes(s));
    assert(!Object.hasOwn(otherVotes, s));
    assert.notEqual(from[s], target);
  }
  for (const [actor, to] of Object.entries({ ...scenario.cast, ...scenario.assumed })) {
    assert.equal(actors.includes(+actor) ? from[actor] : otherVotes[actor], to);
  }
}

test('四人 PK 单票只能换一组人再平，找最少改票人数并优先压低最高对手', () => {
  const first = [12, 12, 12, 6, 7, 7, 5, 6, 6, 5, 5, 7];
  const view = day(standardTwelve, { pk: true, pkSeats: [5, 6, 7, 12], round: 2,
    events: first.map((target, i) => vote(i + 1, target)) });
  const { action, audit } = decide(view);
  const result = audit.plan.outreach;
  assert.deepEqual(result.candidates, [1, 2, 3, 4, 8, 9]);
  assert.deepEqual(result.selection.actors, [1, 4]);
  assert.deepEqual(result.selection.from, { 1: 12, 4: 6 });
  assert.equal(result.selection.before.kind, 'repeatTie');
  assert.equal(result.selection.bounds.margin, 2);
  for (const { actor, opportunity, trial } of result.listeners) {
    if (!result.candidates.includes(actor)) continue;
    assert.equal(opportunity, undefined);
    assert.equal(trial.before.kind, 'repeatTie');
    assert.equal(trial.after.kind, 'repeatTie');
  }
  assert.match(action.speech, /【争票】.*1号、4号.*复投5号/);
  assert.match(action.speech, /若.*首投/);
  assert.doesNotMatch(action.speech, /我投|必胜|必出|已经出局/);
  checkWitness(view, result);
});

test('不集中未定票也能反转，保留同领先幅度下的听众优先顺序', () => {
  const alive = [1, 2, 3, 4, 5, 6];
  const view = day(standardTwelve, { selfSeat: 6, alive, sheriffSeat: 2 });
  const scenario = { cast: { 2: 3 }, assumed: { 1: 4, 3: 4, 6: 3 } };
  const candidates = [1, 4, 5];
  const window = { targets: alive, voters: alive, abstain: false };
  const { selection } = chooseAppeal(view, window, 3, scenario, [{ actor: 1, target: 4 }, { actor: 4 }, { actor: 5 }]);
  assert.deepEqual(selection.actors, [1]);
  assert.equal(selection.bounds.margin, 0.5);
  for (const voter of selection.unknown) {
    assert.notEqual(selection.otherVotes[voter], voter);
    assert(alive.includes(selection.otherVotes[voter]));
  }
  checkWitness(view, { selection, candidates, scenario });
});

test('独立穷举普通票和警长票的分配，逐席核对单票反转机会', () => {
  // 4 号固定支持目标，其他人可表态、弃票或保留所有选项。直接枚举完整选票。
  const alive = [1, 2, 3, 4];
  const target = 1;
  for (const sheriffSeat of [null, 1, 2, 4]) for (const abstain of [true, false]) {
    const view = day(standardTwelve, { selfSeat: 4, alive, sheriffSeat });
    const window = { targets: alive, voters: alive, abstain };
    const options = s => alive.filter(a => a !== s).concat(abstain ? [null] : []);
    const states = s => [undefined, ...options(s)];
    for (const a of states(1)) for (const b of states(2)) for (const c of states(3)) {
      const agreed = { 1: a, 2: b, 3: c, 4: target };
      const assumed = Object.fromEntries(Object.entries(agreed).filter(([, t]) => t !== undefined));
      const candidates = [2, 3].filter(s => agreed[s] !== target);
      const ranked = candidates.map(actor => ({ actor }));
      const scenario = { cast: {}, assumed };
      const { selection } = chooseAppeal(view, window, target, scenario, ranked);
      const available = s => agreed[s] === undefined ? options(s) : [agreed[s]];
      const wins = votes => {
        const tally = [0, sheriffSeat === 4 ? 3 : 2, 0, 0, 0];
        for (const [i, vote] of votes.entries()) if (vote !== null) tally[vote] += sheriffSeat === i + 1 ? 3 : 2;
        return tally[1] > Math.max(...tally.slice(2));
      };
      const pivots = new Set();
      for (const x of available(1)) for (const y of available(2)) for (const z of available(3)) {
        if (wins([x, y, z])) continue;
        if (wins([x, target, z])) pivots.add(2);
        if (wins([x, y, target])) pivots.add(3);
      }
      for (const listener of ranked) {
        assert.equal(!!listener.opportunity, pivots.has(listener.actor));
        if (listener.opportunity) checkWitness(view, { selection: listener.opportunity, candidates, scenario });
      }
      if (selection) checkWitness(view, { selection, candidates, scenario });
    }
  }
});

test('缺省首轮的实投和未投使用同一窗口，不替换本席已投的票', () => {
  const view = day(standardEight, { alive: [1, 2, 5, 8], round: undefined });
  const run = event => decide({ ...view, events: [{ ...event, day: 1 }] }).audit.plan.outreach;
  assert.equal(run({ type: 'vote', seat: 1, target: 7 }).skipped, 'ballot-conflict');
  assert.equal(run({ type: 'vote', seat: 8, target: 2 }).skipped, 'ballot-conflict');
  assert.deepEqual(run({ type: 'missedVote', seat: 1 }).scenario.missed, [1]);
  assert.deepEqual(run({ type: 'vote', seat: 1, target: 2 }).scenario.cast, { 1: 2 });
});

test('双方按公开表态各五票时，警长一票足以盖过最后一张未定票', () => {
  const order = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 12, 11];
  const spoken = order.slice(0, 10);
  const view = day(standardTwelve, { sheriffSeat: 11,
    speaking: { order, spoken, pending: [12, 11], day: 1, round: 1, complete: true, channel: 'day', source: 'board' },
    events: spoken.map(s => say(s, s === 1 ? '我还没定票。' : `我投${[2, 3, 4, 6].includes(s) ? 5 : 12}号。`)) });
  const { action, audit } = decide(view);
  const result = audit.plan.outreach;
  assert.equal(result.audience, 11);
  const { bounds } = result.selection;
  assert.deepEqual([bounds.targetWeight, bounds.rivalWeight, bounds.remaining, bounds.margin], [6.5, 5, 1, 0.5]);
  assert.equal(result.listeners.find(l => l.actor === 1).opportunity.bounds.margin, -0.5);
  assert.match(action.speech, /【争票】11号警长.*1\.5票.*投给?5号/);
  assert.doesNotMatch(action.speech, /必胜|必出|已投/);
  checkWitness(view, result);
});

test('同一方向的条件句不撤销本人已明确的同向投票表态', () => {
  const view = day(standardEight, { events: [1, 2, 3, 4, 5, 6, 7].map(s =>
    say(s, s === 1 ? '我投5号。如果5号拍身份，我也投5号。' : `我投${s < 4 ? 5 : 8}号。`)) });
  const { action, audit } = decide(view);
  const result = audit.plan.outreach;
  assert.deepEqual(result.candidates, [4, 6, 7]);
  assert.equal(result.listeners[0].state, 'announced');
  assert.equal(result.scenario.assumed[1], 5);
  assert.equal(result.selection.before.kind, 'pk');
  assert.notEqual(result.audience, 1);
  assert.doesNotMatch(action.speech, /【争票】1号/);
  checkWitness(view, result);
});

test('本席持徽但在台上也无复投权。候选、出局、实投弃票、系统未投都不能再改票', () => {
  const missed = { seat: 2, day: 1, round: 2, type: 'missedVote' };
  const view = day(standardTwelve, { alive: [1, 2, 3, 4, 5, 12], pk: true, pkSeats: [5, 12], round: 2,
    sheriffSeat: 12, events: [vote(3, 12), vote(4, 5), vote(1, null, 2), missed, { ...missed, seat: 3, sheriff: true }] });
  const result = appeal(view);
  assert.deepEqual(result.scenario, { cast: { 1: null }, assumed: { 3: 12, 4: 5 }, missed: [2] });
  assert.deepEqual(result.candidates, [3]);
  assert.equal(result.selection.after.highest, 2);
  assert.doesNotMatch(result.appeal.join(''), /我投|跟我|1\.5票/);
  checkWitness(view, result);
  for (const event of [vote(2, 12, 2), vote(5, 12, 2), vote(8, 5, 2), vote(4, 3, 2), missed]) {
    assert.equal(appeal({ ...view, events: [...view.events, event] }).skipped, 'ballot-conflict');
  }
  for (const sheriffSeat of [undefined, 11]) assert.equal(appeal({ ...view, sheriffSeat }).selection, undefined);
  for (const target of [1, 6, 12, null]) assert.equal(appeal(view, target).selection, undefined);
  assert.equal(appeal({ ...view, pkSeats: view.alive }).selection, undefined);
});

test('复投从被放逐变成无人出局也不能说成可放逐主张目标', () => {
  const view = day(standardEight, { alive: [1, 2, 3, 4, 5, 8], pk: true, pkSeats: [5, 8], round: 2,
    events: [vote(3, 8), vote(4, 5), vote(1, 8, 2), vote(2, 8, 2)] });
  const result = appeal(view);
  assert.deepEqual(result.candidates, [3]);
  const { trial } = result.listeners.find(l => l.actor === 3);
  assert.equal(trial.before.exile, 8);
  assert.equal(trial.after.kind, 'repeatTie');
  assert.equal(result.appeal, undefined);
});

test('明示候选与弃票限制优先，未定者的对照投法不依赖自票', () => {
  const targets = [1, 2, 3, 5];
  const options = [speak, { actionType: 'DAY_VOTE', targets }];
  const view = day(standardEight, { alive: [...targets, 8], options, events: [say(2, '我弃票。')] });
  const restricted = appeal(view);
  const allowed = appeal({ ...view, options: [...options, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] });
  assert.equal(allowed.listeners.find(l => l.actor === 2).opportunity.rival, null);
  for (const listener of restricted.listeners) {
    if (!listener.opportunity) continue;
    const { otherVotes, from } = listener.opportunity;
    for (const [actor, target] of Object.entries({ ...otherVotes, ...from })) {
      assert(targets.includes(target));
      assert.notEqual(+actor, target);
    }
  }
  assert.equal(appeal(view, 8).appeal, undefined);
  assert.equal(appeal({ ...view, options: [speak, { actionType: 'DAY_VOTE', targets: [1, 2] }] }).selection, undefined);
  assert.equal(appeal({ ...view, options: [speak, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] }).selection, undefined);
  assert.equal(appeal({ ...view, alive: [1, 2, 3, 8] }).selection, undefined);
  assert.equal(appeal({ ...view, sheriffSeat: 1 }).selection, undefined);
});

test('两名未定者不能自票时，寻找双方都能投的同一对手作对照', () => {
  const alive = [1, 2, 3, 4, 5];
  const view = day(standardEight, { selfSeat: 4, alive });
  const window = { voters: alive, targets: alive, abstain: true };
  const scenario = { cast: { 5: null }, assumed: { 3: 5, 4: 5 } };
  const candidates = [1, 2];
  const { selection } = chooseAppeal(view, window, 5, scenario, candidates.map(actor => ({ actor })));
  assert.equal(selection.actors.length, 1);
  assert.equal(selection.before.kind, 'pk');
  assert.equal(selection.after.exile, 5);
  assert([3, 4].includes(selection.rival));
  checkWitness(view, { candidates, scenario, selection });
});

test('独立枚举四位投票人各三种方向及实投弃票，核对最少人数和同人数最大领先幅度', () => {
  const voters = [1, 2, 3, 4];
  const targets = [5, 6, 8];
  const window = { voters, targets, abstain: true };
  for (const sheriffSeat of [null, 1, 5]) {
    const counts = sheriffSeat == null ? standardEight : standardTwelve;
    const view = day(counts, { alive: [...voters, ...targets], selfSeat: 8, sheriffSeat, pk: true, pkSeats: targets, round: 2 });
    for (let code = 0; code < 4 ** voters.length; code++) {
      const cast = {}, assumed = {};
      for (const seat of voters) {
        const target = targets[Math.floor(code / 4 ** (seat - 1)) % 4];
        if (target) assumed[seat] = target;
        else cast[seat] = null;
      }
      const ranked = voters.filter(s => assumed[s] && assumed[s] !== 5).map(actor => ({ actor }));
      let best;
      for (let mask = 0; mask < 2 ** ranked.length; mask++) {
        const changed = ranked.filter((_, i) => mask & (1 << i)).map(l => l.actor);
        const tally = { 5: 0, 6: 0, 8: 0 };
        for (const seat of voters) {
          if (!assumed[seat]) continue;
          tally[changed.includes(seat) ? 5 : assumed[seat]] += seat === sheriffSeat ? 1.5 : 1;
        }
        const margin = tally[5] - Math.max(tally[6], tally[8]);
        if (margin <= 0) continue;
        if (!best || changed.length < best.size || changed.length === best.size && margin > best.margin) {
          best = { size: changed.length, margin };
        }
      }
      const { selection } = chooseAppeal(view, window, 5, { cast, assumed }, ranked);
      if (!best?.size) assert.equal(selection, undefined);
      else assert.deepEqual({ size: selection.actors.length, margin: selection.bounds.margin }, best);
    }
  }
});

test('满场按听众子集搜索，找到最少人数即停，不展开所有人的投票笛卡尔积', () => {
  const allAgainst = day(standardTwelve, { events: Array.from({ length: 11 }, (_, i) => say(i + 1, '我投12号。')) });
  const result = appeal(allAgainst);
  assert.equal(result.selection.actors.length, 6);
  assert.equal(result.search.groups, 847); // C(10, 1) 到 C(10, 6)
  assert(result.search.comparisons <= result.search.groups);
  checkWitness(allAgainst, result);
  const open = day(standardTwelve, { sheriffSeat: 6 });
  const unknown = appeal(open);
  assert.equal(unknown.search.groups, 10);
  assert(unknown.search.comparisons <= 10 * 11 * 20);
  checkWitness(open, unknown);
});

test('附带条件和明确弃票都不能在未被动员时凭空多出一张支持票', () => {
  const conditional = day(standardEight, { events: [say(1, '我投8号。5号不解释我才投5号。'),
    ...[2, 3, 4, 5, 6, 7].map(s => say(s, '我投8号。'))] });
  const result = decide(conditional).audit.plan.outreach;
  assert.equal(result.scenario.assumed[1], 8);
  assert.equal(result.selection.actors.length, 4);
  checkWitness(conditional, result);
  for (const counts of [standardEight, standardTwelve]) {
    const self = seatsFor(counts).at(-1);
    const others = self === 8 ? [2, 3, 5] : [2, 3, 4, 5, 6];
    const view = day(counts, { alive: [1, ...others, self],
      events: [say(1, '我弃票。'), ...others.map(s => say(s, '我投' + self + '号。'))] });
    const reached = decide(view).audit.plan.outreach;
    assert.equal(reached.scenario.assumed[1], null);
    assert.equal(reached.selection.actors.length, (others.length + 1) / 2);
    checkWitness(view, reached);
  }
});

test('未定者没有其他非自票方向时，只有契约允许弃票才能取弃票作对照', () => {
  const options = [speak, { actionType: 'DAY_VOTE', targets: [1, 5] }];
  const input = day(standardEight, { alive: [1, 5, 8], events: [say(1, '我还没定票。'), say(5, '我投1号。')] });
  assert.equal(appeal({ ...input, options }).selection, undefined);
  const result = appeal({ ...input, options: [...options, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }] });
  assert.deepEqual(result.selection.from, { 1: null });
  assert.equal(result.selection.before.kind, 'pk');
  assert.equal(result.selection.after.exile, 5);
});

test('本人明确否认继续投首投对象，保留此前实投并允许重新争取', () => {
  const view = day(standardEight, { alive: [1, 2, 5, 8], pk: true, pkSeats: [5, 8], round: 2,
    events: [vote(1, 5), vote(2, 8), vote(5, 8), vote(8, 5), { ...say(1, '我不再投5号。'), round: 2 }, vote(2, 5, 2)] });
  const result = appeal(view);
  assert.equal(result.listeners[0].state, 'withdrawn');
  assert.equal(result.listeners[0].first.target, 5);
  assert.equal(result.selection.before.kind, 'repeatTie');
  checkWitness(view, result);
});
