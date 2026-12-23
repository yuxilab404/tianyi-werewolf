import assert from 'node:assert/strict';
import test from 'node:test';
import { readTable } from '../core/evidence.mjs';
import { planSpeech, reviewPlan } from '../core/plans.mjs';
import { express, renderFields } from '../core/speech.mjs';
import { decide } from '../core/engine.mjs';

const alive = [1, 2, 3, 4, 5, 6, 7, 8];
const view = {
  day: 1, selfSeat: 1, role: 'VILLAGER', alive, events: [], prior: [],
  counts: { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 },
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 },
  privateInfo: { teammates: [], checks: [], victim: null, proposal: null },
};
const day = { actionType: 'DAY_SPEAK', target: 4 };
const vote = { actionType: 'DAY_VOTE', target: 4 };
const talk = (seat, text) => ({ type: 'speech', seat, day: 1, text });
const unused = new Proxy({}, { get(_, name) { assert.fail('不应读取 ' + String(name)); } });
const speak = ({ fields, required }, limit = 210) => express({ fields, required }, limit);

test('首位只有天亮记录时不点人、不定票，不读取额外估计和私聊', () => {
  const events = [{ type: 'death', day: 1, seat: 5 }];
  const state = { ...view, role: 'WOLF', events, alive: alive.filter(s => s !== 5), privateInfo: unused };
  for (const target of [4, null]) {
    const plan = planSpeech(state, { ...day, target }, { events }, unused, null, unused);
    assert.equal(plan.audience, 'table');
    assert.equal(plan.goal, 'assess');
    assert.equal(plan.probe, true);
    assert.equal(plan.committed, false);
    assert.match(speak(plan), /^【当前判断】我还没定票。.*【追问】/);
    assert.doesNotMatch(speak(plan), /号|弃票|平安夜|刀|狼人|队友/);
    assert.equal(speak(plan, 1), '过');
  }
});

test('追问和自辩不算投票承诺，已有承诺的目标被移除才解释改票', () => {
  const events = [talk(4, '我投2号。'), { type: 'vote', seat: 4, target: 7, day: 1, round: 1 }];
  const table = readTable({ ...view, events });
  const prior = plan => [{ day: 1, action: { actionType: 'DAY_SPEAK' }, audit: { plan } }];
  const change = plan => reviewPlan({ ...view, prior: prior(plan) }, 3, [2, 3], {});
  const follow = plan => planSpeech(view, { ...vote, target: 3 }, table, [], change(plan));
  const plan = planSpeech(view, day, table, [], null, {
    estimate(seat) { assert.equal(seat, 4); return { certain: { wolf: null } }; },
  });
  assert.match(speak(plan), /倾向投4号.*4号.*投2号.*投了7号.*【改票条件】/);
  assert.equal(plan.committed, false);
  const pledged = planSpeech({ ...view, role: 'SEER' }, day, table, [{ day: 1, seat: 4, wolf: true }]);
  assert.equal(pledged.committed, true);
  assert.match(speak(follow(pledged)), /4号已不在候选里.*我投3号/);
  const defense = planSpeech({ ...view, pk: true }, day, table, [], null, unused);
  assert.equal(defense.audience, 'voters');
  assert.doesNotMatch(speak(defense), /我投4号/);
  const probe = planSpeech(view, day, table, [], null, {
    estimate: () => ({ certain: { wolf: false }, wolf: 1 }),
  });
  assert.match(speak(probe), /还没定票/);
  for (const pending of [plan, probe, defense]) {
    assert.equal(change(pending).wasProbe, true);
    assert.doesNotMatch(speak(follow(pending)), /重新评估|候选/);
  }
});

test('查杀与金水冲突时保留两种说法，不把发言当翻牌', () => {
  const events = [talk(2, '我验4号是狼。'), talk(3, '我验4号是好人。')];
  const plan = planSpeech(view, day, readTable({ ...view, events }), [], null, unused);
  assert.match(speak(plan), /2号报4号查杀.*3号.*金水.*冲突/);
  assert.doesNotMatch(speak(plan), /我投4号|平台已公布/);
  assert.equal(plan.committed, false);
});

test('只查询与本票相关的发言者，预测与后果保持条件语气', () => {
  const calls = [];
  const sources = {
    prediction(s) { calls.push(s); return 4; },
    consequences() { calls.push('tally'); return { leaders: [4, 7], support: 1, score: 91 }; },
  };
  const table = readTable({ ...view, events: [talk(2, '我投6号'), talk(3, '我倾向投4号')] });
  const plan = planSpeech(view, vote, table, [], null, sources);
  assert.deepEqual(calls, [3, 'tally']);
  assert.match(speak(plan), /若3号按表态投4号.*可能并列领先.*我投4号/);
  assert.doesNotMatch(speak(plan), /91|3号已投|确定/);
  const unknown = planSpeech(view, vote, table, [], null, { prediction: () => null, consequences: unused });
  assert.doesNotMatch(speak(unknown), /领先|3号/);
  const without = planSpeech(view, vote, readTable(view), [], null, unused);
  assert.doesNotMatch(speak(without), /领先/);
});

