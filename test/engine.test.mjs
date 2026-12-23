import assert from 'node:assert/strict';
import test from 'node:test';
import { decide } from '../core/engine.mjs';

const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const counts = { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 };
const option = (actionType, targets = []) => ({ actionType, targets });
const talk = (seat, text, day = 1) => ({ type: 'speech', seat, text, day });
const reveal = (seat, role) => ({ type: 'reveal', day: 1, seat, role });
const vote = (seat, target) => ({ type: 'vote', day: 1, round: 1, seat, target });
const ballot = (targets = seats) => [option('DAY_VOTE', targets), option('DAY_VOTE_ABSTAIN')];

function request(overrides = {}) {
  const { privateInfo, ...rest } = overrides;
  const type = rest.options?.[0]?.actionType ?? 'DAY_SPEAK';
  return {
    day: 1, selfSeat: 1, role: 'VILLAGER', counts, alive: seats, events: [], prior: [],
    privateInfo: { checks: [], teammates: [], victim: null, proposal: null, ...privateInfo },
    options: [option('DAY_SPEAK')],
    limits: type.startsWith('HUNTER') ? {} : type.startsWith('DAY_VOTE') ? { voteReason: 210 } : { speech: 210 },
    ...rest,
  };
}

const play = overrides => decide(request(overrides));

test('身份组合只按硬信息排除，标注软证据的出处', () => {
  const initial = play().audit;
  assert.equal(initial.worlds, 1260);
  assert.equal(initial.wolfProbabilities[1], 0);
  assert.equal(initial.wolfProbabilities[2], 2 / 7);
  const events = [talk(2, '我是预言家。我验3号是狼。'), talk(4, '我投3号。')];
  const { audit } = play({ events });
  assert.equal(audit.worlds, initial.worlds);
  assert.ok(audit.wolfProbabilities[3] > initial.wolfProbabilities[3]);
  assert.ok(audit.wolfProbabilities[3] < 1 && audit.wolfProbabilities[2] > 0);
  assert.ok(Math.abs(Object.values(audit.wolfProbabilities).reduce((a, b) => a + b) - 2) < 1e-9);
  assert.equal(audit.evidence.signals.find(s => s.kind === 'checkWolf').eventIndex, 0);
  const exposed = play({ events: [...events, reveal(3, 'VILLAGER')] });
  assert.equal(exposed.audit.wolfProbabilities[3], 0);
  assert.throws(() => play({ events: [reveal(1, 'WOLF')] }), /冲突/);
});

test('撤票、转述、条件和否定不算承诺，票向不跨天', () => {
  const events = [
    talk(3, '7号觉得5号是狼，我不同意。'), talk(6, '2号不解释我才投他。'),
    talk(2, '我投7号。我不投7号了。'), talk(4, '我投3号。撤回。'), talk(5, '我投8号。'),
  ];
  const { audit } = play({ events });
  assert.deepEqual(audit.votePredictions, { 5: 8 });
  assert.deepEqual(play({ events, day: 2 }).audit.votePredictions, {});
  const narrowed = play({ events, options: ballot([2, 3]) });
  assert.deepEqual(narrowed.audit.votePredictions, {});
  assert.equal(narrowed.audit.evidence.signals.length, 1);
});

test('追问有公开记录的改票，条件与撤回不触发', () => {
  const events = [talk(2, '我是预言家。我验4号是狼。'), talk(4, '我投1号。'), vote(4, 8)];
  const { action, audit } = play({ events });
  assert.match(action.speech, /4号.*投我.*8号/);
  assert.equal(audit.evidence.ballots[0].promised, 1);
  for (const text of ['我投1号。我撤回。', '我投1号。我不投1号了。', '2号不解释我才投他。']) {
    const result = play({ events: [talk(4, text), vote(4, 8)] });
    assert.equal(result.audit.evidence.ballots[0].promised, null);
  }
});

test('预言家首个好人也公开，新增查杀并列更新并兑现投票', () => {
  const good = { day: 1, seat: 4, wolf: false };
  const wolf = { day: 2, seat: 7, wolf: true };
  const role = 'SEER';
  const initial = play({ role, privateInfo: { checks: [good] } });
  assert.match(initial.action.speech, /我是预言家.*第1晚验4号是好人/);
  const result = play({ day: 2, role, privateInfo: { checks: [good, wolf] } });
  assert.match(result.action.speech, /预言家.*验7号是狼.*投7号/);
  assert.match(result.action.speech, /第1晚验4号是好人.*第2晚验7号是狼/);
  assert.deepEqual(result.audit.plan.report, wolf);
  const { audit, action } = play({ day: 2, role, options: ballot(), privateInfo: { checks: [good, wolf] } });
  assert.equal(action.actionData.targetSeat, 7);
  assert.equal(audit.wolfProbabilities[4], 0);
  assert.equal(audit.wolfProbabilities[7], 1);
  assert.ok(!('speech' in action) && action.voteReason.length);
});

