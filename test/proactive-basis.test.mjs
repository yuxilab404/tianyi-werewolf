import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/engine.mjs';
import { ballotImpact } from '../core/ballot-impact.mjs';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';

function openDay(counts, votes) {
  const seats = seatsFor(counts);
  const events = [
    ...seats.map(seat => ({ type: 'speech', seat, day: 1, round: 1, text: '我听完再选。' })),
    ...votes.map((target, i) => ({ type: 'vote', seat: i + 1, target, day: 1, round: 1 })),
    { type: 'death', seat: seats.length, cause: 'exile', day: 1, round: 1 }
  ];
  return { role: 'VILLAGER', selfSeat: 2, counts, day: 2, round: 1, phase: 'day', pk: false,
    alive: seats.slice(0, -1), events, privateInfo: { checks: [] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 } };
}
const eight = () => openDay(standardEight, [8, 8, 4, 5, 4, 8, 8, 4]);
const twelve = () => openDay(standardTwelve, [12, 12, 4, 12, 4, 12, 4, 12, 12, 12, 12, 4]);

for (const [board, sample, suspect, fact] of [
  ['八人', eight, 5, '第1天首投4号投了5号'],
  ['十二人', twelve, 4, '第1天首投3号、5号、7号、12号都投了4号'],
]) {
  test(board + '无人点名也说出首嫌，按公开实投重算与全体其余候选的差距', () => {
    const view = sample();
    const original = structuredClone(view);
    const result = decide(view);
    const { action, audit } = result;
    const { plan } = audit;
    assert.deepEqual(view, original);
    assert.deepEqual(decide(view), result);
    assert.equal(plan.stance.suspicion, suspect);
    assert.equal(plan.questions.length, 0);
    assert.equal(plan.argument.suspicion, suspect);
    assert.equal(plan.argument.fact, fact);
    assert.ok(action.speech.includes(fact));
    assert.ok(action.speech.includes('更怀疑' + suspect + '号'));
    assert.match(action.speech, /不计/);
    assert.doesNotMatch(action.speech, /%|[0-9]+\.[0-9]+|确定.*狼|我投|我会投|锁票/);
    assert.equal(audit.delivery.speech.answers?.length ?? 0, 0);
    const { before, after, omitted, others } = plan.argument.impact;
    assert.deepEqual(others, plan.stance.suspicionSeats.filter(s => s !== suspect));
    assert.equal(before, audit.wolfProbabilities[suspect] - Math.max(...others.map(s => audit.wolfProbabilities[s])));
    assert.ok(before - after >= .01);
    const ballots = audit.evidence.ballots.filter(b => b.target === suspect);
    assert.deepEqual(omitted, ballots.map(b => b.eventIndex));
    assert.deepEqual(plan.argument.eventIndices, omitted);
    assert.equal(plan.committed, false);
    if (board === '十二人') assert.equal(plan.stance.comparison.rival, undefined);
  });

  test(board + '已有点名回答和短稿不会重复首嫌或冒领没说出的理由', () => {
    const view = sample();
    view.events.push({ type: 'speech', seat: 1, day: 2, round: 1, text: '2号，你现在最怀疑谁？为什么？' });
    const { audit, action } = decide(view);
    assert.equal(audit.plan.stance.suspicion, suspect);
    assert.equal(action.speech.split('更怀疑' + suspect + '号').length - 1, 1);
    assert.ok(audit.delivery.speech.answers.some(a => a.topic === 'suspicion' && a.delivered));
    const short = sample();
    short.limits.speech = 10;
    const result = decide(short);
    assert.ok([...result.action.speech].length <= 10);
    assert.doesNotMatch(result.action.speech, /不计|更怀疑/);
    assert.equal(result.audit.delivery.speech.answers?.length ?? 0, 0);
  });
}

