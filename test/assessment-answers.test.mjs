import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, createDecider, versions } from '../core/engine.mjs';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { planSpeech } from '../core/plans.mjs';
import { interpret } from '../core/language.mjs';

const talk = (seat, text, day = 2) => ({ type: 'speech', day, round: 1, seat, text });
const vote = (seat, target) => ({ type: 'vote', day: 1, round: 1, seat, target });
const state = (events, extra = {}, counts = standardEight) => ({
  day: 2, phase: 'day', round: 1, alive: seatsFor(counts), selfSeat: 3, counts,
  sheriffSeat: null, role: 'WITCH', privateInfo: { potions: [{ day: 1, kind: 'save', seat: 6 }] },
  limits: { speech: 210 }, options: [{ actionType: 'DAY_SPEAK', targets: [] }], events, ...extra,
});
const ask = (text, actor = 2) => talk(actor, '3号，' + text);
const replies = result => result.audit.delivery.speech.answers ?? [];
const answer = result => replies(result).filter(q => q.topic === 'assessment');
const check = talk(5, '我验7号是狼。');
const counter = talk(4, '我验7号是好人。');
const query = ask('你怎么看5号报7号查杀？为什么？');

for (const [title, counts] of [['八人', standardEight], ['十二人', standardTwelve]]) {
  test(title + '评价报验时核对具体争点，引用的是双方原话，提问不能成为证据', () => {
    const hidden = { ...talk(8, '我验7号是狼。'), private: true };
    const events = [hidden, check, counter, query];
    const result = decide(state(events, {}, counts));
    const { action, audit } = result;
    assert.match(action.speech, /回应2号.*5号报7号查杀.*4号.*金水/);
    assert.doesNotMatch(action.speech, /女巫|用药|救了|肯定是狼|一定是狼|8号报/);
    assert.equal((action.speech.match(/5号报7号查杀/g) ?? []).length, 1);
    assert.deepEqual(audit.plan.assessments[0].eventIndices.toSorted(), [1, 2]);
    assert.deepEqual(replies(result).map(r => [r.topic, r.delivered]), [['assessment', true], ['basis', true]]);
    const rest = interpret([talk(3, action.speech)], seatsFor(counts).length);
    assert.ok(!rest.statements.some(s => s.mode === 'direct' && ['checkWolf', 'checkGood'].includes(s.kind)));
  });

  test(title + '问某次报验不换成别人的报验、别的目标、过时或私有内容', () => {
    for (const events of [[], [counter], [talk(5, '我验6号是狼。')], [talk(5, '我验7号是好人。')],
      [{ ...check, day: 3 }], [{ ...check, public: false }], [talk(5, '假设我验7号是狼，你信吗？')],
      [talk(5, '4号说：“我验7号是狼。”')], [talk(5, '我验7号是狼。我验7号是好人。')],
      [talk(5, '我验7号是狼。刚才说错了。')], [check, talk(5, '我撤回身份声明。')]]) {
      const result = decide(state([...events, query], {}, counts));
      assert.equal(answer(result).length, 1);
      assert.ok(replies(result).every(x => !x.delivered && x.reason === 'not-approved'));
      assert.doesNotMatch(result.action.speech, /回应2号|女巫|用药|救了/);
    }
  });
}

test('同段撤回后重新报验，问及原说法只承认最后获准的版本', () => {
  for (const counts of [standardEight, standardTwelve]) {
    const change = talk(5, '我验7号是狼。我撤回对7号的查杀。我验7号是好人。');
    for (const prompt of ['你怎么看5号？', '你怎么看5号报7号金水？']) {
      const result = decide(state([change, ask(prompt)], {}, counts));
      assert.match(result.action.speech, /5号报7号金水/);
      assert.doesNotMatch(result.action.speech, /5号报7号查杀/);
      assert.equal(answer(result)[0].delivered, true);
    }
    const old = decide(state([change, query], {}, counts));
    assert.equal(answer(old)[0].delivered, false);
  }
});

