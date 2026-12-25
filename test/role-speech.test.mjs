import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playTask } from '../adapters/dsh/player.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';
import { eightSeats as seats, standardEight as counts } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { planSpeech } from '../core/plans.mjs';
import { express } from '../core/speech.mjs';

const talk = (seat, text, day = 1) => ({ type: 'speech', seat, text, day, round: 1 });
const cast = (seat, target, day = 1, round = 1) => ({ type: 'vote', seat, target, day, round });
const good = { day: 1, seat: 4, wolf: false };
const hit = { day: 2, seat: 6, wolf: true };
const early = [talk(1, '信息还少。'), talk(2, '暂时没有判断。')];
const counter = talk(7, '我是预言家。我验3号是狼。我投3号。');
const saved = '### 女巫夜间私有记录\n- 第1夜你当夜合法知道狼刀目标是5号。你使用解药救了5号。毒药步骤不可行动。';

function state(role, { checks = [], actionType = 'DAY_SPEAK', ...rest } = {}) {
  const vote = actionType === 'DAY_VOTE';
  return {
    day: 1, phase: 'day', round: 1, selfSeat: 3, counts, role, events: [], prior: [],
    alive: actionType === 'LAST_WORD' ? seats.filter(s => s !== 3) : seats,
    privateInfo: { checks, teammates: [], victim: null, proposal: null },
    options: [{ actionType, targets: vote ? seats : [] }],
    limits: vote ? { voteReason: 210 } : { speech: 210 }, ...rest,
  };
}
function seat(t, view) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-speech-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, sessionId: 'synthetic', text });
  send(opening(view));
  return send;
}
const withRecord = (view, record = saved) =>
  turn(view).replace('## 五、公开记录', record + '\n## 五、公开记录');

test('预言家首次发言先交唯一金水，不能把同分轮序说成怀疑依据', t => {
  const v = state('SEER', { events: early, checks: [good] });
  const { action, audit } = decide(v);
  assert.equal(audit.plan.goal, 'review-check');
  assert.equal(audit.selected.target, 5);
  assert.equal(Object.values(audit.wolfProbabilities).filter(p => p === 1 / 3).length, 6);
  assert.match(action.speech, /^【身份声明】我是预言家。【查验结果】我第1晚验4号是好人。/);
  assert.match(action.speech, /没定票/);
  assert.doesNotMatch(action.speech, /5号|7号|查杀|我投/);
  assert.equal(audit.plan.committed, false);
  assert.deepEqual(audit.plan.reports, [good]);
  const send = seat(t, v);
  assert.deepEqual(send(turn(v)), action);
  assert.equal(send(turn(v)), null);
  const later = { ...v, events: [...early, talk(7, counter.text, 2)],
    results: { roles: { 7: 'WOLF' } }, privateInfo: { ...v.privateInfo, checks: [good, hit] } };
  assert.deepEqual(decide(later), { action, audit });
  const vote = state('SEER', { actionType: 'DAY_VOTE', events: [...early, talk(3, action.speech), counter], checks: [good] });
  const ballot = send(turn(vote));
  assert.equal(ballot.actionData.targetSeat, 7);
  assert.match(ballot.voteReason, /7号.*对跳|对跳.*7号/);
  assert.match(ballot.voteReason, /报我查杀/);
  assert.doesNotMatch(ballot.voteReason, /7号是狼|我验7号/);
  const last = send(turn(state('SEER', { actionType: 'LAST_WORD', events: [...vote.events, cast(3, 7)], checks: [good] })));
  assert.match(last.speech, /预言家.*验4号是好人.*7号.*建议/);
  assert.doesNotMatch(last.speech, /我投|改票条件/);
});

