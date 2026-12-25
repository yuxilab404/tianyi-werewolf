import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';
import { decide } from '../core/engine.mjs';

const speech = (seat, text, day = 2) => ({ type: 'speech', day, round: 1, seat, text });
const vote = (seat, target, day = 1, round = 1) => ({ type: 'vote', day, round, seat, target });
const ask = (text, selfSeat = 3, counts = standardEight, previous = [vote(selfSeat, 4)]) => {
  const view = { day: 2, phase: 'day', round: 1, counts, selfSeat, events: [...previous, speech(2, text)] };
  return questionsFor(view, readTable(view));
};

for (const [counts, self, a, b] of [[standardEight, 3, 5, 7], [standardTwelve, 12, 10, 11]]) {
  test(self + '号末置位分开核对投票理由、并列评价和票向', () => {
    const text = self + '号最后发言，请答为何投4、' + a + '和' + b + '怎么定。';
    const [past, pair] = ask(text, self, counts);
    assert.deepEqual(past.topics, ['ballot', 'history', 'basis']);
    assert.equal(past.ballot.target, 4);
    assert.equal(past.timeRef.day, 1);
    assert.equal(text.slice(past.span.start, past.span.end), self + '号最后发言，请答为何投4');
    assert.deepEqual(pair.about, [a, b]);
    assert.equal(text.slice(pair.span.start, pair.span.end), a + '和' + b + '怎么定。');
    assert.deepEqual(ask(self + '号请明确对' + a + '、' + b + '的态度。', self, counts)[0].about, [a, b]);
    const [plan] = ask('请' + a + '、' + b + '、' + self + '明确票向。', self, counts);
    assert.deepEqual(plan.addressees, [a, b, self]);
    assert.deepEqual(plan.topics, ['plan']);
  });
}

test('受话人、评价目标和身份问句不混用', () => {
  const text = '后置位6、8、3请正面说：认不认5号预言家、是否有对跳、对7号怎么处理、怎么看4号这套范围。';
  const qs = ask(text);
  assert.deepEqual(qs.map(q => q.aspect), ['alignment', 'counterclaim', 'treatment', 'scope']);
  assert.ok(qs.every(q => q.topic === 'assessment'));
  assert.deepEqual(ask(text, 5), []);
  assert.deepEqual(ask('3号昨天投4号无公开依据，今天必须交代。')[0].topics, ['ballot', 'history', 'basis']);
  assert.deepEqual(ask('3号请答昨天为何投4。')[0].ballot.target, 4);
  assert.deepEqual(ask('3号请说明自己对5、7的态度。')[0].about, [5, 7]);
  assert.deepEqual(ask('3号今天打算投4号吗？')[0].topics, ['plan']);
});

test('歧义、转述、条件、否定、撤回及非法座号不生成直接答复', () => {
  for (const text of [
    '5号说“3号请解释你昨天为什么投4号”。', '如果3号请答为何投4，我再考虑。',
    '请13、5、3明确票向。', '请03、5、3明确票向。', '请5、13明确票向。',
    '3号先别回答，5和7怎么定？', '3号请解释为什么投4、5？', '3号，明天，为什么投4？',
    '3号还没发言，请他明确认不认5号、怎么看4号的范围。', '3号请答为何投04。',
    '3号请明确对05、7的态度。', '3号不用解释为何投4。', '3号昨天投4没依据。',
    '我怀疑3号，今天必须交代为何投4。', '3号请他解释为何投4。', '3号，他为何投4？',
    '3号请明确对5、7的态度。我收回刚才的问题。', '5、7、3的票向呢？',
  ]) assert.deepEqual(ask(text), [], text);
  for (const ballots of [[], [vote(3, 5)], [vote(3, 4), vote(3, 4, 1, 2)]]) {
    const qs = ask('3号请答为何投4。', 3, standardEight, ballots);
    assert.ok(qs.every(q => !q.ballot && !q.topics.includes('plan')));
  }
});

const view = (events, counts = standardEight, limit = 210) => ({
  counts, alive: seatsFor(counts), selfSeat: 3, day: 2, phase: 'day', round: 1,
  sheriffSeat: null, role: 'WITCH', privateInfo: { potions: [{ day: 1, kind: 'save', seat: 6 }] },
  limits: { speech: limit }, options: [{ actionType: 'DAY_SPEAK', targets: [] }], events,
});