test('未获准公开任何查验时可以明确拒答，但不算披露了某夜或某人的结果', () => {
  for (const counts of [standardEight, standardTwelve]) {
    for (const role of ['WITCH', 'VILLAGER', 'SEER']) {
      const events = [ask('你第2晚验了谁？'), ask('你昨晚验了7号吗？', 1)];
      const item = decide(state(events, { role, privateInfo: { checks: [] } }, counts));
      assert.equal(replies(item).length, 2);
      assert.ok(replies(item).every(r => r.topic === 'checks' && r.delivered && r.withheld));
      assert.match(item.action.speech, /没有可(?:以公开|报告)的查验结果/);
      assert.doesNotMatch(item.action.speech, /(狼|金水|查杀|女巫|解药|救了)/);
      assert.equal(item.audit.plan.report, undefined);
    }
  }
});

for (const [label, counts] of [['八人', standardEight], ['十二人', standardTwelve]]) {
  const seer = { role: 'SEER', privateInfo: { checks: [
    { day: 1, seat: 7, wolf: true }, { day: 2, seat: 5, wolf: false }] } };
  test(label + '省略夜次不算回答某一晚，查验结果也不冒充选验理由', () => {
    const events = [ask('你第2晚验了谁？'), ask('你为什么验了7号？', 1), ask('你第1晚验了5号吗？', 8)];
    const observed = new Set();
    for (const speech of [11, 15, 18, 19, 20, 22, 24, 30, 38, 43, 55, 220]) {
      const item = decide(state(events, { ...seer, limits: { speech } }, counts));
      const text = item.action.speech;
      const by = (actor, topic) => replies(item).find(a => a.actor === actor && a.topic === topic);
      const second = /第2晚验5号(?:是好人|金水)/.test(text);
      assert.equal(by(2, 'checks').delivered, second, text);
      assert.equal(by(8, 'checks').delivered, false, text);
      assert.equal(by(1, 'basis').delivered, false, text);
      assert.equal(by(1, 'checks').delivered, true, text);
      if (!second) assert.doesNotMatch(text, /回应(?:1号、)?2号/);
      observed.add(second);
    }
    assert.equal(observed.size, 2);
  });

  test(label + '多席围绕同一目标冲突时归并举证，短反驳不冒记所有子问', () => {
    const own = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 7, wolf: true }] } };
    const topics = ['你为什么怀疑4号？', '你怎么看5号？', '你怎么看4号？',
      '你为什么怀疑5号？', '你怎么看6号？', '你为什么怀疑6号？'];
    const observed = new Set();
    for (const order of [topics, topics.toReversed()]) {
      const events = [counter, check, talk(6, '我验7号是狼。'), ask(order.join(''))];
      for (const speech of [11, 30, 40, 55, 63, 75, 80, 85, 95, 110, 150, 180, 210]) {
        const item = decide(state(events, { ...own, limits: { speech } }, counts));
        const text = item.action.speech;
        assert.ok((text.match(/4号报7号金水/g) ?? []).length <= 1, text);
        const full = text.includes('4号、5号、6号认作狼');
        if (full) {
          assert.match(text, /5号报7号查杀.*6号报7号查杀.*4号报7号金水/);
          assert.match(text, /4号的说法与我的查验冲突/);
        } else assert.doesNotMatch(text, /回应2号/);
        assert.equal(replies(item).length, 9);
        assert.ok(replies(item).every(a => a.delivered === full), text);
        observed.add(full ? 'full' : text.includes('4号报7号金水') ? 'short' : 'absent');
      }
    }
    assert.equal(observed.size, 3);
  });

  test(label + '针对报验人的质疑明确指向本人，改票条件依赖同一份判断依据', () => {
    const events = [check, ask('你为什么怀疑5号？你最怀疑谁？为什么？')];
    for (const speech of [15, 23, 37, 52, 180]) {
      const item = decide(state(events, { limits: { speech } }, counts));
      const text = item.action.speech;
      assert.ok(item.audit.plan.dependsOn.改票条件.includes('判断依据'));
      if (/报验有误|撤回/.test(text)) assert.match(text, /5号报7号查杀/);
      if (text.includes('据此判')) assert.match(text, /据此判5号是狼/);
      const question = item.audit.plan.questions.find(q => q.about?.includes(5));
      const covered = /把5号认作狼|判5号是狼/.test(text);
      assert.ok(replies(item).filter(a => a.id === question.id).every(a => a.delivered === covered), text);
    }
  });
}

