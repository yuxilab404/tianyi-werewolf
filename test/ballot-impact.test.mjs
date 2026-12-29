import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { createDecider, decide, versions } from '../core/engine.mjs';
import { ballotImpact } from '../core/ballot-impact.mjs';

function example(counts) {
  const alive = Array.from({ length: counts === standardEight ? 8 : 12 }, (_, i) => i + 1);
  const events = [
    ...alive.map(seat => ({ type: 'speech', day: 1, round: 1, seat, text: '我听完再选。' })),
    ...[5, 6, 8].map(seat => ({ type: 'vote', day: 1, seat, target: 4, round: 1 })),
    { type: 'speech', seat: 3, round: 1, day: 2, text: '2号，对4号和7号怎么判断？' },
  ];
  return { role: 'VILLAGER', selfSeat: 2, alive, day: 2, round: 1, pk: false, counts, events,
    privateInfo: { checks: [] }, phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    limits: { speech: 210 } };
}

for (const counts of [standardEight, standardTwelve]) {
  const mode = counts === standardEight ? '八人' : '十二人';
  test(mode + '相同听众换序追问继承比较时点，明确的新时点、其他听众和比较对象独立', () => {
    const past = '2号，昨天发言时，你更怀疑4号还是7号';
    const view = example(counts);
    for (const sep of ['，', '？']) {
      for (const suffix of ['为什么更怀疑4号而不是7号？', '7号和4号你更怀疑谁？']) {
        view.events.at(-1).text = past + sep + suffix;
        const { audit } = decide(view);
        assert.deepEqual(audit.plan.questions.map(q => q.timeRef.day), [1, 1]);
        assert.ok(!audit.delivery.speech.answers.some(a => a.delivered));
      }
    }
    for (const lead of ['先问一句，2号，', '我怀疑4号，2号，', past + '，', past + '？']) {
      for (const suffix of ['为什么今天更怀疑4号而不是7号？', '你为什么现在更怀疑4号而不是7号？']) {
        view.events.at(-1).text = lead + suffix;
        const { audit } = decide(view);
        assert.equal(audit.delivery.speech.answers.filter(a => a.delivered && a.topic === 'suspicion').length, 1);
      }
    }
    for (const lead of ['4号，昨天你更怀疑1号还是7号？2号，', '2号，昨天你更怀疑1号还是7号？']) {
      view.events.at(-1).text = lead + '为什么更怀疑4号而不是7号？';
      const { audit } = decide(view);
      assert.equal(audit.delivery.speech.answers.filter(a => a.delivered && a.topic === 'suspicion').length, 1);
    }
  });
  test(mode + '同一限定在点名前后、谓词前后和并列子问之间移动，历史判断都不借未来票型', () => {
    for (const subject of ['昨天发言时', '首日首投前']) {
      for (const ask of ['更怀疑4号还是7号', '4号和7号你更怀疑谁']) {
        for (const after of ['？', '，今天又打算投谁？', '，1号你又怎么想？']) {
          for (const parts of [[subject, '2号', ask], ['2号', subject, ask], ['2号', ask, '指的是' + subject]]) {
            const view = example(counts);
            const line = parts.join('，') + after;
            view.events.at(-1).text = line;
            const { audit } = decide(view);
            const q = audit.plan.questions.find(x => x.aspect === 'comparison');
            assert.equal(q?.timeRef.day, 1, line);
            assert.ok(!audit.plan.assessments?.some(a => a.impact), line);
            assert.equal(audit.delivery.speech.answers.find(a => a.topic === 'suspicion')?.delivered, false, line);
          }
        }
      }
    }
  });
  test(mode + '比较只解释当前立场，不能用投票解释发生在投票前的判断', () => {
    for (const line of ['你昨天发言时更怀疑4号还是7号？', '昨天，4号和7号你更怀疑谁？',
      '你发言时，为什么更怀疑4号而不是7号？', '在首投前，4号和7号你更怀疑谁？',
      '昨天，对4号和7号怎么判断？', '你当时为什么更怀疑4号而不是7号？',
      '你为什么在昨天发言时，更怀疑4号而不是7号？', '你更怀疑4号还是7号，我问的是昨天发言时？']) {
      const view = example(counts);
      view.events.at(-1).text = '2号，' + line;
      const { audit, action } = decide(view);
      assert.deepEqual(audit.plan.questions.map(q => q.timeRef),
        [{ day: line.includes('昨天') ? 1 : null, round: null, ambiguous: true }], line);
      assert.ok(!audit.plan.assessments?.some(a => a.impact), line);
      assert.ok(!audit.delivery.speech.answers.some(a => a.delivered), line);
      assert.doesNotMatch(action.speech, /回应3号|比起7号/);
    }
    const view = example(counts);
    for (const where of ['昨天发言时', '昨天首投前', '你在昨天刚说完话时']) {
      view.events.at(-1).text = where + '，2号，你更怀疑4号还是7号？';
      const { audit } = decide(view);
      assert.deepEqual(audit.plan.questions.map(q => q.timeRef), [{ day: 1, round: null, ambiguous: true }]);
      assert.ok(!audit.delivery.speech.answers.some(a => a.delivered));
    }
    view.events.at(-1).text = '2号，昨天，4号和7号你更怀疑谁？现在你更怀疑4号还是7号？';
    const { audit } = decide(view);
    assert.equal(audit.delivery.speech.answers.filter(a => a.delivered && a.topic === 'suspicion').length, 1);
    assert.ok(audit.plan.assessments.some(a => a.impact));
    for (const preamble of ['先问一句', '昨天我认民', '1号你昨天投了谁', '昨天']) {
      view.events.at(-1).text = preamble + '，2号，你现在更怀疑4号还是7号？';
      const { audit } = decide(view);
      assert.ok(audit.plan.assessments.some(a => a.impact), preamble);
    }
    for (const line of ['2号昨天没说话，今天请说明对4号和7号怎么判断？',
      '2号上轮投给了8号，这轮你更怀疑4号还是7号？']) {
      view.events.at(-1).text = line;
      const { audit } = decide(view);
      assert.ok(audit.plan.assessments.some(a => a.impact), line);
    }
  });
  test(mode + '比较问题的两名对象可以前置，也可以在怀疑谓词后，答话人和依据分别核对', () => {
    for (const line of ['为什么更怀疑4号而不是7号？', '4号和7号你更怀疑谁？', '你更怀疑7号还是4号？']) {
      const view = example(counts);
      view.events.at(-1).text = '2号，' + line;
      const { audit, action } = decide(view);
      const [question] = audit.plan.questions;
      assert.deepEqual(question?.addressees, [2], line);
      assert.deepEqual([...question.about].sort(), [4, 7]);
      assert.equal(question.aspect, 'comparison');
      assert.ok(audit.plan.assessments[0].impact);
      assert.match(action.speech, /比起7号，我更怀疑4号/);
      const answers = audit.delivery.speech.answers;
      assert.ok(answers.every(r => r.delivered) && answers.some(r => r.topic === 'suspicion'));
      assert.equal(answers.some(r => r.topic === 'basis'), line.includes('为什么'));
    }
    for (const line of ['你为什么怀疑4号投了7号？', '4号和7号你们更怀疑谁？', '为什么怀疑4号给7号的查杀？',
      '你更怀疑4号还是4号？', '如果你更怀疑4号而不是7号怎么办？', '你不怀疑4号还是7号？',
      '4号和7号你听他怀疑谁？', '4号和7号你不怀疑谁？']) {
      const view = example(counts);
      view.events.at(-1).text = '2号，' + line;
      const { audit } = decide(view);
      assert.ok(!audit.plan.questions.some(q => q.aspect === 'comparison'), line);
    }
  });
  test(mode + '对称换座后不将浮点尾差说成仍能区分两名候选', () => {
    for (const target of [4, 7]) {
      const view = example(counts);
      view.events.find(e => e.seat === 5).text = '我是平民。';
      for (const e of view.events) if (e.type === 'vote') e.target = target;
      const { audit, action } = decide(view);
      assert.ok(Math.abs(audit.plan.assessments[0].impact.after) < 1e-12);
      assert.match(action.speech, /不会把/);
    }
  });
  test(mode + '比较时把同轮同目标的来票一并核对，试算不改变原审计和行动', () => {
    const view = example(counts);
    const original = structuredClone(view);
    const first = decide(view);
    const { action, audit } = first;
    assert.deepEqual(view, original);
    assert.deepEqual(decide(view), first);
    assert.equal(audit.selected.target, 4);
    assert.ok(audit.wolfProbabilities[4] > audit.wolfProbabilities[7]);
    const [item] = audit.plan.assessments;
    assert.deepEqual(item.impact.omitted, audit.evidence.ballots.map(b => b.eventIndex));
    assert.equal(item.impact.before, audit.wolfProbabilities[4] - audit.wolfProbabilities[7]);
    assert.equal(item.impact.after, 0);
    assert.equal(item.field, '判断依据');
    assert.match(action.speech, /第1天首投5号、6号、8号都投了4号/);
    assert.match(action.speech, /更怀疑4号/);
    assert.match(action.speech, /不会把4号排在7号前面/);
    assert.doesNotMatch(action.speech, /%|[0-9]+\.[0-9]+|确定.*狼|我投4号/);
    assert.ok(audit.delivery.speech.answers.some(a => a.delivered && a.topic === 'assessment'));
    const reference = structuredClone(view);
    reference.events.at(-1).text = '2号，先说说你的想法。';
    const { audit: baseline } = decide(reference);
    for (const key of ['wolfProbabilities', 'selected', 'votePredictions', 'alternatives', 'roleCertainty']) {
      assert.deepEqual(audit[key], baseline[key], key);
    }
  });

  test(mode + '比较对象不含被选者或实际字数不足时不能借题核销', () => {
    const view = example(counts);
    view.events.at(-1).text = '2号，对5号和7号怎么判断？';
    assert.ok(decide(view).audit.plan.assessments.every(a => !a.impact));
    const short = example(counts);
    short.limits.speech = 15;
    const { audit, action } = decide(short);
    assert.ok([...action.speech].length <= 15);
    assert.ok(audit.delivery.speech.answers.some(r => r.topic === 'assessment' && !r.delivered));
  });
}