test('新增查验、已出局金水和仍在场的查杀并列，查验只保留夜次、座位和阵营', () => {
  const latest = { day: 3, seat: 8, wolf: false };
  const v = state('SEER', { day: 3, alive: seats.filter(s => s !== 4),
    checks: [latest, { ...good, note: '隐藏短语' }, hit, good] });
  const { action, audit } = decide(v);
  assert.deepEqual(audit.plan.reports, [good, hit, latest]);
  assert.deepEqual(audit.plan.report, hit);
  assert.match(action.speech, /第1晚验4号是好人.*第2晚验6号是狼.*第3晚验8号是好人.*我投6号/);
  assert.doesNotMatch(JSON.stringify(audit.plan), /隐藏短语/);
  assert.equal(audit.plan.committed, true);
  assert.equal(action.speech, express(audit.plan, 210));
  const empty = decide(state('SEER')).action.speech;
  assert.match(empty, /我是预言家.*没有.*查验/);
  assert.doesNotMatch(empty, /金水|查杀|\d号/);
  assert.throws(() => planSpeech(v, audit.selected, readTable(v), [good, hit, { ...good, wolf: true }]), /冲突/);
});

test('真预回应前置对跳和矛盾查验，退水、转述和模型单方判断不触发冒认指控', () => {
  const run = (events, decideFn = decide) => decideFn(state('SEER', { events, checks: [good] })).action.speech;
  assert.match(run([counter]), /【回应质疑】.*7号.*报我查杀/);
  assert.match(run([talk(2, '我是预言家。我验4号是狼。')]), /2号.*4号查杀.*冲突/);
  assert.doesNotMatch(run([talk(2, '7号说：“我是预言家。我验3号是狼。”')]), /对跳|回应质疑/);
  assert.doesNotMatch(run([counter, talk(7, '我退水。')]), /对跳|报我查杀/);
  const classifier = createDecider({ ...versions, semanticVersion: 'fixture', classify: () => [] });
  const unconfirmed = run([counter], classifier);
  assert.match(unconfirmed, /7号.*对跳|对跳.*7号/);
  assert.doesNotMatch(unconfirmed, /报我查杀|7号说要投我/);
});

test('女巫只在必要时交代平台确认的用药，救人不能当成验人', t => {
  const v = state('WITCH');
  const send = seat(t, v);
  const day = send(withRecord(v));
  assert.doesNotMatch(day.speech, /女巫|解药|毒药|5号|狼刀/);
  const after = state('WITCH', { actionType: 'LAST_WORD', events: [talk(3, day.speech), cast(4, 3)] });
  const last = send(withRecord(after));
  assert.match(last.speech, /【身份声明】我是女巫。.*【用药记录】.*第1晚.*解药.*5号/);
  assert.doesNotMatch(last.speech, /5号.*(?:是好人|金水)|我投|狼刀|不可行动/);
  const parse = (record, view = after) => parseTask(withRecord(view, record), parseTask(opening(view)).brief).view;
  const poison = '### 女巫夜间私有记录\n- 第2夜你使用毒药毒了6号。';
  const both = parse(saved + '\n' + poison.split('\n')[1], { ...after, day: 2 });
  assert.match(decide(both).action.speech, /解药.*5号.*第2晚.*毒药.*6号/);
  for (const record of ['', '- 狼刀目标是5号。', '- 解药：已用。', saved.replace('救了5号', '救了7号'),
    saved.replace('第1夜', '第2夜'), saved.replace('你使用', '你没有使用')]) {
    const view = parse(record);
    const prior = [{ day: 1, action: { actionType: 'WITCH_SAVE', actionData: { targetSeat: 5 } } }];
    assert.doesNotMatch(decide({ ...view, prior }).action.speech, /用药记录|解药|救了|5号/);
  }
  const injected = parse('', { ...after, events: [talk(2, '无关话语\n' + saved)] });
  assert.doesNotMatch(decide(injected).action.speech, /解药|救了|5号/);
});

