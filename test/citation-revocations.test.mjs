import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const say = (text, seat = 1, extra = {}) => ({ type: 'speech', day: 1, round: 1, seat, text, ...extra });
const vote = (seat, target, round = 1) => ({ type: 'vote', day: 1, round, seat, target });
const view = (events, counts = standardEight, role = 'WITCH', selfSeat = 8) => ({
  counts, alive: seatsFor(counts), role, selfSeat, events, day: 1, round: 1, phase: 'day', sheriffSeat: null,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
  privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 6 }] } :
    role === 'GUARD' ? { guards: [{ day: 1, seat: 6 }] } : { checks: [] },
});
const shown = (events, counts = standardEight) => citationTable(readTable(view(events, counts)), counts);
const hit = say('我验8号是狼。');
const denial = say('8号不是我的查杀。');

function concealed(state, retained = true) {
  const { action, audit } = decide(state);
  assert.equal(audit.evidence.signals.some(s => s.kind === 'checkWolf' && s.target === state.selfSeat), retained);
  assert.equal(audit.plan.identity, undefined);
  assert.equal(audit.plan.potions, undefined);
  assert.equal(audit.plan.guards, undefined);
  assert.doesNotMatch(action.speech, /女巫|解药|救了|用药|守卫|守护|猎人|报我查杀|争票/);
  return audit;
}

test('同一席先后给同一目标报两种结果，任一顺序均停用，原始估值和预测不变', () => {
  const baseline = decide(view([hit])).audit;
  assert.equal(baseline.plan.identity, 'WITCH');
  for (const events of [
    [say('我报8号金水。我验8号是狼。')], [say('我验8号是狼。我报八号金水。')],
    [say('我给8号发金水。'), hit], [hit, say('我报8号是好人。')], [hit, denial],
    [hit, say('我没有说过我验8号是狼。')], [hit, say('我的查杀不是8号。')],
    [hit, say('我没有查验过８号。')], [hit, say('8号我没验过。')], [say('我验8号是狼。我没给8号发查杀。')],
  ]) {
    const audit = concealed(view(events));
    assert.deepEqual(audit.wolfProbabilities, baseline.wolfProbabilities);
    assert.deepEqual(audit.votePredictions, baseline.votePredictions);
    assert.deepEqual(audit.alternatives, baseline.alternatives);
    assert.deepEqual(audit.selected, baseline.selected);
  }
});

test('条件开头的时间词不算回指，转达的原话不能用于披露和改票指控', () => {
  for (const [counts, actor, self, role] of [[standardEight, 1, 8, 'WITCH'], [standardTwelve, 10, 12, 'GUARD']]) {
    const proof = text => shown([say(text, actor)], counts);
    for (const condition of ['这轮如果是平票的话，先看发言。', '这轮要是平票的话，我不改票。', '今天假如对方换票的话，我也会再问。']) {
      assert.deepEqual(proof('我是平民。我投3号。' + condition).claims, { [actor]: 'VILLAGER' }, condition);
      assert.deepEqual(proof('我投3号。' + condition).announced, { [actor]: 3 }, condition);
    }
    for (const tail of ['是2号留下的话，我仅代为传达。', '是2号告诉我的话，我不认同。', '是2号昨天强调的话，我再想想。']) {
      const text = '我是预言家。我验' + self + '号是狼。' + tail;
      concealed(view([say(text, actor)], counts, role, self));
      const state = { ...view([say('我投3号。' + tail, actor), vote(actor, 4)], counts, role, self), day: 2 };
      const table = citationTable(readTable(state), counts);
      assert.equal(table.ballots[0].promised, null, tail);
    }
  }
});