test('不替并列候选、狼席或受约束的复投发言选出首嫌', () => {
  const tie = openDay(standardEight, [8, 8, 4, 8, 4, 8, 8, 4]);
  const wolf = eight();
  wolf.role = 'WOLF';
  wolf.privateInfo.teammates = [6];
  for (const view of [tie, wolf]) {
    const { audit, action } = decide(view);
    assert.equal(audit.plan.argument, undefined);
    assert.doesNotMatch(action.speech, /不计|更怀疑/);
  }
  assert.equal(ballotImpact({ ...eight(), pk: true }, {}, {}, null), undefined);
});

test('完整对照允许次席改变，并列和微弱变化不冒充关键票', () => {
  const view = eight();
  const e = { type: 'vote', seat: 4, target: 5, day: 1, round: 1 };
  const table = { events: [e], ballots: [{ actor: 4, target: 5, day: 1, round: 1, eventIndex: 0 }] };
  const probs = (a, b, c) => ({ 3: { wolf: a }, 5: { wolf: b }, 7: { wolf: c } });
  const current = probs(.38, .42, .37);
  let calls = 0;
  const impact = ballotImpact(view, table, current, () => {
    calls++;
    return probs(.35, .40, .41);
  });
  assert.equal(impact(5, [3, 7]).after, .40 - .41);
  assert.equal(impact(5, 3), undefined);
  assert.equal(calls, 1);
  for (const invalid of [[], [3, 3], [5, 3], [2, 3], [3, 8]]) assert.equal(impact(5, invalid), undefined);
  const small = ballotImpact(view, table, current, () => probs(.38, .413, .38));
  assert.equal(small(5, [3, 7]), undefined);
});

function prompted(view, text) {
  view.events.push({ type: 'speech', seat: 1, day: view.day, round: 1, text: '2号，' + text });
  return view;
}

test('试算来票不能挤掉改票质疑所依赖的原承诺和实投', () => {
  for (const [view, target] of [[eight(), 5], [twelve(), 4]]) {
    view.events[target - 1].text = '我投1号。';
    const { audit, action } = decide(view);
    assert.equal(audit.plan.stance.suspicion, target);
    assert.ok(audit.plan.stance.drivers.includes('switch'));
    assert.match(action.speech, /说投1号，实际投了/);
    assert.match(action.speech, /更怀疑/);
  }
});

test('全桌排序与两席单独比较都用到同一张票时只说一次', () => {
  const view = eight();
  view.events[4].text = '我投1号。';
  const { action, audit } = decide(prompted(view, '5号和3号你更怀疑谁？为什么？'));
  assert.ok(audit.plan.assessments.some(r => r.impact));
  assert.equal(action.speech.split('4号投了5号').length, 2);
  assert.match(action.speech, /说投1号，实际投了4号/);
  assert.ok(audit.delivery.speech.answers.every(a => a.delivered));
});

test('短稿提到同票时保留目标原票，不能让听众猜自己跟谁投的一样', () => {
  const view = openDay(standardEight, [8, 8, 5, 5, 8, 8, 8, 4]);
  view.events.push({ type: 'speech', seat: 3, day: 2, round: 1, text: '我是平民。' });
  let heard = 0;
  for (const speech of [40, 67, 84, 120, 210]) {
    view.limits.speech = speech;
    const { action } = decide(view);
    if (!action.speech.includes('也投了8号')) continue;
    heard++;
    assert.match(action.speech, /5号投了8号/);
    assert.match(action.speech, /8号随后被放逐/);
  }
  assert.ok(heard > 0);
});

test('追问过去的怀疑，不用更晚出现的实投和当前的排序来核销', () => {
  for (const line of ['你昨天为什么怀疑5号？', '昨天，你最怀疑谁？', '第1天你怀疑5号的依据是什么？',
    '你当时最怀疑谁？', '你最怀疑谁，说的是昨天。']) {
    const { audit } = decide(prompted(eight(), line));
    const q = audit.plan.questions.find(q => q.topics.includes('suspicion'));
    assert.ok(q?.timeRef.ambiguous, line);
    const replies = audit.delivery.speech.answers.filter(a => a.id === q.id);
    assert.ok(replies.length && replies.every(a => !a.delivered), line);
    assert.equal(audit.plan.argument, undefined);
  }
  const { audit } = decide(prompted(eight(), '你昨天为什么怀疑5号？现在最怀疑谁？'));
  const [prior, current] = audit.plan.questions;
  assert.ok(prior.timeRef.ambiguous);
  assert.ok(!current.timeRef.ambiguous);
  assert.ok(audit.delivery.speech.answers.some(a => a.id === current.id && a.delivered));
  assert.ok(!audit.delivery.speech.answers.some(a => a.id === prior.id && a.delivered));
});

