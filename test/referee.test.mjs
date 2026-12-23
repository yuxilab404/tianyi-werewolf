import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { demo, play } from '../evaluation/referee.mjs';

const board = { WOLF: 2, VILLAGER: 3, SEER: 1, HUNTER: 1, WITCH: 1 };
const seats = [1, 2, 3, 4, 5, 6, 7, 8];

function reply(view, type = view.options[0].actionType, target = undefined, text = '测试') {
  const selected = view.options.find(option => option.actionType === type);
  const seat = target === undefined ? selected.targets[0] : target;
  return {
    actionType: type,
    actionData: seat == null ? {} : { targetSeat: seat },
    ...Object.fromEntries(Object.keys(view.limits).map(field => [field, text])),
  };
}

function run(options, choose = reply) {
  const game = play(options);
  const views = [];
  let step = game.next();
  while (!step.done) {
    assert(views.length < 80, 'the game must finish after finitely many actions');
    views.push(step.value);
    step = game.next(choose(step.value));
  }
  return { ...step.value, views };
}

function seek(options, predicate, choose = reply) {
  const game = play(options);
  let step = game.next();
  while (!step.done && !predicate(step.value)) step = game.next(choose(step.value));
  assert(!step.done, 'fixture must reach the requested action');
  return { game, view: step.value };
}

const targetOf = entry => entry.action.actionData.targetSeat;
const isAction = (entry, type) => entry.action.actionType === type;
const firstIs = type => view => view.options[0].actionType === type;
const skipMedicine = view => {
  const skip = view.options.find(option => ['WITCH_SKIP_SAVE', 'WITCH_SKIP_POISON'].includes(option.actionType));
  return reply(view, skip?.actionType ?? view.options[0].actionType);
};

test('default demo reproducibly reaches checks, speeches and votes on multiple days', () => {
  const first = run(demo);
  assert.deepEqual(run(), first);
  for (const type of ['SEER_CHECK', 'DAY_SPEAK', 'DAY_VOTE']) {
    const days = first.views.filter(firstIs(type)).map(view => view.day);
    assert(new Set(days).size >= 2, type);
  }
  assert.equal(first.roles[demo.selfSeat], 'SEER');
});

test('strict validation rejects malformed actions, forbidden targets and tampered views', () => {
  const malformed = [
    view => ({ ...reply(view), actionType: 'WOLF_KILL' }),
    view => reply(view, 'SEER_CHECK', view.selfSeat),
    view => reply(view, 'SEER_CHECK', '1'),
    view => reply(view, 'SEER_CHECK', 9),
    view => ({ ...reply(view), actionData: {} }),
    view => ({ ...reply(view), actionData: { targetSeat: 1, extra: 1 } }),
    view => ({ ...reply(view), speech: '字'.repeat(211) }),
    view => ({ ...reply(view), speech: '' }),
    view => ({ ...reply(view), speech: ' \t\n' }),
    view => ({ ...reply(view), speech: 1 }),
    view => ({ ...reply(view), voteReason: '测试' }),
    view => ({ actionType: 'SEER_SKIP_CHECK', actionData: {} }),
    view => reply(view, 'SEER_SKIP_CHECK', 1),
  ];
  for (const invalid of malformed) {
    const game = play(demo);
    const view = game.next().value;
    assert.throws(() => game.next(invalid(view)), /Illegal action/);
  }
  const game = play(demo);
  const view = game.next().value;
  view.options[0].targets.push(view.selfSeat);
  assert.throws(() => game.next(reply(view, 'SEER_CHECK', view.selfSeat)), /targetSeat/);

  const skill = seek(demo, firstIs('SEER_CHECK'));
  const next = skill.game.next(reply(skill.view, 'SEER_SKIP_CHECK', null, '😀'.repeat(210)));
  assert(!next.done);
  assert.deepEqual(next.value.privateInfo.checks, []);
  assert.throws(() => play({ role: 'UNKNOWN' }).next(), /role/);
  assert.throws(() => play({ selfSeat: 0 }).next(), /selfSeat/);
  assert.throws(() => play({ seed: 1.2 }).next(), /seed/);
});