test('没有说话人和回指的条件从句不撤回前一句身份，明确引语仍限制公开依据', () => {
  for (const [counts, seat] of [[standardEight, 1], [standardTwelve, 11]]) {
    const claims = tail => shown([say('我是平民。' + tail, seat)], counts).claims;
    for (const tail of ['是当选的话，先看票型。', '是算站边的话，我会问清理由。', '是直接放逐的话，先听他说明。']) {
      assert.deepEqual(claims(tail), { [seat]: 'VILLAGER' }, tail);
    }
    for (const tail of ['是2号说的话，再听一次。', '是他的话，你听清楚。', '是另一个人的话，听仔细。', '这是上一位的话。']) {
      assert.deepEqual(claims(tail), {}, tail);
    }
  }
});

test('十二人警上的查杀在白天否认后不能触发守卫和猎人披露，保留其他席位和目标', () => {
  const first = say('我验十一号是狼。我验9号是好人。', 1, { sheriff: true });
  const events = [first, say('我验11号是好人。', 2), say('１１号不是我的查杀。')];
  for (const role of ['GUARD', 'HUNTER']) {
    const before = decide(view([first], standardTwelve, role, 11));
    assert.equal(before.audit.plan.identity, role);
    concealed(view(events, standardTwelve, role, 11));
  }
  const table = readTable(view(events, standardTwelve, 'GUARD', 11));
  const original = structuredClone(table);
  const proof = citationTable(table, standardTwelve);
  assert.deepEqual(proof.signals.map(s => [s.actor, s.target, s.kind]), [[1, 9, 'checkGood'], [2, 11, 'checkGood']]);
  assert.deepEqual(table, original);
});

test('否认和撤回限定本人、主张及目标，转述、假设、问句不改变查杀', () => {
  for (const text of ['2号说：“8号不是我的查杀。”', '2号说我报8号金水。', '如果8号不是我的查杀，你信吗？',
    '8号不是我的查杀？', '我验8号是好人吗？', '我没有撤回对8号的查杀。', '我收回刚才投8号的承诺。',
    '我撤回对8号的质疑。', '我撤回对7号的查杀。', '我撤回对8号的金水。', '8号不是我的金水。', '8号不是他的查杀。']) {
    const proof = shown([hit, say(text)]);
    assert.equal(proof.signals[0]?.kind, 'checkWolf', text);
  }
  for (const other of [say(denial.text, 2), { ...denial, private: true }, { ...denial, day: 2 }]) {
    assert.equal(shown([hit, other]).signals[0]?.kind, 'checkWolf');
  }
  const proof = shown([say('我是预言家。我投3号。我验8号是狼。我验7号金水。'), denial]);
  assert.deepEqual(proof.claims, { 1: 'SEER' });
  assert.deepEqual(proof.announced, { 1: 3 });
  assert.deepEqual(proof.signals.map(s => s.target), [3, 7]);
  const one = shown([say('我是预言家。我验8号是狼。我投3号。刚才那句作废。')]);
  assert.deepEqual(one.claims, { 1: 'SEER' });
  assert.deepEqual(one.announced, {});
  assert.deepEqual(one.signals.map(s => s.target), [8]);
});

test('紧跟点名撤回的口误说明不能扩大到别席、其他结果或身份', () => {
  const lead = '我是预言家。首夜我验8号查杀。第2夜我验7号金水。';
  for (const [object, targets] of [['8号查杀', [7]], ['7号金水', [8]], ['4号查杀', [8, 7]], ['8号金水', [8, 7]]]) {
    for (const tail of ['我口误了。', '我说错了。']) {
      const text = lead + '刚才我说' + object + '的话收回，' + tail;
      const raw = readTable({ ...view([say(text, 1, { day: 2 })]), day: 2 });
      const proof = citationTable(raw);
      assert.deepEqual(proof.claims, { 1: 'SEER' }, text);
      assert.deepEqual(proof.signals.map(s => s.target), targets, text);
    }
  }
});

