import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { createDecider, twelveVersions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { planSpeech } from '../core/plans.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { createTwelvePool } from '../evaluation/twelve-pool.mjs';
import { scoreTwelveSpeech } from '../evaluation/twelve-speech-probe.mjs';

const seed = 47006;
const behaviorSeed = seed * 37 + 97;

// 固定一种保守的发言习惯。只表关注时使用获准的原始依据，不再附加强烈的怀疑。
// 选择器由引擎复核；不固定票向、角色行动或任何后续发言。
function speaker(sentence) {
  return createDecider({ ...twelveVersions, plan(...args) {
    const [view] = args;
    const plan = planSpeech(...args);
    if (plan.actionType !== 'DAY_SPEAK' || view.pk) return plan;
    if (sentence && view.day === 2) {
      assert(plan.fields.当前判断.includes(sentence));
      assert.deepEqual(plan.required, ['当前判断']);
      return { ...plan, fields: { 当前判断: sentence }, priority: [], dependsOn: {} };
    }
    const basis = plan.stance?.basis;
    if (plan.stance?.strength === 'attention' && basis?.length &&
        basis.every(text => [plan.fields.判断依据].flat().includes(text))) {
      return { ...plan, fields: { ...plan.fields, 判断依据: basis } };
    }
    return plan;
  } });
}

// 本例从 3 号没有点名、只追问 5 号开始。对手的开场固定，不随牌手的发言策略变化。
const opening = '【身份声明】我是平民。【当前判断】我还没定票。【追问】5号，你最怀疑谁？哪条信息让你这么判断？';

function replay(sentence) {
  const self = speaker(sentence);
  const peer = speaker();
  let beforeSpeech, seer;
  const atTurn = v => v.day === 2 && !v.pk && v.options[0].actionType === 'DAY_SPEAK';
  const game = runTwelveArena({
    seed, behaviorSeed, selfSeat: 5,
    decider(v) {
      if (atTurn(v)) beforeSpeech = v;
      return self(v);
    },
    opponentFactory() {
      const other = createTwelvePool(behaviorSeed, 'mixed');
      return v => {
        if (atTurn(v) && v.selfSeat === 2) seer = v;
        if (atTurn(v) && v.selfSeat === 3) {
          const turn = peer(v);
          return { ...turn, action: { ...turn.action, speech: opening } };
        }
        return v.selfSeat % 2 ? peer(v) : other(v);
      };
    },
  });
  assert.equal(game.events[beforeSpeech.events.length].text, '【当前判断】' + sentence);
  return { beforeSpeech, seer, game };
}

// 同一发牌的两条路径是机制回归，不能当作两个独立胜率样本。
let weak;
before(() => { weak = replay('我先关注7号，还没定票。'); });

test('判断栏和依据栏里的“我现在更怀疑”和“我更怀疑”让同一个听众读到相同立场', () => {
  // 固定 2 号发言前的可见历史。旧解析只认判断栏的短句，漏掉了 7 号对其金水的怀疑。
  assert(weak.seer.privateInfo.checks.some(c => c.seat === 5 && !c.wolf));
  const listen = createTwelvePool(behaviorSeed);
  const response = (label, phrase) => {
    const view = structuredClone(weak.seer);
    const eventIndex = view.events.findIndex(e => e.day === 2 && e.type === 'speech' && e.seat === 7);
    const speech = view.events[eventIndex];
    speech.text = speech.text.replace(label, label + phrase);
    const signals = readTable(view).signals.filter(s => s.eventIndex === eventIndex);
    assert.deepEqual(signals.map(s => [s.actor, s.kind, s.target]), phrase ? [[7, 'suspect', 5]] : []);
    return listen(view).action.speech;
  };
  const short = response('【当前判断】', '我更怀疑5号。');
  assert.equal(response('【当前判断】', '我现在更怀疑5号。'), short);
  assert.equal(response('【判断依据】', '我更怀疑5号。'), short);
  assert.equal(response('【判断依据】', '我现在更怀疑5号。'), short);
  assert.match(short, /我投7号/);
  assert.match(response('【判断依据】', ''), /我倾向投6号/);
});

test('同一放逐结果下，一句怀疑改变后续票型、猎人目标和次日放逐', () => {
  const strong = replay('我更怀疑7号。我先关注7号，还没定票。');
  assert.deepEqual(weak.game.roles, strong.game.roles);
  assert.deepEqual(weak.beforeSpeech, strong.beforeSpeech);
  const { day, round, selfSeat, alive, sheriffSeat, events } = weak.beforeSpeech;
  for (const { game } of [weak, strong]) assert.deepEqual(game.events.slice(0, events.length), events);
  const window = { day, round, selfSeat, alive, sheriffSeat, eventIndex: events.length, target: 7 };
  const games = { weak: weak.game, strong: strong.game };
  const evidence = view => readTable(view).signals.filter(s => s.eventIndex === window.eventIndex);
  assert.deepEqual(evidence(weak.seer), []);
  assert(evidence(strong.seer).some(s => s.actor === 5 && s.target === 7 && s.kind === 'suspect'));
  const seerVote = game => game.events.find(e => e.day === day && e.round === round &&
    e.type === 'vote' && e.seat === 2).target;
  assert.deepEqual([seerVote(games.weak), seerVote(games.strong)], [6, 7]);
  const effect = scoreTwelveSpeech({ window, games }, 'weak', 'strong');
  assert.equal(effect.peerVotesChanged, 6);
  assert(!effect.exileChanged && effect.laterBallotsChanged);
  // 狼人会点名后，这副牌的两条路径都是狼胜，只核对过程差异，不当作胜负证据。
  for (const [key, target, next] of [['weak', 3, 8], ['strong', 8, 3]]) {
    const game = games[key];
    assert(game.events.some(e => e.day === day && e.type === 'death' && e.cause === 'exile' && e.seat === 7));
    assert(game.events.some(e => e.day === day && e.type === 'hunterResult' && e.seat === 7 && e.target === target));
    assert(game.events.some(e => e.day === day + 1 && e.type === 'death' && e.cause === 'exile' && e.seat === next));
    assert.equal(game.winner, 'WOLF');
  }
});