test('同一席的两次判断按时间分题，另一张当前计划仍可独立回答', () => {
  const separate = decide(prompted(eight(), '你昨天为什么怀疑5号，今天还怀疑5号吗？'));
  const [old, fresh] = separate.audit.plan.questions;
  assert.ok(old.timeRef.ambiguous && !fresh.timeRef.ambiguous);
  assert.ok(separate.audit.delivery.speech.answers.every(a => a.delivered === (a.id === fresh.id)));
  for (const line of ['你昨天为什么怀疑5号以及今天投谁？', '你昨天更怀疑谁，今天打算投谁？']) {
    const { audit } = decide(prompted(eight(), line));
    const answers = audit.delivery.speech.answers;
    assert.ok(answers.some(a => a.topic === 'plan' && a.delivered), line);
    assert.ok(answers.some(a => a.topic === 'suspicion'), line);
    assert.ok(answers.every(a => !a.delivered || a.topic === 'plan'), line);
  }
});

test('原票与同轮来票重合时，只说一次，仍保留目标自己投给谁', () => {
  const view = openDay(standardEight, [8, 8, 4, 1, 6, 8, 8, 5]);
  const { audit, action } = decide(view);
  assert.ok(audit.plan.argument.impact);
  assert.match(action.speech, /4号投了1号/);
  assert.equal(action.speech.split('3号投了4号').length, 2);
  const { eventIndices, basisRefs } = audit.plan.argument;
  assert.ok(basisRefs.length && basisRefs.every(ref => !eventIndices.includes(ref)));
});

test('同一听众在问号后补充时间或指定旧夜，不用刚获知的查验代答', () => {
  for (const line of ['你最怀疑谁？为什么？我说的是昨天。', '你第一晚为什么最怀疑5号？']) {
    const view = prompted(eight(), line);
    view.role = 'SEER';
    view.privateInfo.checks = [{ day: 1, seat: 3, wolf: false }, { day: 2, seat: 5, wolf: true }];
    const { audit } = decide(view);
    assert.ok(audit.plan.questions.some(q => q.topics.includes('suspicion')));
    assert.ok(audit.delivery.speech.answers.every(a => !a.delivered), line);
  }
});

test('同一问的日次可以修饰后续实投，单独明确日期的计划仍按本轮处理', () => {
  for (const join of ['以及', '，']) {
    const view = eight();
    view.day = 3;
    view.events.push(...[7, 7, 7, 7, 3, 3, 3].map((target, i) =>
      ({ type: 'vote', seat: i + 1, target, day: 2, round: 1 })),
    { type: 'death', day: 2, seat: 7, cause: 'exile', round: 1 },
    { type: 'speech', day: 3, seat: 1, round: 1, text: '2号，你第一天最怀疑谁' + join + '投了谁？' });
    view.alive.pop();
    const { action, audit } = decide(view);
    const vote = audit.plan.questions.find(q => q.topics.includes('history'));
    assert.equal(vote.timeRef.day, 1);
    assert.equal(vote.ballot.target, 8);
    assert.match(action.speech, /第1天首投我投了8号/);
    assert.ok(audit.delivery.speech.answers.some(a => a.topic === 'ballot' && a.delivered));
  }
  for (const text of ['昨天，你最怀疑谁以及今天打算投谁？', '昨天，你最怀疑谁以及准备投谁？']) {
    const { audit } = decide(prompted(eight(), text));
    const got = audit.delivery.speech.answers.filter(a => a.delivered);
    assert.deepEqual(got.map(a => a.topic), ['plan']);
  }
  const { audit } = decide(prompted(eight(), '你现在最怀疑谁以及昨天投了他吗？'));
  assert.ok(audit.delivery.speech.answers.some(a => a.topic === 'suspicion' && a.delivered));
});

