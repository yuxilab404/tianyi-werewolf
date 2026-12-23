import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, versions } from '../core/engine.mjs';
import { createPairDecider } from '../core/pair-decision.mjs';
import { createPairWeight, pairFeatures } from '../core/pair-weight.mjs';
import { projectDay } from '../core/public-ballot.mjs';
import { eightSeats, standardEight } from '../core/board.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';

const speech = (day, seat, text = '再听一轮。') => ({ type: 'speech', day, seat, round: 1, text });
const vote = (day, seat, target) => ({ type: 'vote', day, seat, round: 1, target });
const death = (day, seat, cause) => ({ type: 'death', day, seat, cause, phase: cause === 'night' ? 'night' : 'day' });
const abstain = { actionType: 'DAY_VOTE_ABSTAIN', targets: [] };
const live = [1, 2, 3, 4, 5, 6];
function ballot(day, alive, events) {
  return { day, selfSeat: 1, role: 'VILLAGER', counts: standardEight, phase: 'day',
    round: 1, pk: false, pkSeats: [], alive, events, privateInfo: { checks: [], teammates: [] },
    options: [{ actionType: 'DAY_VOTE', targets: [...alive] }, abstain], limits: { voteReason: 100 } };
}
const first = ballot(1, eightSeats, [speech(1, 3), speech(1, 1)]);
const { brief } = parseTask(opening(first));
const parse = v => parseTask(turn(v), brief).view;
const history = [speech(1, 1), speech(1, 2), vote(1, 1, 4), vote(1, 2, null)];
const current = [speech(2, 1), speech(2, 3)];

test('按照实际首投契约取候选，角色、板型、轮次和存活状态必须匹配', () => {
  const input = parse(first);
  assert.deepEqual(projectDay(input).vote.speeches, first.events);
  const noAbstain = parse({ ...first, options: first.options.slice(0, 1) });
  assert.deepEqual(projectDay(noAbstain), projectDay(input));
  const reversed = { ...input, options: [abstain, { actionType: 'DAY_VOTE', targets: eightSeats.toReversed() }] };
  assert.deepEqual(projectDay(reversed), projectDay(input));
  const narrowed = parse({ ...first, options: [{ actionType: 'DAY_VOTE', targets: [2, 3] }] });
  assert.equal(projectDay(narrowed).reasons.vote, 'CONTRACT');
  for (const patch of [
    { counts: { ...standardEight, WOLF: 3, VILLAGER: 2 } }, { counts: undefined },
    { role: 'WITCH' }, { role: 'WOLF' }, { role: undefined }, { phase: 'night' }, { round: 2 },
    { pk: true }, { pkSeats: [2, 3] }, { day: 0 }, { selfSeat: 9 }, { alive: [1, 2, 2] },
    { options: [abstain] }, { options: [first.options[0], first.options[0]] },
    { options: [{ actionType: 'DAY_SPEAK', targets: [] }] },
  ]) {
    const result = projectDay({ ...input, ...patch });
    assert.equal(result.world, null);
    assert.equal(result.vote, null);
  }
});

test('公开发言只保留本轮原文、席号和日期，私有消息、同日票型和未来结果不可见', () => {
  const forbidden = () => { throw new Error('越界读取'); };
  const v = { ...first, get privateInfo() { return forbidden(); }, get prior() { return forbidden(); },
    get labels() { return forbidden(); }, get outcome() { return forbidden(); },
    events: [...first.events.map(s => ({ ...s, get role() { return forbidden(); } })),
      { ...vote(1, 2, 4), get target() { return forbidden(); } },
      { ...speech(1, 3), round: 2, get text() { return forbidden(); } },
      { ...speech(2, 4), get text() { return forbidden(); } },
      { ...speech(1, 5), visibility: 'private' }, { ...speech(1, 6), channel: 'pack' },
      { ...speech(1, 7), lastWord: true }, { ...speech(1, 8), afterVote: true },
      death(1, 2, 'exile'), { type: 'reveal', day: 1, seat: 2, role: 'HUNTER' },
      { type: 'hunterResult', outcome: 'shot', day: 1, seat: 2, target: 3 }, death(1, 3, 'shot'),
      { type: 'settlement', roles: {}, actual: { 2: 1 } }] };
  for (const excludeSelf of [true, false]) {
    assert.deepEqual(projectDay(v, { excludeSelf }), projectDay(first, { excludeSelf }));
  }
  assert.throws(() => parse({ ...first, events: [...first.events, vote(1, 2, 3)] }), /FUTURE_EVENT/);
});