test('day vote permits self-votes and abstains without a target, and requires voteReason', () => {
  const { game, view } = seek(demo, firstIs('DAY_VOTE'));
  assert(view.options[0].targets.includes(view.selfSeat));
  assert.doesNotThrow(() => game.next(reply(view, 'DAY_VOTE', view.selfSeat)));

  const abstain = seek(demo, firstIs('DAY_VOTE'));
  assert.doesNotThrow(() => abstain.game.next(reply(abstain.view, 'DAY_VOTE_ABSTAIN')));
  const invalid = seek(demo, firstIs('DAY_VOTE'));
  assert.throws(() => invalid.game.next(reply(invalid.view, 'DAY_VOTE_ABSTAIN', 1)), /actionData/);
  const wrongField = seek(demo, firstIs('DAY_VOTE'));
  assert.throws(() => wrongField.game.next({
    actionType: 'DAY_VOTE', actionData: { targetSeat: 1 }, speech: '测试',
  }), /action fields/);
  const blankReason = seek(demo, firstIs('DAY_VOTE'));
  assert.throws(() => blankReason.game.next(reply(blankReason.view, 'DAY_VOTE_ABSTAIN', null, '  ')), /voteReason/);
});

test('first-night self-save changes the actual outcome; later self-save is illegal', () => {
  const first = { seed: 4, role: 'WITCH', selfSeat: 3 };
  const saving = run(first);
  const declining = run(first, skipMedicine);
  assert.deepEqual(saving.views[0], declining.views[0]);
  assert.equal(saving.views[0].privateInfo.victim, 3);
  assert.equal(saving.views[0].options[0].actionType, 'WITCH_SAVE');
  const diedFirstNight = game => game.events.some(e => e.type === 'death' && e.day === 1 && e.phase === 'night' && e.seat === 3);
  assert(!diedFirstNight(saving));
  assert(diedFirstNight(declining));
  assert(!saving.actions.some(a => a.day === 1 && isAction(a, 'WITCH_POISON')));
  assert(!saving.views.find(view => view.day > 1 && firstIs('WITCH_SAVE')(view)));

  const later = seek({ seed: 15, role: 'WITCH', selfSeat: 3 }, view =>
    view.day > 1 && view.privateInfo.victim === 3 && firstIs('WITCH_SKIP_SAVE')(view), skipMedicine);
  assert.deepEqual(later.view.options, [{ actionType: 'WITCH_SKIP_SAVE', targets: [] }]);
  assert.throws(() => later.game.next({
    actionType: 'WITCH_SAVE', actionData: { targetSeat: 3 }, speech: '测试',
  }), /actionType/);

  const poison = seek(first, firstIs('WITCH_POISON'), skipMedicine);
  assert(!poison.view.options[0].targets.includes(3));
  assert.throws(() => poison.game.next(reply(poison.view, 'WITCH_POISON', 3)), /targetSeat/);
});

test('wolves may knife any living seat, disagree three times and resolve using a final proposal', () => {
  const ownKnife = view => firstIs('WOLF_KILL')(view) ? reply(view, 'WOLF_KILL', view.selfSeat, '私密测试短语') : reply(view);
  const runWolf = run({ seed: 1, selfSeat: 3, role: 'WOLF' }, ownKnife);
  const night = runWolf.views.filter(view => view.day === 1 && firstIs('WOLF_KILL')(view));
  assert.equal(night.length, 3);
  for (const view of night) {
    assert.deepEqual(view.options[0].targets, view.alive);
    assert(view.options[0].targets.includes(view.selfSeat));
    assert(view.options[0].targets.includes(view.privateInfo.teammates[0]));
  }
  assert.equal(night[1].round, 2);
  assert.equal(night[2].round, 3);
  const final = runWolf.actions.filter(a => a.day === 1 && a.round === 3 && isAction(a, 'WOLF_KILL'));
  assert.equal(final.length, 2);
  assert.notEqual(targetOf(final[0]), targetOf(final[1]));
  const save = runWolf.actions.find(a => a.day === 1 && isAction(a, 'WITCH_SAVE'));
  const death = runWolf.events.find(e => e.type === 'death' && e.phase === 'night' && e.day === 1);
  const resolved = save ? targetOf(save) : death.seat;
  assert(final.some(a => targetOf(a) === resolved));
  assert(!runWolf.events.some(event => event.text?.includes('私密测试短语')));
});