function askOnThirdDay(text) {
  const view = eight();
  view.day = 3;
  view.role = 'SEER';
  view.privateInfo.checks = [{ day: 1, seat: 3, wolf: false }, { day: 2, seat: 5, wolf: true }];
  view.events.push(...[7, 7, 7, 7, 3, 3, 3].map((target, i) =>
    ({ type: 'vote', seat: i + 1, target, day: 2, round: 1 })),
    { type: 'death', day: 2, seat: 7, cause: 'exile', round: 1 });
  view.alive.pop();
  const { audit } = decide(prompted(view, text));
  return { questions: audit.plan.questions,
    answered: audit.delivery.speech.answers.filter(a => a.delivered).map(a => a.topic) };
}

test('投票日次交给同问的观点，联合提问的尾部日期也交给实投', () => {
  for (const line of ['你第一天投了谁，为什么最怀疑5号？', '你最怀疑谁以及投了谁？我说的是第一天。']) {
    const { questions, answered } = askOnThirdDay(line);
    assert.equal(questions.find(q => q.ballot)?.ballot.target, 8, line);
    assert.deepEqual(answered, ['ballot', 'history'], line);
  }
  const conflict = askOnThirdDay('你第一天投了谁？为什么？我说的是第二天。');
  assert.equal(conflict.questions[0].ballot, undefined);
  assert.deepEqual(conflict.answered, []);
  for (const line of ['你第一晚为什么最怀疑5号？', '昨天发言时，你最怀疑谁？为什么怀疑5号？']) {
    const { questions, answered } = askOnThirdDay(line);
    assert.equal(questions[0].timeRef.day, line.includes('第一晚') ? 1 : 2);
    assert.deepEqual(answered, []);
  }
});

test('新问题和讲述者自己的经历不回填前问的时点，明示今天不沿用前日实投', () => {
  for (const separator of ['？', '，']) {
    const { questions, answered } = askOnThirdDay('你现在最怀疑谁' + separator + '昨天，投了谁？');
    assert.equal(questions.find(q => q.ballot)?.ballot.target, 7);
    assert.deepEqual(answered.toSorted(), ['ballot', 'history', 'suspicion']);
  }
  for (const sentence of ['我昨天投了8号。', '我昨天验了5号。']) {
    assert.deepEqual(askOnThirdDay('你现在最怀疑谁？' + sentence).answered, ['suspicion']);
  }
  for (const ending of ['今天请说明。', '今天必须解释，我先听别人发言。']) {
    const { questions, answered } = askOnThirdDay('昨天投7号无依据，' + ending);
    assert.equal(questions[0].ballot.target, 7);
    assert.ok(answered.includes('ballot'));
  }
  for (const prefix of ['', '你第一天最怀疑谁？']) {
    assert.deepEqual(askOnThirdDay(prefix + '今天，最怀疑谁以及投谁？').answered, ['suspicion', 'plan']);
  }
  for (const text of ['你今天打算投谁？为什么？昨天最怀疑谁？', '昨天最怀疑谁？你今天打算投谁？为什么？']) {
    assert.deepEqual(askOnThirdDay(text).answered, ['plan', 'basis']);
  }
});

test('旧事描述不限定下一个独立提问的票种，单独前置的票种与轮次仍生效', () => {
  for (const story of ['竞选时已经发过言', '警下没有站边', '提过警徽归属']) {
    const { audit } = decide(prompted(twelve(), story + '，今天你最怀疑谁以及投谁？'));
    const q = audit.plan.questions.find(q => q.topics.includes('suspicion'));
    assert.ok(q?.topics.includes('plan'), story);
    assert.equal(q.timeRef.ballot, undefined);
    assert.ok(!audit.plan.continuity?.history);
  }
  for (const label of ['选警长时', '昨天警长竞选', '警徽票首轮']) {
    const view = twelve();
    view.events.unshift({ type: 'sheriffVote', seat: 2, target: 6, day: 1, round: 1 });
    const { audit } = decide(prompted(view, label + '，你投了谁？'));
    const q = audit.plan.questions.find(q => q.topics.includes('ballot'));
    assert.equal(q?.ballot?.target, 6, label);
    assert.equal(q.timeRef.ballot, 'sheriff', label);
  }
});

