import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { twelveSeats } from '../core/board.mjs';
import { baselineDecide as decide, decide as runtime, createDecider, twelveVersions } from '../core/engine.mjs';
import { deliver } from '../core/speech.mjs';
import { runTwelveArena } from '../evaluation/twelve-arena.mjs';
import { createDayKing } from '../evaluation/twelve-king-day.mjs';
import { createElectionKing } from '../evaluation/twelve-king-election.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const king = { role: 'WHITE_WOLF_KING', selfSeat: 12, teammates: [1, 4, 7] };
const brief = parseTask(opening(king)).brief;
const skill = 'WOLF_KING_EXPLODE', hold = 'WOLF_KING_PASS', talk = 'DAY_SPEAK';
const play = createDayKing({ enabled: true });
const list = xs => xs.map(s => s + '号').join('、');
const report = '我是预言家。第一夜我验10号是好人。第二夜我验7号是狼人。第三夜我验11号是好人。昨晚我验1号是狼人。';
const vote = '我投1号。';

function windowOf({ day = 4, alive = [1, 9, 10, 11, 12], spoken = [9, 10, 11, 12],
  merged = false, sheriff = 1, lines = {}, legal = alive.filter(s => s !== 12) } = {}) {
  const text = { 9: report + vote, 10: vote, 11: vote, ...lines };
  const order = [...spoken, ...alive.filter(s => !spoken.includes(s))];
  const board = merged ? '- 当前发言座位：12号。\n- 当天发言顺序：' + list(order) +
    '；当天已发言：' + list(spoken) + '；当天尚未发言：' + list(order.slice(spoken.length)) + '。' :
    '- 此刻处于普通白天发言阶段，可以发动自爆。';
  const history = ['### 公开事件时间线', '- 第1天警长竞选报名：上警' + sheriff + '号',
    '- 第1天警长竞选结果：' + sheriff + '号当选警长', '### 第' + day + '天白天公开发言原文',
    ...spoken.map(s => '- 第' + day + '天 ' + s + '号公开发言原文：“' + (text[s] ?? '我先听完。') + '”')].join('\n');
  const stage = '第' + day + (merged ? '天白天发言' : '天白狼王自爆判断窗口');
  const menu = { [merged ? talk : hold]: [], [skill]: legal };
  const dead = twelveSeats.filter(s => !alive.includes(s));
  return parseTask(turn(king, stage, menu, { board, history, dead }), brief).view;
}

function checked(v) {
  const snapshot = structuredClone(v);
  const result = play(v);
  const { action, audit } = result;
  assert.deepEqual(v, snapshot);
  validateAction(v, action);
  assert.equal(audit.delivery.speech.verified, true);
  assert.deepEqual(audit.selected.actionData, action.actionData);
  assert.equal(audit.alternatives[0].actionType, action.actionType);
  assert.equal(audit.alternatives[0].target, audit.selected.target);
  const original = decide(v);
  if (!audit.option) assert.deepEqual(result, original);
  else {
    assert.equal(action.actionType, skill);
    assert.equal(audit.plan.audience, 'skill');
    assert.equal(audit.plan.target, action.actionData.targetSeat);
    assert.deepEqual(new Set(audit.alternatives), new Set(original.audit.alternatives));
    assert.deepEqual(deliver(audit.plan, v.limits.speech), { text: action.speech, delivery: audit.delivery.speech });
    assert.doesNotMatch(action.speech, /屠边|队友|私聊|刀口|真预|查杀/);
  }
  return result;
}

test('默认关闭。只在末段可改选，保留全部候选依据及技能专用理由', () => {
  assert.equal(createDayKing(), decide);
  assert.throws(() => createDayKing({ enabled: 1 }));
  for (const args of [{}, { spoken: [9, 10, 11, 12, 1] }, { merged: true, sheriff: 12, spoken: [1, 9, 10, 11] }]) {
    const v = windowOf(args);
    const result = checked(v);
    assert.equal(result.action.actionData.targetSeat, 9);
    assert.equal(result.audit.option.reports.length, 4);
    assert.equal(result.audit.option.majority, true);
    assert.equal(result.audit.option.committed, 3);
    assert.equal(result.audit.option.total, 5.5);
    assert.deepEqual(createElectionKing({ mode: 'main', day: true })(v), result);
    assert.deepEqual(createElectionKing({ mode: 'main' })(v), decide(v));
  }
});