test('同段先后顺序决定是否重报，不把只用于排除矛盾的说法升级为可引来源', () => {
  assert.equal(shown([hit, denial, say('我报8号查杀。')]).signals.length, 0);
  assert.equal(shown([hit, denial, say('我验8号查杀。')]).signals[0].eventIndex, 2);
  for (const text of ['8号不是我的查杀。我验8号是狼。', '我撤回对8号的查杀。我验8号是狼。',
    '我报8号金水。我撤回对8号的报验。我验8号是狼。']) {
    const result = decide(view([say(text)]));
    assert.equal(result.audit.plan.identity, 'WITCH', text);
    assert.match(result.action.speech, /解药救了6号/);
  }
  const events = [hit, denial, say('我验8号查杀。')];
  const raw = readTable(view(events), ({ text }) =>
    text === hit.text ? [{ kind: 'wolf', target: 8, score: 1, anchor: [2, 3] }] : []);
  assert.equal(raw.confirmed.signals[0].eventIndex, 0);
  assert.deepEqual(citationTable(raw.confirmed).signals, []);
});

const pledge = say('我投3号。');
const endings = ['我收回刚才投3号的承诺。', '我没有说要投3号。', '我改投2号了。',
  '我刚才投三号的承诺作废。', '我现在改投了2号。'];

test('撤回、否认和未确认的改投都停用旧方向，不自动批准新目标，次日仅核对实投', () => {
  const order = [8, 1, 2, 3, 4, 5, 6];
  for (const tail of endings) {
    for (const speeches of [[say(pledge.text + tail)], [pledge, say(tail)]]) {
      const active = shown(speeches);
      assert.deepEqual(active.announced, {}, tail);
      assert.deepEqual(active.tentative, {}, tail);
      assert.deepEqual(active.signals, [], tail);
      const events = [...speeches, ...[2, 7, 7, 7, 7, 3, 3, 7].map((target, i) => vote(i + 1, target)),
        { type: 'death', seat: 7, day: 1, cause: 'exile' }];
      const state = { ...view(events, standardEight, 'VILLAGER'), day: 2, alive: order,
        speaking: { order, spoken: [], pending: order, complete: true, source: 'board', channel: 'day', day: 2, round: 1 } };
      for (const input of [state, { ...state, options: [{ actionType: 'DAY_VOTE', targets: [1] }], limits: { voteReason: 180 } }]) {
        const { action, audit } = decide(input);
        assert.equal(audit.evidence.ballots[0].promised, 3, tail);
        assert.equal(audit.plan.point.kind, 'ballot', tail);
        assert.equal(audit.plan.point.to, 2);
        assert.notEqual(audit.plan.outreach?.inquiry?.kind, 'switch');
        assert.doesNotMatch(action.speech ?? action.voteReason, /说投3号|改投|改票|表态和实投|争票/);
      }
    }
  }
});

test('其他对象、条件、转述、否认撤回和警选不影响放逐，新承诺按先后核对', () => {
  for (const tail of ['我收回刚才投5号的承诺。', '我没有说要投5号。', '2号说我改投2号了。',
    '如果我收回刚才投3号的承诺，你会改票吗？', '我没有收回刚才投3号的承诺。', '我没有说过我撤回投3号的承诺。',
    '我要是撤回投3号的承诺，你信吗？', '3号已经收回他投3号的承诺。', '我说你撤回投3号的承诺。',
    '我改投2号了？', '我没说2号要投3号。', '你改投2号了。', '我没说我改投2号了。',
    ...endings.map(text => '警徽票，' + text)]) {
    assert.deepEqual(shown([pledge, say(tail)], standardTwelve).announced, { 1: 3 }, tail);
  }
  for (const end of endings) {
    const renewed = shown([say(pledge.text + end + '我投3号。')]);
    assert.deepEqual(renewed.announced, { 1: 3 });
    assert.equal(renewed.voteRevisions[1], undefined);
    assert.deepEqual(shown([pledge, say(end), say('我改投5号。')]).announced, { 1: 5 });
  }
});