test('改变标点和重新点名不改变明确的日次，当前观点与当前实投分开定位', () => {
  for (const join of ['？', '，']) {
    for (const address of ['', '2号', '2号，']) {
      const vote = askOnThirdDay('你现在最怀疑谁' + join + '第一天，' + address + '你投了谁？');
      assert.equal(vote.questions.find(q => q.ballot)?.ballot.target, 8);
      assert.deepEqual(vote.answered.toSorted(), ['ballot', 'history', 'suspicion']);
      const opinion = askOnThirdDay('你今天投谁' + join + '第一天，' + address + '你最怀疑谁？');
      assert.equal(opinion.questions.find(q => q.topic === 'suspicion')?.timeRef.day, 1);
      assert.deepEqual(opinion.answered, ['plan']);
    }
  }
  for (const join of ['，', '以及']) {
    for (const day of ['今天', '第三天']) {
      const head = day + '，最怀疑谁' + join;
      const actual = askOnThirdDay(head + '投了谁？');
      const q = actual.questions.find(q => q.topics.includes('history'));
      assert.equal(q.timeRef.day, 3, head);
      assert.equal(q.ballot, undefined);
      assert.deepEqual(actual.answered, ['suspicion']);
      assert.deepEqual(askOnThirdDay(head + '投谁？').answered.toSorted(), ['plan', 'suspicion']);
    }
  }
});

test('陈述者与日期交换位置不改变前问，投票宾语与真正的时间补充仍在原窗口', () => {
  for (const sep of ['，', '？']) {
    for (const who of ['我', '他', '她', '别人']) {
      for (const action of ['投了8号', '验了5号', '最怀疑6号']) {
        for (const subject of [who + '昨天', '昨天' + who, '昨天，' + who, '第一晚' + who]) {
          const line = '你现在最怀疑谁' + sep + subject + action + '。';
          const { questions, answered } = askOnThirdDay(line);
          assert.deepEqual(questions.map(q => q.topics), [['suspicion']], line);
          assert.deepEqual(answered, ['suspicion'], line);
        }
      }
    }
  }
  const own = askOnThirdDay('你现在最怀疑谁？昨天你投了我吗？');
  assert.equal(own.questions.length, 2);
  assert.ok(own.answered.includes('suspicion'));
  assert.equal(own.questions.find(q => q.topics.includes('history')).timeRef.day, 2);
  const keep = askOnThirdDay('你对5号的查验怎么看，你自己什么身份？');
  assert.ok(keep.questions.some(q => q.topics.includes('identity')));
  assert.deepEqual(askOnThirdDay('你最怀疑谁？我说的是昨天。').answered, []);
});

function scopeTrial(phrase, board = twelve) {
  const view = board();
  const size = view.alive.length;
  view.day = 3;
  view.role = 'SEER';
  view.privateInfo.checks = [{ day: 1, seat: 3, wolf: false }, { day: 2, seat: 5, wolf: true }];
  if (board === twelve) view.events.unshift({ type: 'sheriffVote', seat: 2, day: 1, round: 1, target: 6 });
  view.events.push(...view.alive.map(seat =>
    ({ type: 'vote', seat, target: seat === size ? 3 : size, day: 2, round: 1 })),
    { type: 'death', day: 2, seat: size, cause: 'exile', round: 1 });
  view.alive.pop();
  const { audit } = decide(prompted(view, phrase));
  const sent = (audit.delivery.speech.answers ?? []).filter(a => a.delivered);
  const ballots = audit.plan.questions.filter(q =>
    sent.some(a => a.id === q.id && a.topic === 'ballot')).map(q => q.ballot.target);
  return { ballots: ballots.toSorted((a, b) => a - b), doubt: sent.some(a => a.topic === 'suspicion') };
}