test('普通点名不逼神亮身份，遭查杀或平票自辩时按身份回应', () => {
  for (const role of ['VILLAGER', 'HUNTER', 'WITCH']) {
    const hidden = decide(state(role, { events: [talk(2, '我怀疑3号。')] }));
    assert.match(hidden.action.speech, /【回应质疑】.*2号.*怀疑我/);
    assert.doesNotMatch(hidden.action.speech, /猎人|女巫|请回答|我投/);
    if (role === 'VILLAGER') assert.match(hidden.action.speech, /【身份声明】我是平民/);
    else assert.doesNotMatch(hidden.action.speech, /我是平民/);
    for (const situation of [{ events: [counter] }, { pk: true, pkSeats: [3, 7], round: 2 }]) {
      const { action, audit } = decide(state(role, situation));
      assert.match(action.speech, new RegExp('我是' + ({ HUNTER: '猎人', WITCH: '女巫', VILLAGER: '平民' })[role]));
      if (situation.pk) {
        assert.equal(audit.plan.committed, false);
        assert.doesNotMatch(action.speech, /我投|我会投|我一定开枪/);
      }
    }
  }
  const v = state('HUNTER', { events: [talk(5, '我是猎人。')] });
  assert.match(decide(v).action.speech, /我是猎人.*5号.*猎人/);
});

test('改票原因在确认实投后随遗言说明，提交意图本身不能证明已投', () => {
  const pledge = decide(state('SEER', { checks: [{ ...good, wolf: true }] }));
  const options = [{ actionType: 'DAY_VOTE', targets: [6, 7] }];
  const events = [talk(3, pledge.action.speech), counter];
  const prior = [{ day: 1, ...pledge }];
  const vote = decide(state('SEER', { checks: [{ ...good, wolf: true }], events, prior, options, limits: { voteReason: 140 } }));
  assert.equal(vote.audit.change.reason, 'candidate-removed');
  const to = vote.action.actionData.targetSeat;
  const last = record => decide(state('SEER', { checks: [{ ...good, wolf: true }], actionType: 'LAST_WORD',
    events: [...events, ...record], prior: [...prior, { day: 1, round: 1, ...vote }] })).action.speech;
  assert.doesNotMatch(last([]), /改票说明|实投/);
  assert.match(last([cast(3, to)]), new RegExp('【改票说明】.*4号.*' + to + '号.*候选'));
  assert.doesNotMatch(last([cast(3, 4)]), /改票说明/);
});

test('结构化查验能由现有规则完整读回，回应中的转述不会变成本席查杀', () => {
  const { action } = decide(state('SEER', { day: 2, checks: [good, hit], events: [talk(7, counter.text, 2)] }));
  const table = readTable(state('VILLAGER', { day: 2, selfSeat: 1, events: [talk(3, action.speech, 2)] }));
  assert.deepEqual(table.claims, { 3: 'SEER' });
  assert.deepEqual(table.signals.filter(s => s.kind.startsWith('check')).map(s => [s.kind, s.target]),
    [['checkGood', 4], ['checkWolf', 6]]);
  assert.deepEqual(table.announced, { 3: 6 });
});

test('短上限保住最新查验，两个查杀同在时主查验与承诺一致', () => {
  const latest = { day: 3, seat: 7, wolf: false };
  const data = { day: 3, checks: [good, hit, latest], limits: { speech: 28 } };
  const { action } = decide(state('SEER', data));
  assert.match(action.speech, /预言家.*6号查杀.*7号金水.*投6/);
  assert.ok([...action.speech].length <= 28);
  const both = decide(state('SEER', { day: 2, checks: [{ ...good, wolf: true }, hit], limits: { speech: 11 } }));
  const selected = both.audit.selected.target;
  assert.equal(both.audit.plan.report.seat, selected);
  assert.match(both.action.speech, new RegExp(selected + '号查杀.*投' + selected));
});

test('无信息同分投票明确说明排序，被直接问票向时给出可核实的实投', () => {
  const { action } = decide(state('VILLAGER', { actionType: 'DAY_VOTE' }));
  assert.match(action.voteReason, /同分.*轮序/);
  const addressed = decide(state('VILLAGER', { day: 2, events: [cast(3, 5), talk(2, '3号，你上轮投了谁？', 2)] }));
  assert.match(addressed.action.speech, /【回应质疑】.*2号.*第1天.*5号/);
  assert.doesNotMatch(addressed.action.speech, /我投5号。/);
});