test('hunter opens only for a knife or exile, before last words, with shot requests free of speech', () => {
  for (const seed of [1, 6]) {
    const options = { seed, role: 'HUNTER', selfSeat: 3 };
    const { game, view } = seek(options, firstIs('HUNTER_SHOOT'));
    assert.deepEqual(view.limits, {});
    assert(!view.alive.includes(view.selfSeat));
    assert(!view.events.some(event => event.type === 'speech' && event.lastWord && event.seat === 3));
    assert.throws(() => game.next({ ...reply(view), speech: '测试' }), /action fields/);
    const completed = run(options);
    const reveal = completed.events.findIndex(event => event.type === 'reveal' && event.seat === 3);
    const death = completed.events.findIndex(event => event.type === 'death' && event.seat === 3);
    const shot = completed.events.findIndex(event => event.type === 'death' && event.cause === 'shot');
    assert(death !== -1 && death < reveal && reveal < shot);
    const words = completed.events.findIndex(event => event.type === 'speech' && event.lastWord && event.seat === 3);
    assert(words === -1 || shot < words);
  }
  const poisoned = run({ seed: 76 });
  const poison = poisoned.actions.find(entry => entry.day === 1 && isAction(entry, 'WITCH_POISON'));
  const killedHunter = targetOf(poison);
  assert.equal(poisoned.roles[killedHunter], 'HUNTER');
  assert(!poisoned.actions.some(entry => entry.seat === killedHunter
    && ['HUNTER_SHOOT', 'HUNTER_PASS'].includes(entry.action.actionType)));

  const firstNight = run({ seed: 336 });
  const hunter = Number(Object.keys(firstNight.roles).find(seat => firstNight.roles[seat] === 'HUNTER'));
  const deadAtNight = firstNight.events.filter(e => e.day === 1 && e.type === 'death' && e.cause === 'night').map(e => e.seat);
  const shot = firstNight.events.find(e => e.day === 1 && e.type === 'death' && e.cause === 'shot');
  const lastWords = firstNight.actions.filter(a => a.day === 1 && isAction(a, 'LAST_WORD'));
  assert.equal(deadAtNight.length, 2);
  assert.equal(shot.phase, 'night');
  assert.deepEqual(lastWords.slice(0, 3).map(a => [a.seat, a.lastWordNight]), [
    [hunter, true], [deadAtNight.find(seat => seat !== hunter), true], [shot.seat, true],
  ]);

  const poisonOrder = run({ seed: 547 });
  const poisonTarget = targetOf(poisonOrder.actions.find(a => a.day === 1 && isAction(a, 'WITCH_POISON')));
  assert.equal(poisonOrder.roles[poisonTarget], 'HUNTER');
  const orderedNightDeaths = poisonOrder.events.filter(e => e.type === 'death' && e.day === 1 && e.phase === 'night')
    .map(e => e.seat).sort((a, b) => a - b);
  assert.equal(orderedNightDeaths.length, 2);
  assert.notEqual(orderedNightDeaths[0], poisonTarget);
  assert.deepEqual(poisonOrder.actions.filter(a => a.day === 1 && a.lastWordNight).map(a => a.seat), orderedNightDeaths);

  const laterShot = run({ seed: 3 });
  const laterDeath = laterShot.events.find(e => e.day === 2 && e.cause === 'shot');
  assert.equal(laterDeath.phase, 'night');
  assert(!laterShot.actions.some(a => a.seat === laterDeath.seat && a.day === 2 && isAction(a, 'LAST_WORD')));
});

function leading(votes) {
  const tally = new Map();
  for (const { target } of votes) if (target !== null) tally.set(target, (tally.get(target) ?? 0) + 1);
  return [...tally].filter(([, count]) => count === Math.max(...tally.values())).map(([seat]) => seat).sort((a, b) => a - b);
}

function assertBallots(game) {
  for (let day = 1; day <= game.days; day++) {
    const events = game.events.filter(event => event.day === day);
    const first = events.filter(event => event.type === 'vote' && event.round === 1);
    const second = events.filter(event => event.type === 'vote' && event.round === 2);
    if (!first.length) continue;
    const voters = first.map(event => event.seat);
    const speakers = events.filter(e => e.type === 'speech' && !e.lastWord && e.round === 1).map(e => e.seat);
    const nightDeaths = events.filter(e => e.type === 'death' && e.phase === 'night').map(e => e.seat);
    const startSeat = nightDeaths.length
      ? voters.find(seat => seat > Math.min(...nightDeaths)) ?? voters[0]
      : speakers[0];
    const start = voters.indexOf(startSeat);
    assert.deepEqual(speakers, [...voters.slice(start), ...voters.slice(0, start)]);
    const candidates = leading(first);
    const pk = candidates.length > 1 && candidates.length < voters.length;
    const expected = pk ? leading(second) : candidates;
    if (pk) {
      assert.deepEqual(second.map(e => e.seat), voters.filter(seat => !candidates.includes(seat)));
      assert(second.every(e => e.target === null || candidates.includes(e.target)));
      assert.deepEqual(events.filter(e => e.type === 'speech' && !e.lastWord && e.round === 2).map(e => e.seat), candidates);
    } else assert.equal(second.length, 0);
    const exiled = events.find(event => event.type === 'death' && event.cause === 'exile');
    assert.equal(exiled?.seat, expected.length === 1 ? expected[0] : undefined);
  }
}