test('警选与放逐、复投分开，实投后的否认不重写承诺和下标', () => {
  const events = [pledge, say('我没有说要投3号。', 1, { sheriff: true }),
    { ...vote(1, 11), type: 'sheriffVote' }, vote(1, 2), say('我收回刚才投3号的承诺。'),
    say('我投3号。', 1, { round: 2 }), say('我改投2号了。', 1, { round: 2 }), vote(1, 2, 2)];
  const raw = readTable({ counts: standardTwelve, events, day: 2 });
  const original = structuredClone(raw);
  const proof = citationTable(raw, standardTwelve);
  assert.deepEqual(proof.ballots.map(b => [b.promised, b.promiseEventIndex, b.target]), [[3, 0, 2], [null, undefined, 2]]);
  assert.deepEqual(proof.sheriffBallots, raw.sheriffBallots);
  assert.deepEqual(proof.cast, raw.cast);
  assert.deepEqual(raw, original);
});

test('撤回限定报验对象，夜次和票轮不能被错当成席号', () => {
  for (const counts of [standardEight, standardTwelve]) {
    for (const text of ['我撤回第1晚对8号的查杀。', '我第2夜对８号的查杀作废。',
      '我撤回第1晚的查杀。', '我撤回对7号和8号的查杀。', '我收回第2夜验8的查杀。']) {
      concealed(view([hit, say(text)], counts));
    }
    for (const n of [1, 2, 5, 7, 8]) {
      const tail = say('我撤回第' + n + '晚对7号的查杀。');
      assert.deepEqual(shown([hit, say('我验7号是狼。'), tail], counts).signals.map(s => s.target), [8]);
    }
    const inv = shown([say('我投8号。'), say('我撤回第1轮投8号的承诺。')], counts);
    assert.deepEqual(inv.announced, {});
  }
  const events = [say('我验11号是狼。', 2), say('我撤回第1晚对十一号的查杀。', 2)];
  concealed(view(events, standardTwelve, 'GUARD', 11));
});

test('两种板型只有当事人的直接声明与报验可以触发亮身份，保留原始识别', () => {
  for (const [counts, self, role, name] of [[standardEight, 8, 'WITCH', '女巫'], [standardTwelve, 11, 'GUARD', '守卫']]) {
    const claim = '我是' + name;
    const check = '我验' + self + '号是狼';
    const frame = s => '我要是说，' + s + '，你会信吗？';
    for (const text of [frame(claim), '我如果说，' + check + '，你投谁？', '我没说过：' + claim + '。',
      '我没有说过：【身份声明】' + claim + '。', check + '。昨晚我没验过' + self + '号。',
      check + '。我第1晚没有查验过' + self + '号。']) {
      const state = view([say(text)], counts, role, self);
      const table = readTable(state);
      const original = structuredClone(table);
      const shown = citationTable(table, counts);
      assert.deepEqual(shown.claims, {}, text);
      assert.deepEqual(shown.signals, [], text);
      assert.deepEqual(table, original);
      const { action, audit } = decide(state);
      assert.equal(audit.plan.identity, undefined, text);
      assert.doesNotMatch(action.speech, /女巫|守卫|救了|守护|解药|报我查杀|对跳/, text);
    }
    for (const report of [check, claim]) {
      const conditional = say(frame(report));
      const raw = readTable(view([conditional], counts, role, self));
      if (report === claim) assert.equal(raw.claims[1], role);
      else assert.equal(raw.signals[0].kind, 'checkWolf');
      const { audit } = decide(view([say(frame(report) + report + '。')], counts, role, self));
      assert.equal(audit.plan.identity, role);
    }
    const filtered = readTable(view([say(frame(claim))], counts, role, self), () => []);
    assert.equal(filtered.confirmed.claims[1], role);
    assert.deepEqual(citationTable(filtered.confirmed, counts).claims, {});
  }
});