test('判断和被追问的成因分开取人、取日次，查验不能证明对方猜的因果', () => {
  for (const board of [eight, twelve]) {
    for (const reason of ['昨天的投票', '第一晚的查验', '第一天3号的发言', '7号昨天投了4号']) {
      for (const join of ['', '，', '？']) {
        const line = '你现在怀疑5号' + join + '是因为' + reason + '吗？';
        const view = board();
        view.role = 'SEER';
        view.privateInfo.checks = [{ day: 2, seat: 5, wolf: true }];
        const { audit } = decide(prompted(view, line));
        const [q] = audit.plan.questions;
        assert.deepEqual(q?.about, [5], line);
        assert.deepEqual(q.topics, ['suspicion', 'basis'], line);
        assert.equal(audit.plan.questions.length, 1, line);
        assert.deepEqual(audit.delivery.speech.answers.filter(a => a.delivered).map(a => a.topic),
          ['suspicion'], line);
      }
    }
    assert.ok(!scopeTrial('你昨天怀疑5号是因为今天的投票吗？', board).doubt);
    assert.ok(!scopeTrial('昨天你最怀疑谁？是因为今天的发言吗？', board).doubt);
    assert.ok(!scopeTrial('你昨天怀疑5号是因为昨天的票吗？', board).doubt);
    assert.ok(scopeTrial('你现在是因为昨天的投票才怀疑5号吗？', board).doubt);
    assert.ok(!scopeTrial('你昨天是因为今天的发言才怀疑5号吗？', board).doubt);
  }
});

test('前问只接收时间补充，后问能否解析都不影响已成立的判断与实投', () => {
  for (const board of [eight, twelve]) {
    const target = board === eight ? 7 : 11;
    for (const join of ['，', '？']) {
      for (const other of ['昨天的发言你怎么看？', '第一天，评价一下这段逻辑？',
        '第一晚的情况你能解释一下吗？', '昨天那个笑话听懂了吗？', '昨天风向就变了。',
        '第一天，场上风向就变了。', '昨天，你听懂那个笑话了吗？']) {
        assert.ok(scopeTrial('你现在最怀疑谁' + join + other, board).doubt, other);
        assert.deepEqual(scopeTrial('你昨天投了谁' + join + other, board).ballots, [target], other);
      }
      for (const tail of ['我问的是昨天。', '说的是第一天。', '指的是第一晚。', '在首投前。']) {
        assert.ok(!scopeTrial('你最怀疑谁' + join + tail, board).doubt, tail);
      }
    }
  }
});

test('实投的日次、轮次和票种可以前后分别给出，各自冲突才拒答', () => {
  for (const board of [eight, twelve]) {
    const target = board === eight ? 7 : 11;
    for (const join of ['，', '？我说的是']) {
      for (const [head, rest] of [['昨天', '首投'], ['昨天', '第二天首轮'], ['首投', '昨天']]) {
        const line = '你' + head + '投了谁' + join + rest + '。';
        assert.deepEqual(scopeTrial(line, board).ballots, [target], line);
      }
      for (const [head, rest] of [['昨天首投', '复投'], ['昨天', '复投'], ['昨天', '第一天首投']]) {
        const line = '你' + head + '投了谁' + join + rest + '。';
        assert.deepEqual(scopeTrial(line, board).ballots, [], line);
      }
    }
  }
  for (const [phase, target] of [['警徽票', 6], ['放逐票', 12]]) {
    for (const [head, rest] of [['第一天', phase + '首投'], ['第一天' + phase, '首投'], ['首投', '第一天的' + phase]]) {
      assert.deepEqual(scopeTrial('你' + head + '投了谁？我说的是' + rest + '。').ballots, [target]);
    }
  }
  for (const tail of ['放逐票', '第三轮', '昨晚']) {
    assert.deepEqual(scopeTrial('你第一天警徽票投了谁？我说的是' + tail + '。').ballots, [], tail);
  }
});