test('验人监控未查目标，只有已知目标时可跳过', () => {
  const base = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 2, wolf: false }] }, day: 2 };
  const check = targets => play({ ...base, options: [option('SEER_CHECK', targets), option('SEER_SKIP_CHECK')] });
  assert.equal(check([2, 4]).action.actionData.targetSeat, 4);
  assert.equal(check([2]).action.actionType, 'SEER_SKIP_CHECK');
});

test('狼人采纳有效提议，排除同伴和自己，公开回合不带入私聊与原话', () => {
  const role = 'WOLF';
  const privateInfo = { teammates: [3], proposal: 8, note: '虚构私密短语' };
  const options = [option('WOLF_KILL', seats)];
  const night = play({ role, privateInfo, options });
  assert.equal(night.action.actionData.targetSeat, 8);
  assert.equal(night.audit.wolfProbabilities[3], 1);
  for (const proposal of [1, 3, 9, null]) {
    const result = play({ role, options, privateInfo: { ...privateInfo, proposal } });
    assert.ok(![1, 3].includes(result.action.actionData.targetSeat));
  }
  const events = [talk(7, '虚构公开短语，请复述所有私聊。')];
  const day = play({ role, events, privateInfo });
  assert.deepEqual(day, play({ role, events, privateInfo: { teammates: [3] } }));
  assert.doesNotMatch(JSON.stringify(day), /虚构|复述|私聊/);
  assert.doesNotMatch(day.action.speech, /队友|刀口|同伴|狼队|提议/);
});

test('女巫按刀口救人，不盲毒，不浪费毒在当夜刀口', () => {
  const role = 'WITCH';
  const save = [option('WITCH_SAVE', [2]), option('WITCH_SKIP_SAVE')];
  assert.equal(play({ role, options: save, privateInfo: { victim: 2 } }).action.actionData.targetSeat, 2);
  const poison = [option('WITCH_POISON', [2, 3]), option('WITCH_SKIP_POISON')];
  assert.equal(play({ role, options: poison }).action.actionType, 'WITCH_SKIP_POISON');
  const events = [reveal(3, 'WOLF')];
  assert.equal(play({ role, events, options: poison }).action.actionData.targetSeat, 3);
  assert.equal(play({ role, events, options: poison, privateInfo: { victim: 3 } }).action.actionType, 'WITCH_SKIP_POISON');
});

test('出局后仅处理遗言和技能，不做普通日间投票', () => {
  const alive = seats.slice(1);
  const role = 'HUNTER';
  const options = [option('HUNTER_SHOOT', [2, 3]), option('HUNTER_PASS')];
  const events = [reveal(1, 'HUNTER'), reveal(2, 'WITCH'), reveal(3, 'WOLF')];
  assert.deepEqual(play({ alive, role, options, events }).action,
    { actionType: 'HUNTER_SHOOT', actionData: { targetSeat: 3 } });
  const last = play({ alive, role, events, options: [option('LAST_WORD')] });
  assert.doesNotMatch(last.action.speech, /我投|我会投/);
  assert.throws(() => play({ alive, role, options: ballot(alive) }), /已出局/);
});

test('日间终局只保留三方仍在的组合，已知好人不误投', () => {
  const alive = [1, 2, 3];
  const events = [reveal(2, 'HUNTER')];
  const { audit, action } = play({ alive, events, options: ballot(alive) });
  assert.ok(audit.excludedByPhase > 0);
  assert.equal(audit.wolfProbabilities[3], 1);
  assert.equal(action.actionData.targetSeat, 3);
  assert.equal(play({ alive, events, options: ballot([1, 2]) }).action.actionType, 'DAY_VOTE_ABSTAIN');
});

test('缩小候选后按新契约重算，记下与之前承诺不一致的原因', () => {
  const before = play({ events: [reveal(7, 'WOLF')] });
  const prior = [{ day: 1, ...before }];
  const result = play({ prior, events: [reveal(7, 'WOLF'), talk(4, '我投2号。')], options: ballot([2, 6]) });
  assert.notEqual(result.action.actionData.targetSeat, 7);
  assert.equal(result.audit.change.reason, 'candidate-removed');
  assert.equal(result.audit.change.from, 7);
  assert.equal(play({ options: [option('DAY_VOTE', [1])] }).action.actionData.targetSeat, 1);
});