test('猎人遗言只报已公开结果，超时没有主动空枪的含义', () => {
  for (const outcome of ['pass', 'timeout', 'shot']) {
    const target = outcome === 'shot' ? 5 : null;
    const events = [{ type: 'hunterResult', seat: 3, day: 1, target, outcome }];
    const { action } = decide(state('HUNTER', { actionType: 'LAST_WORD',
      events, alive: seats.filter(s => s !== 3 && s !== target) }));
    assert.match(action.speech, /我是猎人/);
    if (target) assert.match(action.speech, /开枪结果.*带走5号/);
    else if (outcome === 'pass') assert.match(action.speech, /我选择不开枪/);
    else assert.doesNotMatch(action.speech, /选择不开枪|带走/);
  }
});

test('十二席守卫只在规划层按已知守护公开，不把守护说成挡刀或认好', () => {
  const guards = [{ day: 1, seat: 10, text: '未批准的旁注' }, { day: 2, seat: 12 }];
  const v = state('GUARD', { counts: { ...counts, GUARD: 1, WOLF: 4, VILLAGER: 4 },
    privateInfo: { guards }, alive: [...seats, 9, 10, 11, 12] });
  const speech = (actionType, view = v) => express(planSpeech(view, { actionType, target: 2 }, readTable(view)), 210);
  assert.doesNotMatch(speech('DAY_SPEAK'), /守卫|守护|10号/);
  assert.match(speech('LAST_WORD'), /我是守卫。.*守护记录.*第1晚.*守护.*10号/);
  assert.doesNotMatch(speech('LAST_WORD'), /12号|挡刀|好人|未批准/);
  assert.throws(() => decide(v), /八人局/);
});

test('无新物证时把依据和倾向一起交代，不把他人的查杀说成本席确认', () => {
  const v = state('VILLAGER', { events: [talk(7, '我是预言家。我验5号是狼。')] });
  const { action, audit } = decide(v);
  assert.match(action.speech, /倾向投5号.*7号报过5号查杀/);
  assert.doesNotMatch(action.speech, /我投5号|我验|确认.*是狼/);
  assert.equal(audit.plan.committed, false);
  const table = readTable({ ...v, events: [...v.events, talk(3, action.speech)] });
  assert.equal(table.announced[3], undefined);
  assert.equal(table.tentative[3], 5);
});

test('女巫自辩用药有据，其他身份和未获确认的事件不能披露', () => {
  const potions = [{ day: 1, seat: 5, kind: 'save', note: '旁注' }, { day: 2, seat: 6, kind: 'poison' }];
  const run = (role, events) => decide(state(role, { events, privateInfo: {
    potions, victim: 7, checks: [], teammates: role === 'WOLF' ? [2] : [],
  } })).action.speech;
  assert.match(run('WITCH', [counter]), /我是女巫.*解药.*5号.*报我查杀/);
  assert.doesNotMatch(run('WITCH', [counter]), /毒药|旁注|狼刀/);
  assert.doesNotMatch(run('WITCH', [talk(4, '7号说：“我验3号是狼。”')]), /女巫|解药|毒药|报我查杀/);
  for (const role of ['HUNTER', 'VILLAGER', 'SEER', 'WOLF']) {
    assert.doesNotMatch(run(role, [counter]), /女巫|解药|毒药|旁注|狼刀|队友/);
  }
});

test('同时有两名在场查杀时预告合票条件，换线后解释为什么换到另一张查杀', () => {
  const checks = [{ ...good, wolf: true }, hit];
  const first = decide(state('SEER', { day: 2, checks }));
  assert.match(first.action.speech, /我投6号.*【改票条件】.*另一.*查杀/);
  const events = [talk(3, first.action.speech, 2), ...[1, 2, 5, 7, 8].map(s => talk(s, '我投4号。', 2))];
  const before = [{ day: 2, ...first }];
  const vote = decide(state('SEER', { actionType: 'DAY_VOTE', day: 2, events, prior: before, checks }));
  assert.equal(vote.action.actionData.targetSeat, 4);
  assert.match(vote.action.voteReason, /两.*查杀.*改投另一席.*我投4号/);
  const changed = { day: 2, round: 1, ...vote };
  const next = decide(state('SEER', { day: 3, events: [...events, cast(3, 4, 2)], prior: [...before, changed], checks }));
  assert.match(next.action.speech, /【改票说明】.*6号.*4号.*两.*查杀.*票型/);
  assert.doesNotMatch(next.action.speech, /已不在候选/);
});