function ballot(seat, target, round = 1, props = {}) {
  return { type: 'vote', seat, target, day: 1, round, ...props };
}
function project(events) {
  return { events, eventIndices: events.map((_, i) => i + 1), ballots: events.map((e, i) =>
    ({ actor: e.seat, target: e.target, day: e.day, round: e.round, eventIndex: i + 1 })) };
}
const estimates = { 4: { wolf: .43 }, 7: { wolf: .29 } };

test('只去掉有效放逐票对应的观察，核验原事件、其他轮次和窗口保留', () => {
  const view = example(standardTwelve);
  const table = project([ballot(5, 4), ballot(6, 4, 1, { sheriff: true }), ballot(7, 4, 2),
    ballot(4, 4), ballot(2, 4), ballot(8, 4, 1, { day: 2 }), ballot(1, 4), ballot(1, 7)]);
  table.ballots[6].actor = 8;
  const copy = structuredClone(table);
  let calls = 0;
  const impact = ballotImpact(view, table, estimates, trial => {
    calls++;
    assert.deepEqual(trial.events, copy.events);
    assert.deepEqual(trial.ballots, copy.ballots.slice(1));
    return { 4: { wolf: .40 }, 7: { wolf: .31 } };
  });
  const first = impact(4, 7);
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].actor, 5);
  assert.ok(first.after > 0 && first.after < first.before);
  first.rows[0].actor = 6;
  assert.equal(impact(4, 7).rows[0].actor, 5);
  assert.equal(calls, 1);
  assert.deepEqual(copy, table);
});

test('弱变化、反向变化、已确认身份和狼视角不生成模型影响解释', () => {
  const view = example(standardEight);
  const table = project([ballot(5, 4)]);
  const unchanged = () => estimates;
  assert.equal(ballotImpact({ ...view, role: 'WOLF' }, table, estimates, unchanged), undefined);
  assert.equal(ballotImpact({ ...view, pk: true }, table, estimates, unchanged), undefined);
  for (const wolf of [.65, .43, .42999]) {
    const result = ballotImpact(view, table, estimates, () => ({ ...estimates, 4: { wolf } }))(4, 7);
    assert.equal(result, undefined);
  }
  const reject = () => assert.fail('不应启动试算');
  for (const wolf of [0, 1]) {
    assert.equal(ballotImpact(view, table, { ...estimates, 7: { wolf } }, reject)(4, 7), undefined);
  }
  assert.equal(ballotImpact(view, table, estimates, reject)(7, 4), undefined);
});

test('自定义估值和排序不套用原策略解释', () => {
  const view = example(standardEight);
  const other = createDecider({ ...versions, weigh: () => 1, rank: bins => bins });
  const { audit } = other(view);
  assert.ok(audit.plan.assessments.every(a => !a.impact));
});