test('查杀、倾向和怀疑都不是定票，弃票、否认或撤回后不靠查杀补回压力', () => {
  for (const revision of ['', '我弃票。', '我不投1号。', '我投1号。我撤回对1号的投票。', '我倾向投1号。', '我怀疑1号。']) {
    const lines = { 9: report + revision };
    // 双狼时若报验者是猎人，枪口可能打掉最后一狼。队外明确表态未过半时保留技能。
    assert.equal(checked(windowOf({ lines })).action.actionType, hold, revision);
    const v = windowOf({ alive: [1, 4, 9, 10, 11, 12], spoken: [4, 9, 10, 11, 12, 1], lines });
    const { option } = checked(v).audit;
    assert.equal(option.committed, 2);
    const pressure = option.evidence.find(e => e.actor === 9);
    if (!revision) {
      assert.equal(pressure.source, 'checkWolf');
      assert.equal(pressure.mass, 0.43);
    } else if (revision.includes('倾向')) assert.equal(pressure.source, 'tentative');
    else if (revision.includes('怀疑')) assert.equal(pressure.source, 'suspect');
    else assert.equal(pressure, undefined, revision);
  }
});

test('发言进度、名额、合法目标和本人报验必须同时成立，警徽和菜单不能筛掉对跳', () => {
  const rival = { 10: '我是预言家。我验9号是好人。我投1号。' };
  for (const args of [{ spoken: [9, 10, 12] }, { spoken: [9, 10, 11, 1] },
    { sheriff: 12, spoken: [1, 9, 10, 11, 12] }, { legal: [1] }, { lines: rival, legal: [9] },
    { sheriff: 9, spoken: [10, 11, 12, 1, 9], lines: rival },
    { day: 1, alive: twelveSeats, spoken: twelveSeats.slice(1),
      lines: { 9: '我是预言家。我验10号是好人。我验11号是好人。' + vote } }]) {
    assert.equal(checked(windowOf(args)).audit.option, undefined);
  }
  for (const line of ['我是预言家。第一夜我验10号是好人。第一夜我验11号是狼人。第二夜我验1号是狼人。',
    '我是预言家。我验1号是好人。', '我是预言家。我验9号是好人。', '他说“我是预言家。我验1号是狼人。”',
    '我是预言家。第一夜我验10号是好人。我撤回第一夜的查验。', report + '我不跳预言家了。', report + '我是猎人。']) {
    assert.equal(checked(windowOf({ lines: { 9: line + vote } })).action.actionType, hold, line);
  }
  const v = windowOf();
  for (const fields of [{ windowKey: 'day-3' }, { sheriffSeat: undefined }, { pk: true }, { sheriffPk: true }]) {
    assert.deepEqual(play({ ...v, ...fields }), decide({ ...v, ...fields }));
  }
  const merged = windowOf({ merged: true, sheriff: 12, spoken: [1, 9, 10, 11] });
  delete merged.speaking;
  assert.equal(checked(merged).action.actionType, talk);
});

test('不借用别席私聊、未来投票、出局、身份和结算。已核实的身份冲突会阻止出手', () => {
  const v = windowOf(), answer = checked(v);
  const later = [
    { day: 4, seat: 9, round: 1, type: 'speech', private: true, text: '我是猎人。' },
    { day: 4, seat: 1, round: 1, type: 'speech', afterVote: true, text: '我投11号。' },
    { day: 4, seat: 11, round: 1, type: 'vote', target: 1 },
    { day: 4, seat: 1, round: 2, type: 'speech', text: '我投11号。' },
    { day: 4, seat: 9, type: 'death', cause: 'explode' },
    { day: 5, seat: 9, type: 'death', cause: 'night' },
  ];
  assert.deepEqual(checked({ ...v, events: [...v.events, ...later], roles: { 9: 'HUNTER' }, winner: 'GOOD',
    privateInfo: { ...v.privateInfo, checks: [{ seat: 9, wolf: true }], victim: 9, proposal: 1 } }), answer);
  const known = { ...v, events: [{ type: 'reveal', seat: 9, role: 'HUNTER', day: 3 }, ...v.events] };
  assert.equal(checked(known).action.actionType, hold);
});