test('预言家按夜披露确认的结果，重复、未来和其他身份的查验不作新增', () => {
  const state = { ...view, day: 2, role: 'SEER', privateInfo: unused };
  const good = { day: 1, seat: 6, wolf: false };
  const hit = { day: 2, seat: 4, wolf: true };
  const checks = [good, { ...hit, note: '私密信息' }, { day: 3, seat: 7, wolf: true }];
  const table = readTable(state);
  const report = planSpeech(state, day, table, checks, null, unused);
  assert.deepEqual(report.report, hit);
  assert.doesNotMatch(JSON.stringify(report), /私密信息/);
  assert.match(speak(report), /^【身份声明】我是预言家。【查验结果】我第1晚验6号是好人。我第2晚验4号是狼。.*我投4号/);
  assert.doesNotMatch(speak(report), /7号/);
  assert.deepEqual(planSpeech(state, day, table, [good, good]).reports, [good]);
  for (const plan of [
    planSpeech(state, vote, table, unused),
    planSpeech(view, day, table, unused),
  ]) assert.doesNotMatch(speak(plan), /预言家|查杀|金水|验/);
  assert.throws(() => planSpeech(state, day, table, [hit, { ...hit, wolf: false }]), /冲突/);
  const last = planSpeech({ ...state, alive: alive.slice(1) }, { actionType: 'LAST_WORD', target: 4 }, table, [good]);
  assert.equal(last.audience, 'survivors');
  assert.match(speak(last), /验6号是好人。.*建议/);
  assert.doesNotMatch(speak(last), /4号/);
  assert.doesNotMatch(speak(last), /我投|我会投|改票条件/);
});

test('夜间技能只选取本轮动作与目标，不复述其他私有记录', () => {
  const state = { ...view, role: 'WOLF', privateInfo: { proposal: 4, teammates: [8], note: '私聊密语' } };
  const night = planSpeech(state, { actionType: 'WOLF_KILL', target: 4, proposed: true },
    { claims: {} }, unused, null, unused);
  assert.equal(night.audience, 'pack');
  assert.match(speak(night), /^【行动计划】同意，刀4号。/);
  assert.equal(speak(night, 2), '刀4');
  const morning = planSpeech(state, day, readTable(state), unused, null, unused);
  assert.doesNotMatch(speak(morning), /刀|同意|提议|4号/);
  for (const plan of [night, morning]) assert.doesNotMatch(JSON.stringify(plan), /私聊密语|8号/);
  const skip = planSpeech({ ...view, role: 'WITCH' }, { actionType: 'WITCH_SKIP_SAVE', target: null },
    unused, unused, null, unused);
  assert.equal(speak(skip, 2), '不救');
  assert.throws(() => speak(skip, 1), /上限不足/);
});

test('按栏目顺序输出，只保留完整批准句，必选内容不足时拒绝截断', () => {
  const fields = { 追问: '谁先说？', 行动计划: ['我投4号。', '投4'], 当前判断: ['我不认同。', '不同意'] };
  const required = ['行动计划', '当前判断'];
  assert.equal(renderFields(fields, 210, required), '【当前判断】我不认同。【行动计划】我投4号。【追问】谁先说？');
  assert.equal(renderFields(fields, 6, required), '不同意。投4');
  assert.throws(() => renderFields(fields, 5, required), /上限不足/);
  assert.equal(express({ fields, required, get privateInfo() { assert.fail(); } }, 17), '【当前判断】不同意【行动计划】投4');
  for (const text of ['', '【身份声明】', '分\n行', '分\u2028行']) {
    assert.throws(() => renderFields({ 行动计划: text }, 50, ['行动计划']), /无效发言栏目/);
  }
  assert.throws(() => renderFields({ ...fields, 私聊: '测试' }, 50, required), /无效发言栏目/);
  assert.throws(() => renderFields(fields, 50, ['身份声明']), /必选/);
});

test('实际动作和审计计划在不同字数上限下一致，短句不丢掉查杀及投票对象', () => {
  const privateInfo = { ...view.privateInfo, checks: [{ day: 1, seat: 4, wolf: true }] };
  for (const speech of [11, 18, 23, 35, 210]) {
    const { action, audit } = decide({ ...view, role: 'SEER', privateInfo, limits: { speech } });
    assert.equal(action.speech, speak(audit.plan, speech));
    assert.ok([...action.speech].length <= speech);
    assert.match(action.speech, /预言家.*4号(查杀|是狼).*投4/);
  }
  const { action, audit } = decide({ ...view, options: [{ actionType: 'DAY_VOTE', targets: [4] }],
    limits: { voteReason: 2 } });
  assert.equal(action.voteReason, speak(audit.plan, 2));
  assert.equal(action.voteReason, '投4');
  assert.equal(action.actionData.targetSeat, 4);
});