test('两段公开发言里有两对矛盾报验，问到哪个目标就答哪一个', () => {
  const events = [talk(5, '我验7号是狼。我验8号是狼。'), talk(4, '我验7号是好人。我验8号是好人。')];
  const result = decide(state([...events, ask('你怎么看5号报8号查杀？')]));
  assert.match(result.action.speech, /回应2号[^【】]*5号报8号查杀/);
  assert.equal(answer(result)[0].delivered, true);
});

test('针对报票人的评价和本席的判断指向同一张票时不重复举证', () => {
  const result = decide(state([talk(5, '我投7号。'), ask('你怎么看5号？')],
    { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 7, wolf: true }] } }));
  assert.equal((result.action.speech.match(/5号说要投7号/g) ?? []).length, 1);
  assert.equal(answer(result)[0].delivered, true);
  assert.equal(result.audit.plan.stance.pledge, 7);
});

test('按明确问及的席位评价首投，不能代答查验或更改本席承诺', () => {
  const events = [talk(5, '我投6号。', 1), vote(5, 4), ask('请评价5号的发言。')];
  const extra = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 7, wolf: true }] } };
  const result = decide(state(events, extra));
  assert.match(result.action.speech, /回应2号.*5号.*首投.*6号.*4号/);
  assert.match(result.action.speech, /我投7号/);
  assert.deepEqual(result.audit.plan.assessments[0].eventIndices, [0, 1]);
  assert.equal(result.audit.plan.stance.pledge, 7);
  assert.equal(answer(result)[0].delivered, true);
  assert.notEqual(answer(result)[0].field, '查验结果');
});

test('多人问同一主张只说一次，短限以成文逐题核销，不能把没说出的第二项也记上', () => {
  const events = [check, talk(6, '我投4号。'), ask('你怎么看5号？', 1),
    ask('你怎么看5号？你怎么看6号？')];
  const run = speech => decide(state(events, { limits: { speech } }));
  const full = run(210);
  assert.equal(answer(full).filter(a => a.delivered).length, 3);
  assert.equal((full.action.speech.match(/5号报7号查杀/g) ?? []).length, 1);
  assert.match(full.action.speech, /6号.*4号/);
  const seen = new Set();
  for (let n = 10; n <= 130; n++) {
    const item = run(n);
    const answers = answer(item);
    const text = item.action.speech;
    const q5 = text.includes('5号报7号查杀');
    const q6 = /6号(?:说|表示|表态).*投4号/.test(text);
    for (const a of answers) {
      const q = item.audit.plan.questions.find(q => q.id === a.id);
      assert.equal(a.delivered, q.about[0] === 5 ? q5 : q6, text);
    }
    if (q5 !== q6) seen.add('partial');
    if (!q5 && !q6) seen.add('absent');
  }
  assert.deepEqual([...seen].sort(), ['absent', 'partial']);
});