test('只在能容纳完整技能理由及栏目时改选，极短限保留基线的拒绝或保留技能', () => {
  const v = windowOf();
  const required = [...checked(v).action.speech].length;
  for (const speech of [1, 2]) {
    const short = { ...v, limits: { speech } };
    for (const policy of [decide, play]) assert.throws(() => policy(short), /发言上限不足/);
  }
  for (const speech of [3, 4, 5, 6, 7, required - 1, required, required + 1]) {
    assert.equal(checked({ ...v, limits: { speech } }).action.actionType, speech < required ? hold : skill);
  }
});

// 公开前缀相同，只交换两名好人的底牌。剧本只为重现反枪风险，不用于估计真实发生率。
function counterexample(policy, fake) {
  const roles = { 1: 'WOLF', 4: 'WOLF', 7: 'WOLF', 12: 'WHITE_WOLF_KING', 3: 'WITCH', 6: 'GUARD',
    2: 'VILLAGER', 5: 'VILLAGER', 8: 'VILLAGER', 11: 'VILLAGER',
    9: fake ? 'HUNTER' : 'SEER', 10: fake ? 'SEER' : 'HUNTER' };
  const opponent = v => {
    const { selfSeat: seat, day, options: [first] } = v;
    const submit = (actionType, data = {}, text = '我先听完。') => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const action = { actionType, actionData, ...Object.fromEntries(Object.keys(v.limits).map(k => [k, text])) };
      validateAction(v, action);
      return { action };
    };
    const type = first.actionType;
    switch (type) {
      case 'WOLF_STRIKE': return submit(type, [0, 2, 3, 5, 8, 11][day]);
      case 'SHERIFF_JOIN': return submit(seat === 1 ? type : 'SHERIFF_DECLINE');
      case 'SHERIFF_ORDER': return submit(type, { direction: 'LEFT' });
      case 'SHERIFF_BADGE': return submit(type, { destroyBadge: true });
      case 'GUARD_ACT': return submit('GUARD_PASS');
      case 'WITCH_SAVE':
      case 'WITCH_SKIP_SAVE': return submit('WITCH_SKIP_SAVE');
      case 'WITCH_POISON': return submit('WITCH_SKIP_POISON');
      case 'SEER_CHECK': return day <= 4 ? submit(type, [0, seat === 9 ? 10 : 9, 7, 11, 1][day]) : submit('SEER_SKIP_CHECK');
      case 'HUNTER_SHOOT': return first.targets.includes(1) ? submit(type, 1) : submit('HUNTER_PASS');
      case 'LAST_WORD': return submit(type);
      case 'DAY_SPEAK': {
        const lines = { 1: '我投11号。', 9: report + vote, 10: vote, 11: vote };
        return submit(type, {}, day === 4 ? lines[seat] : undefined);
      }
      case 'DAY_VOTE': {
        const target = [0, 4, 6, 7, seat === 1 ? 11 : 1, 12][day];
        return target !== seat && first.targets.includes(target) ? submit(type, target) : submit('DAY_VOTE_ABSTAIN');
      }
      default: throw new Error('剧本外的菜单 ' + type);
    }
  };
  let prefix, answer;
  const game = runTwelveArena({ roles, selfSeat: 12, campaignExplosions: true, randomCampaignStart: true,
    opponentFactory: () => opponent, decider(v) {
      const result = policy(v);
      validateAction(v, result.action);
      if (v.day === 4 && v.windowKey === 'day-4' && v.round === 1) {
        prefix = v;
        answer = result.action;
      }
      return result;
    } });
  assert.equal(game.gap, null);
  return { prefix, answer, winner: game.winner, shot: game.events.find(e => e.type === 'hunterResult')?.target };
}

test('同样报验可能出自假跳猎人。带走预言家能翻盘的剧本，换成猎人会被反枪', () => {
  const base = counterexample(decide, false);
  const real = counterexample(play, false);
  const fake = counterexample(play, true);
  assert.deepEqual(real.prefix, base.prefix);
  assert.deepEqual(fake.prefix, real.prefix);
  assert.equal(base.answer.actionType, hold);
  assert.equal(real.answer.actionType, skill);
  assert.deepEqual(real.answer, fake.answer);
  assert.equal(fake.shot, 1);
  assert.deepEqual([base.winner, real.winner, fake.winner], ['GOOD', 'WOLF', 'GOOD']);
});