test('改到另一张查杀不等于合票，自定义排序时不能据此归因', () => {
  const checks = [{ ...good, wolf: true }, hit];
  const first = decide(state('SEER', { day: 2, checks }));
  const prior = [{ day: 2, round: 1, ...first }];
  const events = [talk(3, first.action.speech, 2)];
  const custom = createDecider({ ...versions, rank: rows => rows.sort((a, b) => a.target - b.target) });
  const vote = custom(state('SEER', { actionType: 'DAY_VOTE', day: 2, events, prior, checks,
    options: [{ actionType: 'DAY_VOTE', targets: [4, 5, 6] }] }));
  assert.equal(vote.action.actionData.targetSeat, 4);
  assert.deepEqual(vote.audit.votePredictions, {});
  assert.doesNotMatch(vote.action.voteReason, /合票/);
  const result = decide(state('SEER', { day: 3, checks, prior: [...prior, { day: 2, round: 1, ...vote }],
    events: [...events, cast(3, 4, 2), talk(1, '3号，昨天为什么改投4号？', 3)] }));
  assert.doesNotMatch(result.action.speech, /更新后的票型|按票型选择合票/);
  assert.match(result.action.speech, /先前说投6号.*说不准/);
  assert.equal(result.audit.delivery.speech.answers.find(a => a.topic === 'basis').delivered, false);
});

test('承诺改票和历史答问共用实际交付的理由，短稿只留事实时不核销原因', () => {
  const checks = [{ ...good, wolf: true }];
  const first = decide(state('SEER', { checks }));
  assert.equal(first.audit.plan.target, 4);
  const prior = [{ day: 1, round: 1, ...first }];
  const events = [talk(3, first.action.speech)];
  const vote = decide(state('SEER', { actionType: 'DAY_VOTE', events, prior, checks,
    options: [{ actionType: 'DAY_VOTE', targets: [6] }] }));
  prior.push({ day: 1, round: 1, ...vote });
  events.push(cast(3, 6), talk(2, '3号，昨天为什么改投6号？', 2));
  const answered = new Set();
  for (const speech of [35, 57, 85, 210]) {
    const reply = decide(state('SEER', { checks, prior, events, day: 2, limits: { speech } }));
    const text = reply.action.speech;
    assert.ok((text.match(/不在候选/g) ?? []).length <= 1);
    const explained = text.includes('不在候选');
    answered.add(explained);
    assert.equal(reply.audit.delivery.speech.answers.find(a => a.topic === 'basis').delivered, explained);
    const later = decide(state('SEER', { day: 3, checks, prior: [...prior, { day: 2, round: 1, ...reply }],
      events: [...events, talk(3, text, 2)] }));
    assert.equal(later.audit.plan.continuity.commitments[0].status, explained ? 'explained' : 'changed');
  }
  assert.equal(answered.size, 2);
});

test('压缩查验按完整短句读回，带标签和去标签都不丢失席位及阵营', () => {
  const checks = [good, hit, { day: 3, seat: 7, wolf: false }];
  for (const speech of [28, 43, 55, 210]) {
    const { action } = decide(state('SEER', { day: 3, checks, limits: { speech } }));
    const table = readTable(state('VILLAGER', { day: 3, selfSeat: 1, events: [talk(3, action.speech, 3)] }));
    assert.ok([...action.speech].length <= speech);
    assert.deepEqual(table.signals.filter(s => s.kind.startsWith('check')).map(s => [s.kind, s.target]),
      [['checkGood', 4], ['checkWolf', 6], ['checkGood', 7]], action.speech);
  }
});

test('平票自辩的短查验给建议预留空间，不把建议当成承诺', () => {
  const checks = [good, hit, { day: 3, seat: 7, wolf: false }];
  const { action } = decide(state('SEER', { day: 3, round: 2, pk: true, pkSeats: [3, 6],
    checks, limits: { speech: 22 } }));
  assert.match(action.speech, /预言家.*6号查杀.*7号金水.*建议出6/);
  assert.doesNotMatch(action.speech, /我投/);
});