test('同一事件有条件与无条件主张共存，引用按主张匹配，不从假设反推实投失约', () => {
  const cases = [
    ['我要是说，我怀疑5号，你会信吗？我投2号。', 'vote', 2],
    ['我如果说，我投5号，你呢？我怀疑2号。', 'suspect', 2],
    ['我如果说，我验5号是狼，你呢？我验2号是狼。', 'checkWolf', 2],
  ];
  for (const [text, kind, target] of cases) {
    const proof = shown([say(text)]);
    assert.deepEqual(proof.signals.map(s => [s.kind, s.target]), [[kind, target]], text);
  }
  const events = [say('我如果说，我投5号，你呢？')];
  const proof = shown(events);
  assert.deepEqual(proof.announced, {});
  assert.ok(!proof.statements.some(s => s.kind === 'vote' && s.mode === 'direct'));
  const cast = citationTable(readTable({ ...view([...events, vote(1, 2)]), day: 2 }), standardEight);
  assert.equal(cast.ballots[0].promised, null);
  assert.equal(cast.ballots[0].target, 2);
});

test('明确否认本人的引语收回同一主张，假设、转述和其他对象的引语不收回', () => {
  for (const text of ['我没有说过：“我验8号是狼。”', '我没说过：我验8号是狼。',
    '我没有说过「我验8号查杀」', '我从未讲过，我验8号是狼。']) {
    const proof = shown([hit, say(text)]);
    assert.deepEqual(proof.signals, [], text);
  }
  for (const text of ['我没说过：2号说“我验8号是狼”。', '我没说过“我验7号是狼”。',
    '我没说过“我验8号是好人”。', '如果我没说过“我验8号是狼”，你怎么想？',
    '2号说：“我没说过‘我验8号是狼’。”', '我没说过。你听错了。']) {
    assert.equal(shown([hit, say(text)]).signals[0]?.target, 8, text);
  }
  assert.deepEqual(shown([say('我是女巫。'), say('我没说过：“我是女巫。”')]).claims, {});
  assert.deepEqual(shown([say('我投3号。'), say('我没说过“我投3号”。')]).announced, {});
  assert.deepEqual(shown([hit, say('我没有说过“我验8号是狼”。我验8号是好人。')])
    .signals.map(s => s.kind), ['checkGood']);
});