test('查杀可用于核对预言家，昨天的查杀不能替本轮缺席者增加压力', () => {
  const old = '我是预言家。第一夜我验1号是狼人。';
  const current = line => {
    const v = windowOf({ day: 2, alive: twelveSeats, spoken: [...twelveSeats.slice(1), 1],
      lines: { 9: line, 11: '我再想想。' } });
    v.events.splice(2, 0, { type: 'speech', seat: 9, day: 1, round: 1, sheriff: false, text: old });
    return checked(v);
  };
  for (const line of ['系统超时未发言。', '我再想想。']) assert.equal(current(line).action.actionType, hold);
  assert.equal(current(old).action.actionType, skill);
});

test('白天仅有一条查验时，否认发过查杀后不能凭它带走报验者', () => {
  const first = '我是预言家。第1夜我验了1号，是狼人。';
  const run = tail => checked(windowOf({ lines: { 9: first + tail + vote } }));
  assert.equal(run('').action.actionType, skill);
  assert.equal(run('我没给1号发过查杀。').action.actionType, hold);
  assert.equal(run('我第2夜没给1号发过查杀。').action.actionType, skill);
});

test('技能模型未确认本人报验时保留自爆目标，交付文本和批准计划都只说行动目的', () => {
  const v = windowOf({ lines: { 9: '我是预言家。第1夜我验了1号，是狼人。' + vote } });
  const run = (classify, input = v) => createDecider({ ...twelveVersions, semanticVersion: 'synthetic',
    semanticScope: 'skills-v1', classify })(input);
  const missed = run(() => []);
  const agreed = run(({ text, seat }) => {
    if (seat !== 9) return [];
    const start = text.indexOf('1号');
    return [{ kind: 'wolf', target: 1, score: 0.99, anchor: [start, start + 2] }];
  });
  for (const { action, audit } of [missed, agreed]) {
    validateAction(v, action);
    assert.equal(audit.semanticActive, true);
    assert.equal(action.actionType, skill);
    assert.deepEqual(action.actionData, { targetSeat: 9 });
    assert.equal(audit.option.reports.length, 1);
    assert.deepEqual(deliver(audit.plan, v.limits.speech), { text: action.speech, delivery: audit.delivery.speech });
  }
  assert.deepEqual(missed.audit.evidence.confirmed.signals.filter(s => s.kind === 'checkWolf'), []);
  assert.doesNotMatch(missed.action.speech, /自称|预言家|查验|报验|查杀/);
  assert.doesNotMatch(JSON.stringify(missed.audit.plan), /自称|预言家|查验|报验|查杀/);
  assert.match(missed.action.speech, /自爆带走9号.*中断本轮放逐/);
  assert.match(agreed.action.speech, /对方自称预言家并报过查验/);
  const short = { ...v, limits: { speech: [...agreed.action.speech].length - 1 } };
  assert.equal(run(() => [], short).action.actionType, hold);
});

test('运行默认在白天末段独立判断票压，复核技能窗口和上次自爆记录', () => {
  for (const args of [{}, { merged: true, sheriff: 12, spoken: [1, 9, 10, 11] }]) {
    const v = windowOf(args);
    const { action, audit } = runtime(v);
    validateAction(v, action);
    assert.equal(action.actionType, skill);
    assert.equal(audit.option.majority, true);
    assert.equal(audit.change, null);
    assert.deepEqual(action, play(v).action);
    const old = decide(v);
    assert.deepEqual(createDecider({ ...twelveVersions, research: false })(v).action, old.action);
    const prior = [{ day: 2, round: 1, action }];
    assert.deepEqual(runtime({ ...v, prior }).action, decide({ ...v, prior }).action);
    const later = [{ ...prior[0], day: v.day, round: v.round + 1 }];
    assert.deepEqual(runtime({ ...v, prior: later }).action, action);
    const mismatch = structuredClone(v);
    mismatch.options[1].actionDataSchema.properties.targetSeat.enum = [1];
    assert.deepEqual(runtime(mismatch).action, old.action);
  }
});