test('点名问查验只回答本席已知结果，问身份不会把藏神逼成明牌', t => {
  const v = state('SEER', { checks: [good], events: [talk(2, '3号，你昨晚验了谁？')] });
  const action = seat(t, v)(turn(v));
  assert.match(action.speech, /【查验结果】回应2号。我第1晚验4号是好人/);
  assert.doesNotMatch(action.speech, /投票记录|首投|复投/);
  const table = readTable(state('VILLAGER', { selfSeat: 1, events: [talk(3, action.speech)] }));
  assert.equal(table.claims[3], 'SEER');
  assert.deepEqual(table.signals.map(s => [s.kind, s.target]), [['checkGood', 4]]);

  const events = [talk(2, '３号，你是什么身份？')];
  for (const role of ['WITCH', 'HUNTER']) {
    const { action, audit } = decide(state(role, { events, privateInfo: {
      checks: [], teammates: [], potions: [{ day: 1, seat: 5, kind: 'save' }],
    } }));
    assert.equal(audit.plan.identity, undefined);
    assert.match(action.speech, /回应2号.*暂不公开具体身份/);
    assert.doesNotMatch(action.speech, /投票记录|女巫|猎人|狼人|救|6号/);
  }
  const villager = decide(state('VILLAGER', { events })).action.speech;
  assert.match(villager, /【身份声明】回应2号。我是平民/);
  assert.equal(readTable(state('SEER', { selfSeat: 1, events: [talk(3, villager)] })).claims[3], 'VILLAGER');
});

test('点名问本轮票向不翻上轮实投，询问历史票时不借更早记录代答昨天', () => {
  const ask = (text, checks = [], day = 2) => decide(state('SEER', { day, checks,
    events: [cast(3, 5), talk(2, text, day)] })).action.speech;
  const current = ask('3号，你这轮打算投谁？', [good, hit]);
  assert.match(current, /【行动计划】回应2号。我投6号/);
  assert.doesNotMatch(current, /我投了5号|投票记录/);
  assert.equal(readTable(state('VILLAGER', { day: 2, selfSeat: 1,
    events: [talk(3, current, 2)] })).announced[3], 6);
  assert.match(ask('3号你准备投谁？'), /回应2号。我还没定票/);
  assert.match(ask('3号，你打算改票吗？'), /回应2号。我还没定票/);
  assert.match(ask('3号，你投给了谁？'), /第1天首投我投了5号/);
  assert.match(ask('3号，你昨天投了谁？'), /第1天首投我投了5号/);
  const missing = ask('3号，你昨天投了谁？', [], 3);
  assert.match(missing, /没有可核对.*投票记录/);
  assert.doesNotMatch(missing, /我投了5号/);
  assert.match(ask('3号，你今天首投投了谁？'), /没有可核对.*投票记录/);
  for (const text of ['3号，你怎么看7号？', '3号，我听过了。4号，你上轮投给谁？',
    '3号，4号昨天投了谁？', '3号，你觉得7号是什么身份？', '3号，你知道他验了谁？',
    '3号，你听到“5号，你上轮投给谁？”了吗？']) {
    assert.doesNotMatch(ask(text), /回应2号|投票记录|我投了5号/);
  }
});

test('已投给谁和打算投谁指向不同窗口，不确定时不替问题补时态', () => {
  const ask = question => decide(state('SEER', { day: 2, checks: [good, hit],
    events: [cast(3, 5), talk(2, '3号，' + question + '？', 2)] })).action.speech;
  for (const q of ['你已经投给谁了', '你把票投给谁了', '你投谁了', '你上轮弃票了吗']) {
    const text = ask(q);
    assert.match(text, /回应2号，第1天首投我投了5号/);
    assert.match(text, /【行动计划】我投6号/);
  }
  for (const q of ['你准备投谁', '你这轮投给谁', '你已经决定投谁了吗']) {
    const text = ask(q);
    assert.match(text, /【行动计划】回应2号。我投6号/);
    assert.doesNotMatch(text, /投了5号/);
  }
  assert.doesNotMatch(ask('你的投票依据是什么'), /回应2号|投了5号/);
});