test('世界估计默认移除本人历次发言和实投，保留当晚公布的出局和显式弃票', () => {
  const events = [death(1, 8, 'night'), ...history, death(1, 7, 'exile'), ...current];
  const v = parse(ballot(2, live, events));
  const { world, vote: table } = projectDay(v);
  assert.deepEqual(table, { day: 2, alive: live, speeches: current });
  assert.deepEqual(world.speeches, [speech(2, 3)]);
  assert.deepEqual(world.history, [{ day: 1, alive: [...live, 7], speeches: [speech(1, 2)], actual: { 2: null } }]);
  const all = projectDay(v, { excludeSelf: false });
  assert.deepEqual(all.world.history[0].actual, { 1: 4, 2: null });
  assert.deepEqual(all.world.speeches, current);
  const changed = events.map(e => e.seat !== 1 ? e : e.type === 'speech' ? { ...e, text: '重说' } : vote(1, 1, 5));
  assert.deepEqual(projectDay(ballot(2, live, changed)).world, world);
  assert.deepEqual(v.events.filter(e => e.type === 'vote').map(e => e.target), [4, null]);
});

test('通过适配器复现两种开枪窗口，按猎人死因恢复被枪杀者首投资格', () => {
  for (const [cause, expected] of [['night', live], ['exile', eightSeats]]) {
    const hunter = [death(1, 7, cause), { type: 'reveal', day: 1, seat: 7, role: 'HUNTER' }, death(1, 8, 'shot')];
    const events = [...(cause === 'night' ? [...hunter, ...history] : [...history, ...hunter]), ...current];
    const v = ballot(2, live, events);
    const parsed = parse(v);
    assert.equal(parsed.events.find(e => e.type === 'hunterResult').target, 8);
    assert.deepEqual(projectDay(parsed).world.history[0].alive, expected);
    assert.deepEqual(projectDay(v), projectDay(parsed));
  }
  const unknown = ballot(2, live, [death(1, 7, 'night'), death(1, 8, 'shot'), ...history, ...current]);
  assert.equal(projectDay(unknown).reasons.world, 'SHOT_TIMING');
});

test('历史缺漏、跨日冲突和不确定死亡只停用世界估计', () => {
  const cases = [
    [current, 'MISSING_DAY'],
    [[...history, ...current], 'UNKNOWN_HISTORICAL_ROSTER'],
    [[speech(1, 2), ...current], 'MISSING_HISTORY'],
    [[...history, vote(1, 2, 3), ...current], 'VOTE_CONFLICT'],
    [[...history, death(1, 2, 'night'), ...current], 'DEATH_CONFLICT'],
    [[...history, death(1, 7, 'night'), death(1, 7, 'exile'), ...current], 'DEATH_CONFLICT'],
  ];
  for (const [events, code] of cases) {
    const p = projectDay(ballot(2, live, events));
    assert.equal(p.world, null);
    assert.equal(p.reasons.world, code);
    assert.deepEqual(p.vote.speeches, current);
  }
});