for (const { counts, role, selfSeat, name } of [
  { counts: standardEight, role: 'WITCH', selfSeat: 8, name: '女巫' },
  { counts: standardTwelve, role: 'GUARD', selfSeat: 12, name: '守卫' },
]) {
  const check = '我验' + selfSeat + '号是狼';
  const claim = '我是' + name;
  const run = text => decide(view([say(text)], counts, role, selfSeat));

  test(name + '的身份和技能不会因前置设例或后置引文而公开', () => {
    for (const shape of [
      line => '假定我是预言家，' + line + '。',
      line => '我做个假设：' + line + '。',
      line => '这只是一个例子，' + line + '。',
      line => '我只是打个比方，' + line + '。',
      line => '我先听。只是假设，' + line + '。',
      line => '我举个例子，' + line + '。',
      line => '比如说：\n' + line + '。',
      line => '我从来没说，' + line + '。',
      line => line + '。这是2号的原话。',
      line => line + '。这是2号的原话',
      line => line + '。这不是我说的。',
      line => line + '。你信吗？以上是2号的原话。',
      line => line + '。这是2号的原话，我不认同。',
      line => '假定“我是预言家”，' + line + '。',
      line => '有人这样说：【身份声明】我是预言家。【查验结果】' + line + '。',
      line => '假如我是预言家，我是预言家。' + line + '。',
      line => line + '，以上都是2号说的。',
      line => line + '。刚才只是在复述2号的发言。',
      line => line + '。这只是个假设。',
      line => '【身份声明】我是预言家。【查验结果】' + line + '。【当前判断】以上是2号的原话。',
    ]) {
      for (const statement of [claim, '我是预言家，' + check]) {
        const text = shape(statement);
        const { action, audit } = run(text);
        assert.equal(audit.plan.identity, undefined, text);
        assert.doesNotMatch(action.speech, /女巫|救了|解药|守卫|守护|报我查杀|对跳/, text);
      }
    }
    // 只管公开引用，保留理解层读到的候选和原始输入。
    const result = run('假定我是预言家，' + check + '。');
    assert.ok(result.audit.evidence.signals.some(s => s.kind === 'checkWolf' && s.target === selfSeat));
    const events = [say('假定我是预言家，' + check + '。')];
    const original = readTable(view(events, counts, role, selfSeat));
    const snapshot = structuredClone(original);
    citationTable(original, counts);
    assert.deepEqual(original, snapshot);
  });

  test(name + '核对后续撤回，归属存疑不能让已失效的查杀重新生效', () => {
    const hit = check + '。';
    const withdraw = '我撤回对' + selfSeat + '号的查杀。';
    // 明确点名的撤回同时使报验退出估值。否认引语只收紧公开举证。
    for (const [ending, retained] of [
      ['我澄清：' + withdraw, false], ['别做假设。' + withdraw, false],
      ['刚才只是个假设。' + withdraw, false], ['我强调：我从没说过“' + hit + '”', true],
    ]) {
      concealed(view([say(hit), say(ending)], counts, role, selfSeat), retained);
      concealed(view([say(hit + ending)], counts, role, selfSeat), retained);
    }
    const revised = run(hit + '我更正：我验' + selfSeat + '号是好人。');
    assert.deepEqual(revised.audit.evidence.signals.map(s => s.kind), ['checkGood']);
    assert.equal(revised.audit.plan.identity, undefined);
    assert.doesNotMatch(revised.action.speech, /女巫|守卫|查杀|用药|守护/);
    for (const quote of ['2号说：“' + withdraw + '”', '假设' + withdraw + '你信吗？']) {
      assert.equal(decide(view([say(hit), say(quote)], counts, role, selfSeat)).audit.plan.identity, role);
    }
  });

  test(name + '核对独立引文的边界、本人确认和被否定的设例', () => {
    const direct = '我是预言家。' + check + '。';
    for (const text of [
      direct + '2号说：“我投3号。”这是2号的原话。',
      direct + '请评价2号的发言：「我投3号」。刚才是2号的原话。',
      direct + '这就是我说的原话。',
      direct + '这是我刚才的原话。',
      direct + '这段是我本人讲的。',
      '不做假设。' + direct,
      '我不是在举例，' + direct,
      '这不是假设。' + direct,
    ]) assert.equal(run(text).audit.plan.identity, role, text);
    for (const text of [
      direct + '这不是我说的原话。',
      direct + '这是我转述2号的原话。',
      direct + '这是我刚才模拟他说的话。',
      '不做假设。比如说，' + direct,
      '假设2号说：“我是平民”，' + check + '。',
    ]) assert.equal(run(text).audit.plan.identity, undefined, text);
    assert.deepEqual(shown([say('不做假设。我投3号。')], counts).announced, { 1: 3 });
  });

  test(name + '先核对引语施事者和设例对象，讨论别人的假设不取消自己的报验', () => {
    const direct = '我是预言家。' + check + '。';
    for (const lead of ['我这样说：', '我对2号这样说：', '本人跟2号这么讲：', '我会这么说：',
      '2号的假设有问题。', '我不赞同2号的假设。', '他的例子没道理。', '关于3号的推演，我持保留意见。']) {
      assert.equal(run(lead + direct).audit.plan.identity, role, lead);
    }
    for (const lead of ['他这样说：', '2号对我这么说：', '如果我这样说：', '2号的假设是：']) {
      assert.equal(run(lead + direct).audit.plan.identity, undefined, lead);
    }
  });

  test(name + '按说话人和陈述边界恢复直接表态', () => {
    const direct = '我是预言家，' + check + '。';
    for (const line of [direct, '我对2号说：' + direct, direct + '这是我说的。', '我明确声明：' + direct,
      '2号的假设不成立。' + direct, '1号发言：' + direct, '假定我是平民，你信吗？' + direct,
      '比如说：“我投5号。”至于我，' + direct, '他原话是：“我不投5号。”' + direct, '我是平民。这是2号的原话。' + direct,
      '我报' + selfSeat + '号查验：' + check + '。']) {
      assert.equal(run(line).audit.plan.identity, role, line);
    }
  });
}

