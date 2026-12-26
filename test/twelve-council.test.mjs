import test from 'node:test';
import assert from 'node:assert/strict';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { readWindow } from '../core/engine.mjs';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { createTwelvePool } from '../evaluation/twelve-pool.mjs';
import { createTwelveCouncil, createTwelvePressure } from '../evaluation/twelve-council.mjs';

const say = (seat, text) => ({ day: 2, round: 1, type: 'speech', seat, text });
const claim = target => say(8, '我是预言家。第2夜我验了' + target + '号，是狼人。我投' + target + '号。');
const vote = (events = [], role = 'VILLAGER') => ({
  selfSeat: 1, day: 2, phase: 'day', role, counts: standardTwelve, round: 1, pk: false, pkSeats: [],
  options: [{ actionType: 'DAY_VOTE', targets: [4, 5] }], limits: { voteReason: 210 },
  alive: twelveSeats, sheriffSeat: 9, events,
  privateInfo: { checks: [], teammates: role === 'WOLF' ? [4, 6, 7] : [], victim: null },
});

test('无日期传徽保留本席出局前的用药，不能读取后续技能和行动', () => {
  const alive = twelveSeats.filter(s => s !== 1);
  const dead = { day: 2, seat: 1, type: 'death', phase: 'night', cause: 'night' };
  const view = {
    ...vote([{ day: 1, type: 'sheriffResult', seat: 1 }, dead], 'WITCH'),
    day: null, phase: null, alive, sheriffSeat: 1, limits: {},
    options: [{ actionType: 'SHERIFF_BADGE', targets: alive }],
  };
  const play = createTwelveCouncil(1);
  const action = p => play({ ...view, privateInfo: { ...view.privateInfo, potions: p } }).action;
  for (const seat of [7, 8]) {
    const saved = { day: 1, seat, kind: 'save' };
    assert.deepEqual(action([saved]).actionData, { targetSeat: seat });
    assert.deepEqual(action([{ ...saved, day: 3 }]), action([]));
    const potions = [saved, { day: 2, seat: 4, kind: 'poison' }];
    const future = { day: 3, seat: 9, kind: 'poison' };
    const projected = readWindow({ ...view, privateInfo: { ...view.privateInfo, potions: [...potions, future] },
      prior: [{ day: 1 }, { day: 3 }] }).view;
    assert.deepEqual(projected.privateInfo.potions, potions);
    assert.deepEqual(projected.prior, [{ day: 1 }]);
  }
  const guards = [{ day: 1, seat: null }, { day: 2, seat: 7 }, { day: 3, seat: 3 }];
  for (const [death, expected] of [[dead, guards.slice(0, 2)], [{ ...dead, private: true }, []]]) {
    const input = { ...view, events: [death], role: 'GUARD', privateInfo: { ...view.privateInfo, guards } };
    assert.deepEqual(readWindow(input).view.privateInfo.guards, expected);
  }
});

test('公开报验可改变选择，同轮未公布票、未来发言和非本席私有记录不能改变选择', () => {
  const play = createTwelveCouncil(17);
  for (const t of [4, 5]) {
    const v = vote([claim(t)]);
    assert.equal(play(v).action.actionData.targetSeat, t);
    const earlier = vote([claim(t), { ...claim(9 - t), private: true }, { ...claim(9 - t), day: 3 },
      { ...claim(9 - t), round: 2 }, { type: 'vote', day: 2, round: 1, seat: 7, target: t }]);
    earlier.privateInfo = { checks: [{ day: 1, seat: t, wolf: false }], teammates: [t],
      potions: [{ day: 1, seat: t, kind: 'save' }] };
    assert.deepEqual(play(earlier), play(v));
  }
});

test('本人验好人优先于他人查杀，后续验人不会提前进入发言', () => {
  const play = createTwelveCouncil(3);
  const v = vote([claim(5)], 'SEER');
  v.privateInfo.checks = [{ day: 1, seat: 5, wolf: false }, { day: 3, seat: 4, wolf: true }];
  assert.equal(play(v).action.actionData.targetSeat, 4);
  const { speech } = play({ ...v, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 } }).action;
  assert.match(speech, /第1夜我验了5号，是好人/);
  assert.doesNotMatch(speech, /第3夜/);
  v.privateInfo.checks.push({ day: 2, seat: 4, wolf: false });
  assert.equal(play(v).action.actionType, 'DAY_VOTE_ABSTAIN');
});

test('避嫌狼只在公开风险下改变放逐票，已有票权多数时不主动切割同伴', () => {
  let cut = 0;
  const exposed = vote([claim(4), say(2, '我投4号。'), say(3, '我投4号。')], 'WOLF');
  for (let seed = 0; seed < 48; seed++) {
    const mixed = createTwelvePool(seed);
    const play = createTwelvePressure(seed);
    const loyal = createTwelvePressure(seed, { distancing: false });
    assert.deepEqual(loyal(exposed), mixed(exposed));
    if (play(exposed).action.actionData.targetSeat === 4) cut++;
    const majority = { ...exposed, sheriffSeat: null, alive: [1, 2, 3, 4, 5, 6, 7] };
    assert.deepEqual(play(majority), mixed(majority));
    const other = vote([claim(5)], 'WOLF');
    assert.deepEqual(play(other), mixed(other));
    assert.deepEqual(play({ ...other, events: [...other.events, { ...claim(4), day: 3 }] }), play(other));
  }
  assert(cut > 0 && cut < 48);
});

test('不同强度的合成桌通过单席契约校验，同牌同种子可以重放，零采用可回到 mixed', () => {
  function play(create) {
    const opponentFactory = () => {
      const player = create(105);
      return v => {
        const result = player(v);
        validateAction(v, result.action);
        return result;
      };
    };
    return runTwelveArena({ seed: 5, behaviorSeed: 105, decider: opponentFactory(), opponentFactory });
  }
  const baseline = play(createTwelvePool);
  assert.deepEqual(play(seed => createTwelvePressure(seed, { seats: 0, distancing: false })), baseline);
  const hybrid = play(createTwelvePressure);
  assert.deepEqual(play(createTwelvePressure), hybrid);
  assert.notDeepEqual(hybrid.actions, baseline.actions);
  assert.deepEqual(hybrid.roles, baseline.roles);
  assert.deepEqual(play(seed => createTwelvePressure(seed, { seats: 12, distancing: false })), play(createTwelveCouncil));
  assert.throws(() => createTwelvePressure(12, { seats: 13 }));
  assert.throws(() => createTwelveCouncil(-1));
});

test('猎人不能借用女巫刀口筛选枪口', () => {
  const v = { ...vote([claim(5), { type: 'death', seat: 1, day: 2, cause: 'exile' },
    { type: 'reveal', seat: 1, day: 2, role: 'HUNTER' }], 'HUNTER'),
    alive: twelveSeats.slice(1), limits: {}, options: [
      { actionType: 'HUNTER_SHOOT', targets: twelveSeats.slice(1) }, { actionType: 'HUNTER_PASS', targets: [] },
    ] };
  for (const play of [createTwelveCouncil(17), createTwelvePressure(17, { seats: 12 })]) {
    const clean = play(v);
    assert.equal(clean.action.actionData.targetSeat, 5);
    assert.deepEqual(play({ ...v, privateInfo: { ...v.privateInfo, victim: 5 } }), clean);
  }
});