test('重复相同发言去重，缺席不补造，普通发言冲突或轮次未知时停用', () => {
  const older = [...history, speech(1, 8), vote(1, 3, 7), speech(1, 8), vote(1, 3, 7),
    { ...speech(1, 7), round: 2 }, { ...vote(1, 3, 4), round: 2 }];
  const result = projectDay(ballot(2, live, [...older, ...current, ...current]));
  assert.deepEqual(result.vote.speeches, current);
  assert.deepEqual(result.world.history[0].alive, eightSeats);
  assert.deepEqual(result.world.history[0].actual, { 2: null, 3: 7 });
  assert.deepEqual(result.world.history[0].speeches.map(s => s.seat), [2, 8]);
  for (const events of [[], [speech(1, 1)], [speech(1, 2), speech(1, 2, '不同正文')],
    [{ ...speech(1, 2), round: undefined }], [speech(1, 8)]]) {
    assert.equal(projectDay(ballot(1, live, events)).vote, null);
  }
});

test('第三日按公告逐日回推，不借用后验名单、本席投票或缺席假设', () => {
  const lines = [...history, ...current, vote(2, 2, 3), speech(3, 3)];
  const v = ballot(3, [1, 2, 3, 4], [...lines, death(1, 8, 'exile'), death(2, 7, 'night'),
    death(2, 6, 'exile'), death(3, 5, 'night')]);
  assert.deepEqual(projectDay(parse(v)).world.history.map(h => h.alive), [eightSeats, live]);
  const stripped = { ...v, events: lines, history: [{ alive: eightSeats }, { alive: live }] };
  assert.equal(projectDay(stripped).reasons.world, 'UNKNOWN_HISTORICAL_ROSTER');
  const partial = ballot(2, live, [speech(1, 7), vote(1, 1, 8), vote(1, 2, 3), ...current]);
  assert.equal(projectDay(partial).world, null);
  assert.deepEqual(projectDay(partial, { excludeSelf: false }).world.history[0].alive, eightSeats);
});

test('追加的当日放逐后记录不能冲掉已经确认的历史开枪', () => {
  const old = [death(1, 7, 'night'), { type: 'hunterResult', day: 1, seat: 7, outcome: 'shot', target: 8 },
    death(1, 8, 'shot'), ...history, ...current];
  const future = [death(2, 3, 'exile'), { type: 'hunterResult', day: 2, seat: 3, outcome: 'shot', target: 5 },
    death(2, 5, 'shot')];
  const before = projectDay(ballot(2, live, old));
  assert.deepEqual(before.world.history[0].alive, live);
  assert.deepEqual(projectDay(ballot(2, live, [...old, ...future])), before);
});

test('投前整条决策不读取当前轮实投、放逐、日间枪杀和无日期的私信', () => {
  const classify = Object.assign(() => [], { boardSize: 8 });
  const weight = createPairWeight({ version: 'pair-logit-v2', board: { players: 8, wolves: 2, villagers: 3 },
    semantic: true, coefficients: Object.fromEntries(pairFeatures.map(k => [k, 0])) });
  const paired = createPairDecider({ ...versions, pairVersion: 'demo', semanticVersion: 'demo' }, classify, weight);
  const later = [vote(1, 1, 3), vote(1, 2, 3), death(1, 3, 'exile'),
    { type: 'reveal', day: 1, seat: 3, role: 'HUNTER' },
    { type: 'hunterResult', day: 1, seat: 3, outcome: 'shot', target: 7 }, death(1, 7, 'shot')];
  const hidden = { type: 'speech', seat: 4, private: true, text: '私密' };
  for (const extra of [[hidden], later, [later[3]], [later[1]]]) {
    const input = { ...first, events: [...first.events, ...extra] };
    assert.deepEqual(projectDay(input), projectDay(first));
    for (const choose of [decide, paired]) assert.deepEqual(choose(input), choose(first));
  }
  assert.throws(() => parse({ ...first, events: [...first.events, later[3]] }), /HUNTER_REVEAL/);
});

test('先验证本席历史选票与死亡时点一致，再移除本人意见', () => {
  for (const actor of [1, 2]) {
    const v = ballot(2, live, [death(1, 8, 'night'), speech(1, 2), vote(1, actor, 8),
      death(1, 7, 'exile'), ...current]);
    assert.equal(projectDay(v).reasons.world, 'DEATH_CONFLICT');
  }
});