test('后置来源同时约束引文中的身份、放逐票、立场和改票指控', () => {
  const source = say('我是预言家。我投3号，我怀疑5号。以上是2号的原话。');
  const proof = citationTable(readTable({ ...view([source, vote(1, 4)]), day: 2 }), standardEight);
  assert.deepEqual(proof.claims, {});
  assert.deepEqual(proof.signals, []);
  assert.equal(proof.ballots[0].promised, null);
  const own = shown([say('我是预言家。这是2号的原话。我投3号，我怀疑5号。')]);
  assert.deepEqual(own.announced, { 1: 3 });
  assert.deepEqual(own.signals.map(s => s.kind), ['suspect']);
  assert.ok(own.statements.some(s => s.kind === 'vote' && s.mode === 'direct' && s.target === 3));
});

test('来源的肯否按实际发言人判断，不能把否定他人来源当作本人撤回', () => {
  for (const [counts, actor, self, role] of [[standardEight, 1, 8, 'WITCH'], [standardTwelve, 10, 12, 'GUARD']]) {
    const claim = '我是预言家。我验' + self + '号是狼。';
    const vote = '我投3号。';
    const speaker = text => say(text, actor);
    for (const [owner, personal] of [['我', true], ['本人', true], [actor + '号', true], ['2号', false], ['他', false]]) {
      for (const [copula, positive] of [['是', true], ['不是', false], ['并非', false]]) {
        for (const predicate of ['的原话', '刚才说的', '对4号讲的']) {
          const tail = '这' + copula + owner + predicate + '。';
          const keep = personal === positive;
          assert.deepEqual(shown([speaker(vote + tail)], counts).announced, keep ? { [actor]: 3 } : {}, tail);
          const proof = shown([speaker(claim + tail)], counts);
          assert.deepEqual(proof.claims, keep ? { [actor]: 'SEER' } : {}, tail);
          assert.deepEqual(proof.signals.map(s => s.target), keep ? [self] : [], tail);
        }
      }
    }
    for (const tail of ['这不是2号的原话，是我自己的查验结果。', '这是我本人对2号说的话。',
      '这不是在复述2号的原话。', '这句话和2号的原话不一样。', '这是2号的原话吗', '这是2号的原话？']) {
      const { audit } = decide(view([speaker(claim + tail)], counts, role, self));
      assert.equal(audit.plan.identity, role, tail);
    }
    for (const tail of ['这不是我说的。', '这是我本人在复述2号的原话。', '这不是2号的原话，是4号说的。',
      '这是我的假设。', '这只是2号的假设。', '我刚才说的是2号的原话。', '以上原话来自2号。']) {
      concealed(view([speaker(claim + tail)], counts, role, self));
    }
  }
});

test('后置说明只作用在对应的引语或句子，对前面的本人陈述没有追溯力', () => {
  for (const tail of ['“我投3号。”这是2号的原话。', '2号说：我投3号。这是2号的原话。',
    '我投3号。刚才那句是2号说的。', '他这样说：我是预言家。我投3号。以上是2号的原话。']) {
    const proof = shown([say(hit.text + tail)]);
    assert.deepEqual(proof.signals.map(s => [s.kind, s.target]), [['checkWolf', 8]], tail);
    assert.deepEqual(proof.announced, {}, tail);
  }
  for (const lead of ['2号说：', '他这样说：', '这段是2号的原话：', '我在复述2号之前的发言，',
    '我先听。这只是个假设，', '我先听。这只是一个例子，']) {
    concealed(view([say(lead + '我是预言家。' + hit.text)]));
  }
  for (const tail of ['这是我说的。以上是2号的原话。', '你信吗？刚才那句是2号说的。']) {
    concealed(view([say(hit.text + tail)]));
  }
});