test('另选栏目不能伪造已答，模型单独命中不进入公开评价', () => {
  const stateWithQuestion = state([check, query]);
  const select = createDecider({ ...versions, plan(...args) {
    const plan = planSpeech(...args);
    const key = plan.answers.find(a => a.topic === 'assessment').field;
    delete plan.fields[key];
    for (const [field, needs] of Object.entries(plan.dependsOn)) {
      if (needs.includes(key)) delete plan.fields[field];
    }
    plan.priority = plan.priority.filter(k => Object.hasOwn(plan.fields, k));
    for (const k of Object.keys(plan.dependsOn)) if (!plan.fields[k]) delete plan.dependsOn[k];
    return plan;
  } });
  assert.ok(replies(select(stateWithQuestion)).every(a => !a.delivered));
  const classify = ({ seat }) => seat === 5 ? [{ kind: 'wolf', target: 7, score: .99, anchor: [2, 3] }] : [];
  const model = createDecider({ ...versions, semanticVersion: 'synthetic', classify });
  const unconfirmed = model(state([talk(5, '关注7号。'), query]));
  assert.ok(replies(unconfirmed).every(a => !a.delivered));
  assert.doesNotMatch(unconfirmed.action.speech, /回应2号|5号报7号查杀/);
});

for (const [label, counts] of [['八人', standardEight], ['十二人', standardTwelve]]) {
  test(label + '转向另一席的评价和给本席的查验问题分开核销', () => {
    const seer = { role: 'SEER', privateInfo: { checks: [
      { day: 1, seat: 5, wolf: false }, { day: 2, seat: 7, wolf: true }] } };
    const events = [ask('你验了5号吗？'), ask('你验了7号吗？', 8), ask('你验了4号吗？', 6)];
    const run = speech => decide(state(events, { ...seer, limits: { speech } }, counts));
    for (const n of [11, 15, 18, 40, 180]) {
      const item = run(n);
      const text = item.action.speech;
      const by = actor => replies(item).find(a => a.actor === actor && a.topic === 'checks');
      assert.equal(by(2).delivered, /5号(?:是好人|金水)/.test(text), text);
      assert.equal(by(8).delivered, true, text);
      assert.equal(by(6).delivered, false, text);
      assert.doesNotMatch(text, /4号(?:是狼|是好人|金水|查杀)/);
    }
  });

  test(label + '本人查验、相反报验、评价与质疑只讲一遍同一组来源', () => {
    const seer = { role: 'SEER', privateInfo: { checks: [{ day: 1, seat: 7, wolf: true }] } };
    const events = [check, counter, ask('你怎么看5号？你怎么看4号？')];
    const item = decide(state(events, seer, counts));
    assert.equal(answer(item).length, 2);
    assert.ok(answer(item).every(a => a.delivered && a.field === '回应质疑'));
    assert.equal(item.action.speech.match(/5号报7号查杀/g)?.length, 1);
    assert.equal(item.action.speech.match(/4号报7号金水/g)?.length, 1);
    assert.match(item.action.speech, /4号的说法与我的查验冲突/);
    const single = decide(state([check, query], {}, counts));
    assert.equal(single.action.speech.match(/5号报(?:过)?7号查杀/g)?.length, 1);
    assert.equal(answer(single)[0].delivered, true);
  });

  test(label + '只收到公开表态时，不能把提问者的怀疑当成本席的判断', () => {
    const claim = talk(5, '我是平民。我投7号。');
    const direct = decide(state([claim, ask('你为什么怀疑5号？')], {}, counts));
    assert.ok(replies(direct).every(a => a.delivered));
    assert.match(direct.action.speech, /5号说要投7号.*还不能把5号认作狼/);
    assert.doesNotMatch(direct.action.speech, /我怀疑5号|我更怀疑5号|女巫|解药/);
    const trimmed = decide(state([claim, ask('你怎么看5号？为什么？')], { limits: { speech: 22 } }, counts));
    assert.match(trimmed.action.speech, /5号说要投7号，仅此难定性/);
    assert.ok(replies(trimmed).every(a => a.delivered));
    const revoked = decide(state([talk(5, '我投7号。我撤回这句话。', 1),
      vote(5, 6), ask('你怎么看5号？')], {}, counts));
    assert.doesNotMatch(revoked.action.speech, /5号[^。]*说投7号|改票理由/);
  });
}
