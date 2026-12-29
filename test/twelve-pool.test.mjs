import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { standardTwelve, twelveSeats } from '../core/board.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { createTwelveOpponent } from '../evaluation/twelve-opponent.mjs';
import { createTwelvePool } from '../evaluation/twelve-pool.mjs';

const say = (seat, text) => ({ type: 'speech', day: 2, round: 1, seat, text });
const checks = [say(8, '我是预言家。第2夜我验了5号，是狼人。我投5号。')];

function view(events, actionType = 'DAY_VOTE', role = 'VILLAGER') {
  return {
    day: 2, selfSeat: 1, phase: 'day', role, alive: twelveSeats, counts: standardTwelve,
    round: 1, pk: false, pkSeats: [], sheriffPk: false,
    options: [{ actionType, targets: [4, 5] }], limits: { voteReason: 210 },
    privateInfo: { teammates: [], checks: [], victim: null }, events,
  };
}

test('离线对手重放完整记录也只能看到本席已经收到的技能结果', () => {
  const compare = (policy, input, privateFields) => {
    const extra = { ...input, privateInfo: { ...input.privateInfo, ...privateFields } };
    assert.deepEqual(policy(extra), policy(input));
  };
  const witch = view([], 'DAY_VOTE', 'WITCH');
  const hunter = { ...view(checks, 'HUNTER_SHOOT', 'HUNTER'), alive: twelveSeats.slice(1) };
  const seer = { ...view([], 'SEER_CHECK', 'SEER'), phase: 'night' };
  for (const create of [createTwelvePool, createTwelveOpponent]) {
    for (const seed of [1, 17, 42]) {
      const policy = create(seed, 'cautious');
      compare(policy, witch, { potions: [{ day: 3, seat: 5, kind: 'save' }] });
      compare(policy, hunter, { victim: 5, checks: [{ day: 1, seat: 5, wolf: false }] });
      compare(policy, seer, { checks: [{ day: 2, seat: 5, wolf: true }] });
      compare(policy, view([]), { teammates: [4, 5], checks: [{ day: 1, seat: 4, wolf: true }] });
    }
  }
});

test('同一席发言后听到新报验能改票；称呼、转述、同轮未来票和非本席私有资料无效', () => {
  const play = createTwelvePool(0, 'audit');
  const speaker = { ...view([], 'DAY_SPEAK'), alive: [1, 4, 5, 8], limits: { speech: 210 }, pk: true, pkSeats: [4, 5] };
  const vote = v => play(v).action.actionData.targetSeat;
  assert.equal(vote(view([])), 4);
  assert.equal(vote(view(checks)), 5);
  const prior = [say(1, '我投4号。')];
  assert.equal(vote(view(prior)), 4);
  assert.equal(vote(view([...prior, ...checks])), 5);
  assert.equal(vote(view([...prior, say(8, '1号，请解释你为什么怀疑5号？')])), 4);
  const after = view([...prior, ...checks.map(e => ({ ...e, day: 3 })),
    ...checks.map(e => ({ ...e, private: true })), ...checks.map(e => ({ ...e, round: 2 })),
    { type: 'vote', day: 2, round: 1, seat: 8, target: 5 }]);
  after.privateInfo = { teammates: [4], checks: [{ day: 1, seat: 5, wolf: true }], potions: [{ kind: 'save', seat: 4 }] };
  assert.deepEqual(play(after), play(view(prior)));
  const seer = { ...speaker, role: 'SEER', privateInfo: { teammates: [], checks: [
    { day: 1, seat: 4, wolf: true }, { day: 3, seat: 5, wolf: true },
  ] } };
  assert.match(play(seer).action.speech, /验了4号/);
  assert.doesNotMatch(play(seer).action.speech, /第3夜/);
});

test('听取立场和核验历史实票分开；同一句昨天的票要经得起票簿核对', () => {
  const play = createTwelvePool(4, 'audit');
  const pick = events => play(view(events)).action.actionData.targetSeat;
  const history = [{ type: 'vote', day: 1, round: 1, seat: 4, target: 7 }, say(4, '我投5号。')];
  assert.equal(pick([...history, say(4, '昨天我投了7号。')]), 5);
  assert.equal(pick([...history, say(4, '昨天我投了8号。')]), 4);
  assert.equal(pick([say(2, '我怀疑4号。')]), 4);
  assert.equal(pick([say(2, '我怀疑5号。')]), 5);
  assert.equal(pick([say(2, '3号说他怀疑5号，我没定票。')]), pick([]));
  const seer = view(checks, 'DAY_VOTE', 'SEER');
  seer.privateInfo.checks.push({ day: 2, seat: 5, wolf: false });
  assert.equal(play(seer).action.actionData.targetSeat, 4);
});

test('守卫避开首夜守救，技能遵守候选；女巫和猎人有强证据才动手', () => {
  const play = createTwelvePool(17, 'cautious');
  const act = (events, type, role) => play(view(events, type, role)).action;
  assert.equal(play({ ...view([], 'GUARD_ACT', 'GUARD'), day: 1 }).action.actionType, 'GUARD_PASS');
  assert.equal(act([say(4, '我是预言家。')], 'GUARD_ACT', 'GUARD').actionData.targetSeat, 4);
  assert.equal(act([], 'HUNTER_SHOOT', 'HUNTER').actionType, 'HUNTER_PASS');
  assert.equal(act([], 'WITCH_POISON', 'WITCH').actionType, 'WITCH_SKIP_POISON');
  assert.equal(act(checks, 'HUNTER_SHOOT', 'HUNTER').actionData.targetSeat, 5);
  assert.equal(act(checks, 'WITCH_POISON', 'WITCH').actionData.targetSeat, 5);
});

test('白狼王按公开威胁选择是否自爆，末狼不爆，目标排除同伴和非法席', () => {
  const play = createTwelvePool(55);
  const v = view([say(8, '我是预言家。第2夜我验了1号，是狼人。我投1号。')], 'WOLF_KING_PASS', 'WHITE_WOLF_KING');
  v.options.push({ actionType: 'WOLF_KING_EXPLODE', targets: [4, 5] });
  v.privateInfo.teammates = [4, 7, 9];
  assert.equal(play({ ...v, events: [] }).action.actionType, 'WOLF_KING_PASS');
  assert.equal(play(v).action.actionData.targetSeat, 5);
  assert.equal(play({ ...v, alive: [1, 2, 3, 5, 6, 8] }).action.actionType, 'WOLF_KING_PASS');
});

test('所有类型可直接对接裁判，整局确定性重放，分型与行为种子都影响行动', () => {
  assert.throws(() => createTwelvePool(1, 'unknown'));
  assert.throws(() => createTwelvePool(-1));
  const play = (profile, behaviorSeed = 7) => {
    const factory = () => {
      const decide = createTwelvePool(behaviorSeed, profile);
      return view => {
        const result = decide(view);
        validateAction(view, result.action);
        return result;
      };
    };
    return runTwelveArena({ seed: 13, behaviorSeed, decider: factory(), opponentFactory: factory });
  };
  const sample = play('mixed');
  assert.deepEqual(play('mixed'), sample);
  assert.notDeepEqual(play('mixed', 10).actions, sample.actions);
  const variants = ['audit', 'social', 'cautious'].map(style => play(style));
  assert(variants.every(g => g.winner || g.gap));
  assert.notDeepEqual(variants[0].actions, variants[1].actions);
  assert.notDeepEqual(variants[1].actions, variants[2].actions);
});