test('票种阶段修饰的是投票，未给日次时仍按该票种核对', () => {
  for (const title of ['警长选举', '选警长', '竞选警长', '警长竞选']) {
    for (const moment of ['那次', '那会儿', '阶段', '的时候']) {
      const line = title + moment + '，你投了谁？';
      assert.deepEqual(scopeTrial(line).ballots, [6], line);
    }
  }
});

test('独立问句只继承听众，不继承前问的观点日次', () => {
  for (const question of ['警徽票投了谁？', '警长竞选时你投了谁？']) {
    const line = '你现在最怀疑谁？' + question;
    assert.deepEqual(scopeTrial(line), { ballots: [6], doubt: true }, line);
  }
  for (const [request, vote] of [['你为什么投了8号？', 8], ['昨天投7号无依据，今天必须解释。', 7]]) {
    const line = '你现在最怀疑谁？' + request;
    assert.deepEqual(scopeTrial(line, eight), { ballots: [vote], doubt: true }, line);
  }
});

test('陈述的主语与论点不限于投票和查验，不能给前问补日期', () => {
  for (const sentence of ['我第一天就不信他。', '他第一天就带节奏。', '第一天我站边5号。']) {
    for (const join of ['，', '？']) {
      const ask = q => scopeTrial(q + join + sentence, eight);
      assert.deepEqual(ask('你投了7号吗').ballots, [7], sentence);
      assert.deepEqual(ask('你昨天投了谁').ballots, [7], sentence);
      assert.ok(ask('你现在最怀疑谁').doubt, sentence);
    }
  }
});

test('独立陈述结束当前问题，下一分句明确询问同一听众仍能作答', () => {
  for (const statement of ['昨天我投了7号', '昨天5号投了7号', '他昨天站边5号']) {
    const tail = statement + '，你昨天投了谁？';
    assert.deepEqual(scopeTrial(tail, eight).ballots, [7], tail);
    assert.deepEqual(scopeTrial('你第一天投了谁？' + tail, eight).ballots, [7, 8], tail);
    assert.deepEqual(scopeTrial(statement + '，为什么？', eight).ballots, [], statement);
    assert.deepEqual(scopeTrial(statement + '，4号，你昨天投了谁？', eight).ballots, [], statement);
  }
});

test('日期、票种和轮次共同限定下一个投票动作，不改变前问观点', () => {
  for (const [kind, target] of [['警徽票', 6], ['放逐投票', 12]]) {
    for (const qualifier of ['昨天的' + kind, '第一天，' + kind, kind + '，昨天', '昨天' + kind + '首轮']) {
      for (const join of ['，', '？']) {
        for (const address of ['', '2号，']) {
          const view = twelve();
          view.role = 'SEER';
          view.privateInfo.checks = [{ day: 1, seat: 5, wolf: true }];
          view.events.unshift({ type: 'sheriffVote', seat: 2, target: 6, day: 1, round: 1 });
          const line = '你现在最怀疑谁' + join + qualifier + '，' + address + '你投了谁？';
          const { audit } = decide(prompted(view, line));
          assert.equal(audit.plan.questions.find(q => q.ballot)?.ballot.target, target, line);
          assert.deepEqual(audit.delivery.speech.answers.filter(a => a.delivered).map(a => a.topic).toSorted(),
            ['ballot', 'history', 'suspicion'], line);
        }
      }
    }
  }
});

test('投票宾语不确定也有自己的谓词，投票日次不能覆盖前一问的判断', () => {
  for (const separator of ['，', '？', '以及']) {
    for (const target of ['他', '5号或7号']) {
      const { questions, answered } = askOnThirdDay('你现在最怀疑谁' + separator + '昨天投了' + target + '吗？');
      const history = questions.find(q => q.topics.includes('history'));
      assert.ok(history?.timeRef.ambiguous);
      assert.equal(history.timeRef.day, 2);
      assert.equal(Object.hasOwn(history.timeRef, 'target'), false);
      assert.ok(answered.includes('suspicion'));
    }
  }
});
