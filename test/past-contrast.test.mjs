import assert from 'node:assert/strict';
import test from 'node:test';
import { ballotReason } from '../core/ballot-reasons.mjs';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';

const speech = (seat, text, day = 2, round = 1) => ({ type: 'speech', seat, day, round, text });
function game(counts = standardEight, events = [speech(4, '我是平民。')], run = decide, round = 1, targets = [4, 5]) {
  const selfSeat = 3;
  const day = 2;
  const view = { day, round, selfSeat, role: 'VILLAGER', phase: 'day', counts, alive: seatsFor(counts),
    pk: round === 2, pkSeats: round === 2 ? targets : [], privateInfo: {}, sheriffSeat: null, events,
    options: [{ actionType: 'DAY_VOTE', targets }] };
  const record = JSON.parse(JSON.stringify({ day, round, ...run(view) }));
  const target = record.action.actionData.targetSeat;
  const ballot = { day, round, actor: selfSeat, target };
  const vote = { day, round, seat: selfSeat, type: 'vote', target };
  const now = { ...view, day: day + 1, round: 1, pk: false, events: [...events, vote], prior: [record],
    options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
  return { now, ballot, record, vote };
}
const explain = ({ now, ballot }) => ballotReason(now, ballot);

for (const counts of [standardEight, standardTwelve]) {
  test(seatsFor(counts).length + '人局缺失同一方的旧发言或原分项时不能凭另一方制造差异', () => {
    for (const both of [true, false]) {
      const prior = [{ type: 'vote', seat: 7, day: 1, round: 1, target: 5 },
        speech(4, '我是平民。'), speech(5, both ? '我是平民。' : '我是猎人。')];
      const original = game(counts, prior);
      assert.equal(explain(original).driver, 'estimate');
      for (const actor of [4, 5]) {
        const g = structuredClone(original);
        g.now.events = g.now.events.filter(e => e.seat !== actor);
        assert.doesNotMatch(explain(g).text, /认民|自称/);
        const missing = structuredClone(original);
        missing.record.audit.claimEvidence = missing.record.audit.claimEvidence.filter(c => c.seat !== actor);
        assert.doesNotMatch(explain(missing).text, /认民|自称/);
      }
    }
  });

  test(seatsFor(counts).length + '人局按原投票轮次引用两席当时的本人声明，只作为比较背景', () => {
    const g = game(counts, [speech(4, '我是预言家。'), speech(5, '我是平民。')]);
    const before = structuredClone(g);
    const why = explain(g);
    assert.deepEqual(g, before);
    assert.equal(why.driver, 'estimate');
    assert.match(why.text, /5号认民，4号自称预言家，只作参考。/);
    assert.match(why.text, /5号比4号狼面/);
    assert.doesNotMatch(why.text, /因为|因此|导致|身份确定|没报|未报/);
    delete g.record.audit.ballotMethod;
    g.now.events.unshift(speech(1, '我怀疑4号。', 1));
    g.now.events.push(speech(4, '我退水。', 3), speech(5, '我是猎人。', 3));
    g.record.action.voteReason = '私下记录';
    assert.deepEqual(explain(g), why);
  });

  test(seatsFor(counts).length + '人局的旧审计、可见窗口、本人原话三方均须一致', () => {
    const original = game(counts);
    assert.match(explain(original).text, /4号认民/);
    for (const mutate of [
      g => { g.record.audit.evidence.statements[0].actor = 2; },
      g => { g.record.audit.evidence.statements[0].mode = 'reported'; },
      g => { g.record.audit.evidence.statements[0].round = 2; },
      g => { g.record.audit.evidence.statements[0].day = 3; },
      g => { g.record.audit.evidence.statements[0].sheriff = true; },
      g => { g.record.audit.evidence.statements[0].estimate = {}; },
      g => { g.record.audit.evidence.claims[4] = 'SEER'; },
      g => { g.record.audit.claimEvidence.find(c => c.seat === 4).claimed = 'none'; },
      g => { delete g.record.audit.claimEvidence; },
      g => { g.record.audit.constraints.at(-1).applied = false; },
      g => { g.record.audit.constraints.push({ source: 'skillWindow', applied: true }); },
      g => { g.now.events[0].text = '他说我是平民。'; },
      g => { g.now.events[0].text = '我不是平民。'; },
      g => { g.now.events[0].hidden = true; },
      g => { g.now.events[0].phase = 'night'; },
      g => { g.now.events[0].sheriff = true; },
      g => { g.now.events[0].lastWord = true; },
      g => { g.now.events[0].afterVote = true; },
      g => { g.now.events[0].day = 3; },
      g => { g.now.events[0].round = 2; },
      g => { g.now.events.splice(1, 0, speech(4, '我退水。')); },
      g => { g.now.events.reverse(); },
      g => { g.vote.target = 4; },
      g => { g.vote.sheriff = true; },
      g => { g.vote.phase = 'night'; },
      g => { g.now.events.push({ ...g.vote, type: 'missedVote' }); },
    ]) {
      const changed = structuredClone(original);
      mutate(changed);
      assert.doesNotMatch(explain(changed).text, /认民|自称/, String(mutate));
    }
  });
}

test('复投沿用有效的先前声明，后续窗口不补写当时的身份线索', () => {
  const g = game(standardEight, [speech(4, '我是平民。'),
    { type: 'vote', seat: 2, target: 4, day: 2, round: 1 }, speech(5, '我不认。', 2, 2)], decide, 2);
  assert.match(explain(g).text, /4号认民/);
  g.record.audit.claimEvidence.find(c => c.seat === 4).eventIndex = 2;
  assert.doesNotMatch(explain(g).text, /认民/);
});

test('模型估计没有原始本人声明、缺少公开确认或两人同样自述时不补差别', () => {
  const run = createDecider({ ...versions, semanticVersion: 'fixture',
    classify: () => [{ kind: 'VILLAGER', target: 0, source: 'sequence', anchor: [2, 4], score: 0.99 }] });
  const g = game(standardEight, undefined, run);
  assert.match(explain(g).text, /4号认民/);
  delete g.record.audit.evidence.confirmed;
  assert.doesNotMatch(explain(g).text, /认民/);
  delete g.record.audit.semanticVersion;
  assert.doesNotMatch(explain(g).text, /认民/);
  const model = game(standardEight, [speech(4, '先听大家说。')], run);
  assert.equal(model.record.audit.evidence.claims[4], 'VILLAGER');
  assert.doesNotMatch(explain(model).text, /认民/);
  const shared = game(standardEight, [speech(4, '我是平民。'), speech(5, '我是平民。')]);
  assert.doesNotMatch(explain(shared).text, /认民/);
});

test('十二人询问历史投法时，成稿中的守卫声明、两名候选和实发答复一致', () => {
  const { now, record } = game(standardTwelve, [speech(10, '我是守卫。')], decide, 1, [10, 12]);
  record.action.voteReason = '本席私下投票记录';
  const { action, audit } = decide({ ...now, limits: { speech: 210 },
    events: [...now.events, speech(2, '3号，昨天首投为什么投12号？', 3)] });
  assert.match(action.speech, /首投我投了12号。当时10号自称守卫，只作参考。我估计12号比10号狼面更高/);
  assert.doesNotMatch(action.speech, /私下|没报|未报/);
  assert.ok(audit.delivery.speech.answers.some(a => a.actor === 2 && a.topic === 'basis' && a.delivered));
});