test('full tie, second tie and no second-round votes all yield peaceful days', () => {
  const tied = run({ seed: 7 });
  const votes = (game, day, round) => game.events.filter(e => e.type === 'vote' && e.day === day && e.round === round);
  assert(leading(votes(tied, 2, 2)).length > 1);
  assertBallots(tied);
  const allTied = run({ seed: 93 });
  assert.equal(leading(votes(allTied, 2, 1)).length, votes(allTied, 2, 1).length);
  assertBallots(allTied);
  const abstained = run({ seed: 504 });
  assert(votes(abstained, 3, 2).length);
  assert(votes(abstained, 3, 2).every(vote => vote.target === null));
  assertBallots(abstained);
});

test('daytime speech starts after the smallest night death including dawn shots; peaceful night is seeded', () => {
  const shot = run({ seed: 89 });
  const nightShot = shot.events.find(e => e.day === 3 && e.cause === 'shot');
  const nightKnife = shot.events.find(e => e.day === 3 && e.cause === 'night');
  assert(nightShot.seat < nightKnife.seat);
  const speech = shot.events.find(e => e.day === 3 && e.type === 'speech' && !e.lastWord);
  assert.equal(speech.seat, 7);
  assertBallots(shot);

  const peaceful = run({ seed: 1 });
  assert(!peaceful.events.some(e => e.day === 1 && e.type === 'death' && e.phase === 'night'));
  assert.equal(peaceful.events.find(e => e.day === 1 && e.type === 'speech' && !e.lastWord).seat, 6);
  assert.deepEqual(run({ seed: 1 }).events, peaceful.events);
  assertBallots(peaceful);
});

function winFor(remaining, roles) {
  const names = remaining.map(seat => roles[seat]);
  if (!names.includes('WOLF')) return 'GOOD';
  if (!names.includes('VILLAGER') || !names.some(name => ['SEER', 'HUNTER', 'WITCH'].includes(name))) return 'WOLF';
  return null;
}