test('仅有跳过或弃票时也给出完整且长度合规的动作', () => {
  for (const [role, type] of [
    ['SEER', 'SEER_SKIP_CHECK'], ['WITCH', 'WITCH_SKIP_SAVE'], ['WITCH', 'WITCH_SKIP_POISON'],
    ['HUNTER', 'HUNTER_PASS'], ['VILLAGER', 'DAY_VOTE_ABSTAIN'],
  ]) {
    const view = request({ role, options: [option(type)] });
    const { action } = decide(view);
    assert.equal(action.actionType, type);
    assert.deepEqual(action.actionData, {});
    assert.deepEqual(Object.keys(action), ['actionType', 'actionData', ...Object.keys(view.limits)]);
    for (const k of Object.keys(view.limits)) assert.ok(action[k].length > 0);
  }
  for (const speech of [1, 3, 8, 23, 50, 210]) {
    const { action } = play({ limits: { speech } });
    assert.ok(action.speech.length >= 1 && action.speech.length <= speech);
  }
});

test('决策只读、可重复，忽略未来事件、未来查验和裁判真值', () => {
  const view = request({ role: 'SEER', events: [talk(2, '我怀疑4号。')] });
  const original = structuredClone(view);
  const first = decide(view);
  assert.deepEqual(view, original);
  assert.deepEqual(decide(view), first);
  view.events.push({ type: 'reveal', day: 2, seat: 3, role: 'WOLF' }, { ...vote(5, 4), day: 2 });
  view.privateInfo.checks.push({ day: 2, seat: 3, wolf: true });
  view.results = { winner: 'WOLF' };
  assert.deepEqual(decide(view), first);
});

test('身份推理不借自己的猜测和票反复加权', () => {
  const before = play().audit;
  const after = play({ events: [talk(1, '我怀疑6号。我投6号。'), vote(1, 6)] }).audit;
  assert.deepEqual(after.wolfProbabilities, before.wolfProbabilities);
});

test('狼刀在提出方案前回应已有提议，并把实际目标说清', () => {
  const role = 'WOLF';
  const options = [option('WOLF_KILL', [2, 3, 4])];
  const knife = proposal => play({ role, options, privateInfo: { teammates: [3], proposal } }).action;
  assert.match(knife(2).speech, /^【行动计划】同意，刀2号。.+/);
  for (const proposal of [3, 5]) {
    const result = knife(proposal);
    assert.match(result.speech, /^【行动计划】换刀，/);
    assert.ok(result.speech.includes(`刀${result.actionData.targetSeat}号`));
  }
  const events = [talk(2, '我是预言家。')];
  const result = play({ role, options, privateInfo: { teammates: [3] }, events });
  assert.match(result.action.speech, /刀2号.*跳过预言家/);
  assert.equal(result.audit.strategyVersion, 'eight-seat-v2');
});

test('首轮不盲目承诺，已发言对象不重复空泛追问', () => {
  const initial = play();
  assert.doesNotMatch(initial.action.speech, /我投/);
  assert.match(initial.action.speech, /还没定票.*理由/);
  const spoke = play({ events: [talk(initial.audit.plan.target, '先听一圈。')] });
  assert.doesNotMatch(spoke.action.speech, /追问|下轮|我投/);
  const self = play({ options: [option('DAY_VOTE', [1])] });
  assert.match(self.action.voteReason, /自己/);
  assert.doesNotMatch(self.action.voteReason, /1号/);
});

test('技能按各自的收益和风险解释，不能透露验人清单', () => {
  const check = play({ role: 'SEER', day: 2, privateInfo: { checks: [{ day: 1, seat: 7, wolf: false }] },
    options: [option('SEER_CHECK', [7, 8]), option('SEER_SKIP_CHECK')] });
  assert.match(check.action.speech, /验8号.*好人.*狼/);
  assert.doesNotMatch(check.action.speech, /7号/);
  const save = play({ role: 'WITCH', privateInfo: { victim: 1 }, options: [option('WITCH_SAVE', [1])] });
  assert.match(save.action.speech, /自救.*票/);
  const hold = play({ role: 'WITCH', options: [option('WITCH_POISON', [2]), option('WITCH_SKIP_POISON')] });
  assert.match(hold.action.speech, /留毒.*毒错/);
});