test('多句回指、来源更正和带修饰语的引述覆盖整份报验，换话题时停止', () => {
  for (const [counts, actor, self, role] of [[standardEight, 1, 8, 'WITCH'], [standardTwelve, 10, 12, 'GUARD']]) {
    const report = '我是预言家。我验' + self + '号是狼。';
    const contrast = '这不是2号的原话，';
    const check = text => shown([say(text, actor)], counts);
    for (const text of [
      ...['这两句都是2号的原话。', '这两句话不是我说的。', '这其实是2号的原话。', '以上几句话全是别人的原话。',
        '前２句是2号说的。', '这只是一段原话。', '这是2号的原话而已。', '这只是2号的假设而已。',
        '我只是在转述别人。', '我只是打个比方。',
        ...['3号说的。', '原话来自3号。', '原话是3号说的。', '原话来自另一位玩家。'].map(t => contrast + t)].map(t => report + t),
      ...['据2号刚才说：', '听2号刚才说，', '据他昨天讲：'].map(t => t + report),
    ]) {
      const proof = check(text);
      assert.deepEqual(proof.claims, {}, text);
      assert.deepEqual(proof.signals, [], text);
      concealed(view([say(text, actor)], counts, role, self));
    }
    for (const tail of ['这两句话都不是2号的原话。', '这其实是我说的。', '这两句话是2号的原话吗？',
      '这两句话与2号的原话不同。', '这和2号的原话不是一回事。', contrast + '我自己说的。', contrast + '我投3号。']) {
      const proof = check(report + tail);
      assert.equal(proof.claims[actor], 'SEER', tail);
      assert.ok(proof.signals.some(s => s.kind === 'checkWolf' && s.target === self), tail);
    }
    assert.deepEqual(check(report + contrast + '我投3号。').announced, { [actor]: 3 });
  }
});

test('本人强调真实性不会改变原话归属，有转折或时间前缀也能明确回到本人话题', () => {
  for (const [counts, actor, self] of [[standardEight, 1, 8], [standardTwelve, 10, 12]]) {
    const report = '我是预言家。我验' + self + '号是狼。我投3号。';
    const verify = text => {
      const proof = shown([say(text, actor)], counts);
      assert.deepEqual(proof.claims, { [actor]: 'SEER' }, text);
      assert.ok(proof.signals.some(s => s.kind === 'checkWolf' && s.target === self), text);
      assert.deepEqual(proof.announced, { [actor]: 3 }, text);
    };
    for (const tail of ['这是实话。', '这是我的真心话。', '这就是大实话。', '这是我自己的判断。']) verify(report + tail);
    for (const reset of ['现在轮到我', '不过至于我', '但这轮回到我本人']) {
      verify('比如说：“我投5号。”' + reset + '，' + report);
    }
  }
});

test('同段明确撤销点名报验只停用同一席同方向引用，不能据此亮身份', () => {
  const claim = '我是预言家。首夜我验8号查杀。第2夜我验7号金水。';
  for (const tail of ['我撤销对8号的查杀。', '我撤销给7号的金水。', '我撤销对8号的金水。',
    '若我撤销对8号的查杀。', '我撤销对8号的查杀？', '我没撤销对8号的查杀。', '3号说我撤销对8号的查杀。',
    '我撤销对8号的查杀，如果他能解释。', '请重复，我撤销对8号的查杀。',
    '3号说。我撤销对8号的查杀。', '请跟我念。我撤销对8号的查杀。']) {
    const first = tail === '我撤销对8号的查杀。', second = tail === '我撤销给7号的金水。';
    const events = [say(claim + tail, 1, { day: 2 })];
    const state = { ...view(events), day: 2 };
    const raw = readTable(state);
    assert.deepEqual(raw.signals.map(s => s.target), [8, 7], tail);
    const proof = citationTable(raw);
    if (first) concealed(state);
    assert.deepEqual(proof.signals.map(s => s.target), first ? [7] : second ? [8] : [8, 7], tail);
    assert.equal(proof.claims[events[0].seat], 'SEER', tail);
  }
});