function assertGame(game, role) {
  const expectedCounts = Object.fromEntries(Object.keys(board).map(name => [name, Object.values(game.roles).filter(r => r === name).length]));
  assert.deepEqual(expectedCounts, board);
  assert.equal(game.roles[game.selfSeat], role);
  const selfActions = game.actions.filter(action => action.seat === game.selfSeat);
  assert.equal(selfActions.length, game.views.length);
  for (const [index, view] of game.views.entries()) {
    assert.equal(view.selfSeat, game.selfSeat);
    assert.equal(view.role, role);
    assert.deepEqual(view.counts, board);
    assert.deepEqual(view.prior, []);
    assert.deepEqual(view.events, game.events.slice(0, view.events.length));
    assert.deepEqual(view.alive, seats.filter(seat => !view.events.some(event => event.type === 'death' && event.seat === seat)));
    assert.equal(view.events.some(event => event.type === 'reveal' && event.role !== 'HUNTER'), false);
    assert(!Object.hasOwn(view, 'roles'));
    assert(!Object.hasOwn(view, 'winner'));
    assert(!Object.hasOwn(view, 'actions'));
    const teammates = seats.filter(seat => game.roles[seat] === 'WOLF' && seat !== view.selfSeat);
    assert.deepEqual(view.privateInfo.teammates, role === 'WOLF' ? teammates : []);
    const checks = selfActions.slice(0, index).filter(a => isAction(a, 'SEER_CHECK')).map(a => ({
      day: a.day, seat: targetOf(a), wolf: game.roles[targetOf(a)] === 'WOLF',
    }));
    assert.deepEqual(view.privateInfo.checks, checks);
    if (role !== 'WITCH' || view.phase !== 'night') assert.equal(view.privateInfo.victim, null);
    if (!firstIs('WOLF_KILL')(view)) assert.equal(view.privateInfo.proposal, null);
    if (view.phase === 'night') assert(!view.events.some(e => e.day === view.day && e.type === 'death'));
    if (firstIs('DAY_VOTE')(view)) {
      assert(!view.events.some(e => e.type === 'vote' && e.day === view.day && e.round === view.round));
      assert(view.alive.includes(view.selfSeat));
    }
    if (view.lastWordNight) assert.equal(view.day, 1);
  }

  const remaining = [...seats];
  for (const [index, event] of game.events.entries()) {
    if (event.type !== 'death') continue;
    assert(remaining.includes(event.seat));
    remaining.splice(remaining.indexOf(event.seat), 1);
    const winner = winFor(remaining, game.roles);
    if (winner !== null) {
      assert.equal(index, game.events.length - 1, 'no public event after decisive death');
      assert.equal(winner, game.winner);
    }
  }
  assert.equal(winFor(remaining, game.roles), game.winner);
  assert.deepEqual(remaining, game.alive);
  assert(game.actions.filter(a => isAction(a, 'WITCH_SAVE')).length <= 1);
  assert(game.actions.filter(a => isAction(a, 'WITCH_POISON')).length <= 1);
  for (const action of game.actions.filter(a => isAction(a, 'LAST_WORD'))) {
    const death = game.events.find(event => event.type === 'death' && event.seat === action.seat);
    assert.equal(death.day, action.day);
    assert.equal(action.lastWordNight, death.phase === 'night');
    if (action.lastWordNight) assert.equal(action.day, 1);
  }
  for (let day = 1; day <= game.days; day++) {
    const night = game.actions.filter(a => a.day === day && a.phase === 'night');
    const knives = night.filter(a => isAction(a, 'WOLF_KILL'));
    const rounds = Math.max(...knives.map(a => a.round));
    assert(rounds >= 1 && rounds <= 3);
    const wolves = knives.filter(a => a.round === 1).map(a => a.seat);
    for (let round = 1; round <= rounds; round++) {
      const group = knives.filter(a => a.round === round);
      assert.deepEqual(group.map(a => a.seat), wolves);
      assert.deepEqual(group.map(a => a.seat), [...wolves].sort((a, b) => a - b));
      const disagreement = new Set(group.map(targetOf)).size > 1;
      if (round < rounds) assert(disagreement);
      else if (round < 3) assert(!disagreement);
    }
    assert.deepEqual(night.slice(0, knives.length), knives);
    const save = night.find(a => isAction(a, 'WITCH_SAVE'));
    const poison = night.find(a => isAction(a, 'WITCH_POISON'));
    assert(!(save && poison));
    if (save && save.seat === targetOf(save)) assert.equal(day, 1);
    if (poison) assert.notEqual(poison.seat, targetOf(poison));
    const deaths = game.events.filter(e => e.day === day && e.type === 'death' && e.cause === 'night');
    if (save) assert.equal(deaths.length, 0);
    else {
      assert(deaths.length);
      assert(knives.filter(a => a.round === rounds).some(a => targetOf(a) === deaths[0].seat));
    }
    if (deaths.length === 2) {
      assert(poison);
      assert.equal(deaths[1].seat, targetOf(poison));
    }
    const checks = night.filter(a => isAction(a, 'SEER_CHECK'));
    assert(checks.every(a => a.seat !== targetOf(a)));
    if (checks.length) assert.equal(night.at(-1), checks[0]);
  }
  assertBallots(game);
}

test('multi-role seeded games maintain simultaneous votes, private views, night-order and win invariants', () => {
  const winners = new Set();
  const encounteredActions = new Set();
  for (const role of Object.keys(board)) {
    for (let seed = 1; seed <= 40; seed++) {
      const game = run({ seed, selfSeat: 1 + seed % 8, role });
      assertGame(game, role);
      winners.add(game.winner);
      for (const entry of game.actions) encounteredActions.add(entry.action.actionType);
    }
  }
  assert.deepEqual(winners, new Set(['GOOD', 'WOLF']));
  assert(encounteredActions.has('HUNTER_SHOOT'));
  assert(encounteredActions.has('HUNTER_PASS'));
  assert(encounteredActions.has('WITCH_POISON'));
  assert(encounteredActions.has('DAY_VOTE_ABSTAIN'));
});
