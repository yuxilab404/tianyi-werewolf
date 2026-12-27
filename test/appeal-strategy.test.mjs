import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { baselineDecide, createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { deliver } from '../core/speech.mjs';

const say = (seat, text, day = 2) => ({ type: 'speech', day, round: 1, seat, text });
const vote = (seat, target, day = 1, round = 1) => ({ type: 'vote', day, round, seat, target });

// 合成前缀。5 号昨天的明确承诺与实投不一，3 号今天追问我的旧票并表示倾向投我。
// 两板对同一决策换位，当前密票、结算身份和胜负均不在输入中。
function position(counts, n = 5) {
  const order = [2, 3, 4, 5, 6];
  order.splice(n, 0, 1);
  const view = { counts, sheriffSeat: null, selfSeat: 1, day: 2, phase: 'day', round: 1, pk: false,
    alive: [1, 2, 3, 4, 5, 6], role: 'VILLAGER', privateInfo: {}, limits: { speech: 240 },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    speaking: { source: 'board', complete: true, channel: 'day', day: 2, round: 1, order,
      spoken: order.slice(0, n), pending: order.slice(n) },
    events: [say(5, '我投4号。', 1), vote(5, 2), vote(3, 5), vote(4, 5), vote(7, 5),
      vote(1, 4), vote(2, 4), vote(6, 1), ...[say(2, '我投1号。'),
        say(3, '1号，你昨天投了谁？我倾向投1号。'), say(4, '我投1号。'), say(5, '我投1号。'),
        say(6, '我投5号。')].slice(0, n)] };
  if (counts === standardEight) return view;
  const move = s => ({ 1: 12, 2: 8, 3: 10, 4: 6, 5: 11, 6: 1, 7: 3 })[s];
  view.selfSeat = move(view.selfSeat);
  view.alive = view.alive.map(move);
  for (const k of ['order', 'spoken', 'pending']) view.speaking[k] = view.speaking[k].map(move);
  view.events = view.events.map(e => e.type === 'vote' ? { ...e, seat: move(e.seat), target: move(e.target) } :
    { ...e, seat: move(e.seat), text: e.text.replace(/\d+(?=号)/g, move) });
  return view;
}

for (const [label, counts, swing, target] of [['八人', standardEight, 3, 5], ['十二人', standardTwelve, 10, 11]]) {
  test(label + '默认先答问再争取摇摆席，推演单票保平和复投，不改变身份估计与事实', () => {
    const v = position(counts);
    const copy = structuredClone(v);
    const prior = baselineDecide(v);
    const { action, audit } = decide(v);
    const { outreach, committed } = audit.plan;
    assert.deepEqual(v, copy);
    assert.equal(prior.audit.plan.outreach.action, undefined);
    assert.notEqual(prior.audit.plan.outreach.audience, swing);
    assert.deepEqual(audit.evidence, prior.audit.evidence);
    assert.deepEqual(audit.wolfProbabilities, prior.audit.wolfProbabilities);
    assert.deepEqual(audit.selected, prior.audit.selected);
    assert.equal(committed, false);
    assert.equal(outreach.audience, swing);
    assert.deepEqual(outreach.selection.actors, [swing]);
    assert.equal(outreach.action.kind, 'appeal');
    assert.equal(outreach.action.prediction.concern, 'question');
    assert.equal(outreach.action.prediction.reply, false);
    assert.equal(outreach.action.prediction.relay, 0);
    assert.ok(outreach.action.gain > 0);
    const { before, after, changed } = outreach.action.example;
    assert.deepEqual(changed, [swing]);
    assert.equal(before.first.exile, v.selfSeat);
    assert.equal(before.first.highest, 4);
    assert.equal(after.first.kind, 'pk');
    assert.equal(after.first.highest, 3);
    assert.deepEqual(after.first.leaders, [v.selfSeat, target]);
    assert.equal(after.last.kind, 'repeatTie');
    assert.ok(audit.delivery.speech.answers.some(a => a.topic === 'history' && a.actor === swing && a.delivered));
    assert.ok(action.speech.includes('回应' + swing + '号'));
    assert.ok(action.speech.includes(target + '号第1天首投说投'));
    assert.ok(action.speech.includes('【争票】' + swing + '号，请对照' + target + '号的表态和实投'));
    assert.doesNotMatch(action.speech, /4比2|3比3|你已投|平票|必胜|【追问】/);
    assert.equal(deliver(audit.plan, v.limits.speech).text, action.speech);
    assert.ok(audit.evidence.ballots.every(b => b.day < v.day));
  });

  test(label + '答复与改票依据优先，短稿不能只留下请求，未来、私聊和撤回不增加授权', () => {
    const v = position(counts);
    for (const speech of [15, 27, 42, 89, 148, 240]) {
      const input = { ...v, limits: { speech } };
      const { plan, delivery } = decide(input).audit;
      const output = delivery.speech;
      const prior = baselineDecide(input).audit.delivery.speech;
      assert.ok(output.verified && output.length <= speech);
      for (const answer of prior.answers.filter(a => a.delivered)) {
        assert.ok(output.answers.some(a => a.delivered && a.topic === answer.topic && a.id === answer.id));
      }
      if (output.selected.some(s => s.field === '争票')) {
        assert.ok(['判断依据', '当前判断'].every(field => plan.dependsOn.争票.includes(field) &&
          output.selected.some(s => s.field === field)));
      }
    }
    const appended = [...v.events, { ...say(swing, '私聊暗号。'), private: true }, vote(swing, target, 2),
      say(target, '我撤回。', 3), { type: 'reveal', role: 'WOLF', seat: target, day: 3 }];
    const before = decide(v), after = decide({ ...v, events: appended });
    assert.deepEqual(before.action, after.action);
    assert.deepEqual(before.audit.plan.outreach.action, after.audit.plan.outreach.action);
    // 规则读到、模型没有印证的承诺，不能在比较听众时靠重读原文恢复。
    const silent = createDecider({ ...(counts === standardEight ? versions : twelveVersions),
      semanticVersion: 'silent-test', classify: () => [] })(v);
    assert.equal(silent.audit.plan.outreach.action, undefined);
    assert.doesNotMatch(silent.action.speech, /表态和实投|改票理由不充分/);
    v.events[0].text += '我撤票。';
    assert.doesNotMatch(decide(v).action.speech, /表态和实投|改票理由不充分/);
  });
}

test('十二人按警徽重算听众票权，未知票权时不擅自假定等权', () => {
  const v = position(standardTwelve);
  const weighted = decide({ ...v, sheriffSeat: 10 }).audit.plan.outreach.action;
  assert.equal(weighted.example.after.first.exile, 11);
  assert.equal(weighted.example.after.first.highest, 3.5);
  assert.equal(decide({ ...v, sheriffSeat: undefined }).audit.plan.outreach.action, undefined);
});

test('同向表态都很明确时可争取两人，保留两人只响应一票的分支', () => {
  const v = position(standardEight);
  v.events.find(e => e.day === 2 && e.seat === 3).text = '1号，你昨天投了谁？我投1号。';
  const { audit, action } = decide(v);
  const model = audit.plan.outreach.action;
  assert.deepEqual(model.actors, [3, 2]);
  assert.ok(model.expected.runoff > 0);
  assert.ok(model.alternatives.some(c => c.actors.length === 1 && c.actors[0] === 3 && c.gain < model.gain));
  assert.match(action.speech, /3号、2号，请一起考虑投5号/);
});

test('平票自辩只争取有复投资格且尚未投票的席位，不把自辩写成本席复投', () => {
  const v = { ...position(standardEight), pk: true, pkSeats: [1, 5], round: 2, speaking: undefined,
    events: [vote(1, 5, 2), vote(2, 1, 2), vote(3, 1, 2), vote(4, 5, 2), vote(5, 1, 2), vote(6, 5, 2),
      vote(2, 1, 2, 2), { type: 'missedVote', day: 2, round: 2, seat: 6 }] };
  const { audit, action } = decide(v);
  const { outreach } = audit.plan;
  assert.deepEqual(outreach.action.actors, [3]);
  assert.ok(outreach.action.alternatives.every(c => c.actors.every(s => s === 3)));
  assert.match(action.speech, /3号，首投你投了我/);
  assert.doesNotMatch(action.speech, /我会复投|我投5号/);
  assert.equal(audit.plan.committed, false);
});

test('普通发言只请确有顺位的第三人复核前一日放逐票', () => {
  const v = position(standardEight, 0);
  v.events = [vote(5, 2), vote(1, 4), vote(2, 4), vote(6, 1), vote(4, 2)];
  const { action, audit } = decide(v);
  const b = v.events[audit.plan.outreach.inquiry.ballotEventIndex];
  assert.equal(b.seat, audit.plan.target);
  assert.ok(action.speech.includes('请核对第1天首投' + b.seat + '号投给' + b.target + '号的那一票'));
  assert.doesNotMatch(decide({ ...v, speaking: undefined }).action.speech, /请核对第1天首投/);
});

test('末位受压时可争取一票进入复投，不能把未定听众说成已投本席', () => {
  const v = position(standardEight);
  v.events = [
    ...[2, 4, 5, 6].map(s => say(s, '我是平民。', 1)),
    ...[8, 8, 8, 1, 8, 1, 1, 5].map((s, i) => vote(i + 1, s)),
    { type: 'death', cause: 'exile', seat: 8, day: 1 },
    { type: 'reveal', seat: 8, day: 1, role: 'VILLAGER' },
    { type: 'death', cause: 'night', seat: 7, day: 2 },
    say(2, '我投5号。'), say(3, '过。'), say(4, '我倾向投1号。'), say(5, '我投1号。'), say(6, '我投1号。'),
  ];
  assert.equal(baselineDecide(v).audit.plan.outreach.pressure, undefined);
  const { action, audit: { plan: { outreach, committed } } } = decide(v);
  assert.equal(committed, false);
  assert.deepEqual(outreach.pressure.uncertain, [3]);
  assert.deepEqual(outreach.selection.actors, [4]);
  assert.equal(outreach.selection.before.exile, 1);
  assert.equal(outreach.selection.after.kind, 'pk');
  assert.deepEqual(outreach.selection.after.leaders, [1, 5]);
  assert.match(action.speech, /4号，若5号的理由站不住，请和我集中投5号/);
  assert.doesNotMatch(action.speech, /3号.*投我|已经投|必平/);
});