for (const counts of [standardEight, standardTwelve]) {
  const n = seatsFor(counts).length;
  test(n + '人同轮实投支持合答，不用模型倾向或提问代替证据，按实际长度登记', () => {
    const events = [vote(5, 4), vote(7, 4), vote(3, 4),
      speech(2, '3号最后发言，请答为何投4、5和7怎么定。'),
      speech(6, '3号请明确对5、7的态度。'), speech(8, '请4，6，3明确票向。')];
    for (const limit of [15, 60, 210]) {
      const { action, audit } = decide(view(events, counts, limit));
      const text = action.speech;
      assert.ok([...text].length <= limit);
      assert.doesNotMatch(text, /女巫|救了|毒药|解药/);
      assert.equal(audit.plan.questions.length, 4);
      const answers = audit.delivery.speech.answers;
      const pairs = answers.filter(r => r.topic === 'assessment');
      const hits = text.match(/5号和7号都投了4号/g) ?? [];
      assert.deepEqual(pairs.map(r => r.delivered), [hits.length === 1, hits.length === 1]);
      assert.deepEqual(audit.plan.assessments.map(a => a.eventIndices), [[0, 1], [0, 1]]);
      if (limit === 210) {
        assert.equal(hits.length, 1);
        assert.ok(answers.every(r => r.delivered === (r.topic !== 'basis')));
        assert.match(text, /首投我投了4号.*说不准/);
      }
    }
    const missing = decide(view([vote(5, 4), vote(7, 4, 1, 2), events[4]], counts));
    assert.match(missing.action.speech, /缺少同轮放逐票/);
    assert.doesNotMatch(missing.action.speech, /都投了/);
  });

  test(n + '人站边回答只引用本人未撤回的公开报验，不能推导女巫或狼的身份', () => {
    const ask = speech(6, '后置位8、3请明确：认不认5号预言家、有没有对跳、对7号怎么处理。');
    const seer = speech(5, '我是预言家。我验7号是好人。');
    const ok = decide(view([seer, ask], counts));
    assert.equal(ok.audit.plan.questions.length, 3);
    assert.ok(ok.audit.delivery.speech.answers.every(a => a.delivered));
    assert.equal(ok.action.speech.match(/5号报7号金水/g)?.length, 1);
    assert.doesNotMatch(ok.action.speech, /女巫|解药|我验|我是预言家/);
    for (const prior of [[{ ...seer, private: true }], [speech(5, '如果我验7号是好人呢？')],
      [speech(2, '5号说“我验7号是好人。”')], [seer, speech(5, '撤回对7号的金水。')]]) {
      const result = decide(view([...prior, ask], counts));
      assert.doesNotMatch(result.action.speech, /5号报7号金水/);
    }
    const changed = speech(5, '我验7号是狼。我撤回对7号的查杀。我验7号是好人。');
    const wolf = decide({ ...view([changed, ask], counts), role: 'WOLF',
      privateInfo: { teammates: n === 8 ? [2] : [2, 4, 8] } });
    assert.match(wolf.action.speech, /5号报7号金水/);
    assert.doesNotMatch(wolf.action.speech, /5号报7号查杀|我是狼|狼队友|同伴/);
  });
}

test('没有绑定到本轮判断的理由请求，不能借别人的问题或当前依据冒记答复', () => {
  for (const counts of [standardEight, standardTwelve]) {
    const asks = [speech(1, '3号请说明：先前重点说的是6号，最后却换人，依据是什么？'),
      speech(2, '3号，你最怀疑谁？哪条信息让你这么判断？')];
    const result = decide(view([vote(3, 8), ...asks], counts));
    const answers = result.audit.delivery.speech.answers;
    assert.ok(answers.some(a => a.actor === 1 && a.topic === 'basis' && !a.delivered));
    assert.doesNotMatch(result.action.speech, /回应1号/);
    assert.ok(answers.some(a => a.actor === 2 && a.topic === 'basis' && a.delivered));
  }
});

test('只有公开关注和排序不能证明当时的依据，拒绝旧稿、错票、并列和私下理由', () => {
  const attention = '我先关注4号，还没定票。';
  const said = { day: 1, action: { actionType: 'DAY_SPEAK', speech: attention },
    audit: { plan: { target: 4, stance: { strength: 'attention' }, fields: { 当前判断: attention } } } };
  const past = { day: 1, round: 1, action: { actionType: 'DAY_VOTE', actionData: { targetSeat: 4 }, voteReason: '绝密线索' },
    audit: { selected: { actionType: 'DAY_VOTE', target: 4 },
      alternatives: [{ target: 4, score: 1 }, { target: 5, score: 0 }] } };
  const explain = (prior, actual = attention) => decide({ ...view([
    speech(3, actual, 1), vote(3, 4), speech(2, '3号请答为何投4。')]), prior }).action.speech;
  assert.match(explain([said, past]), /说不准/);
  assert.doesNotMatch(explain([said, past]), /绝密线索/);
  assert.match(explain([said, past], '不表态。'), /说不准/);
  const wrong = structuredClone(past);
  wrong.action.actionData.targetSeat = 5;
  assert.match(explain([said, wrong]), /说不准/);
  past.audit.alternatives[1].score = 1;
  assert.match(explain([said, past]), /说不准/);
});
