import test from 'node:test';
import assert from 'node:assert/strict';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';
import { claimPosition } from '../core/claim-position.mjs';
import { decide } from '../core/engine.mjs';

const say = (seat, text) => ({ type: 'speech', seat, text, day: 2, round: 1 });
const ask = (aspect, ...about) => ({ aspect, about });
const counter = ask('counterclaim');
const all = (proof, inspect) => {
  assert.equal(proof.text.length, 2);
  assert.ok(proof.text[0].length > proof.text[1].length);
  for (const text of proof.text) {
    inspect(text);
    assert.doesNotMatch(text, /我投|我保|我验|我救|我守|队友|刀口|一定是|没人对跳|没有对跳/);
  }
};

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const n = alive.length;
  const a = n - 1, b = n - 2, t = n;
  const role = ask('alignment', a);
  const treat = ask('treatment', t);
  const hit = say(a, '我是预言家。我验' + t + '号是狼。');
  const good = say(b, '我是预言家。我验' + t + '号是好人。');
  const stance = { strength: 'lean', topicSeat: t, drivers: ['accused'], evidenceRefs: [0], basis: ['根据报验'] };
  const speak = (events, speech = 210) => decide({ counts, alive, events, selfSeat: 1, role: 'VILLAGER',
    day: 2, round: 1, phase: 'day', privateInfo: {}, limits: { speech },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
  test(n + '人合答放不下时保留原有可核实的判断依据，不能据此宣称回答了站边', () => {
    const { action, audit } = speak([hit, say(2, '1号请说明认不认' + a + '号预言家？')], 35);
    assert.match(action.speech, new RegExp(a + '号报过?' + t + '号?查杀'));
    assert.equal(audit.delivery.speech.answers[0].delivered, false);
    assert.doesNotMatch(action.speech, /回应2号/);
  });
  test(n + '人评价范围和处理被验者共用同一组跨轮争点', () => {
    for (const order of [false, true]) {
      const questions = ['说明' + a + '号的范围怎么看？', '对' + t + '号怎么处理？'];
      const { audit, action } = speak([{ ...hit, day: 1 }, say(a, '我相信' + t + '号。'),
        say(2, '1号请' + (order ? questions.reverse() : questions).join(''))]);
      assert.match(action.speech, /不一致/);
      assert.doesNotMatch(action.speech, /暂按/);
      assert.ok(!audit.plan.assessments.some(a => a.text.some(x => x.includes('暂按'))));
    }
  });
  test(n + '人跨轮范围同时核对既往报验与同一目标的最新不同立场', () => {
    const { audit, action } = speak([{ ...hit, day: 1 }, say(a, '我相信' + t + '号。'),
      say(2, '1号请说明' + a + '号的范围怎么看？')]);
    assert.deepEqual(audit.plan.assessments[0].eventIndices, [0, 1]);
    assert.match(action.speech, new RegExp(a + '号报' + t + '号查杀.*相信' + t + '号'));
    assert.doesNotMatch(action.speech, /按这套范围排除|我优先看/);
  });
  test(n + '人评价中只表达待核实意见时，不能把意见再算成了理由', () => {
    const { audit } = speak([say(2, '1号请说明对' + t + '号怎么处理？为什么？')]);
    assert.deepEqual(audit.delivery.speech.answers.map(a => [a.topic, a.delivered]),
      [['assessment', true], ['basis', false]]);
  });
  function project(events, change = {}, state = {}, sources = {}) {
    const view = { events, counts, selfSeat: 1, role: 'VILLAGER', alive, day: 2, round: 1, phase: 'day', ...state };
    const evidence = citationTable(readTable(view), counts);
    const plan = { self: 1, actionType: 'DAY_SPEAK', questions: [role, counter, treat],
      target: t, stance, point: { kind: 'accused', by: a }, ...change };
    return q => claimPosition(q, plan, evidence, evidence.signals, view, sources);
  }

  test(n + '人同一份有效报验合答跳预、站边和被验者，保留重点和不确定性', () => {
    const answer = project([hit]);
    const proof = answer(role);
    assert.deepEqual(answer(treat), proof);
    assert.deepEqual(answer(counter), proof);
    assert.equal(proof.shared, true);
    assert.deepEqual(proof.eventIndices, [0]);
    all(proof, text => {
      assert.ok(text.includes(a + '号报' + t + '号查杀'));
      assert.ok(text.includes('先看' + t + '号'));
      assert.match(text, /暂按/);
      assert.ok(text.includes('我只核到' + a + '号跳预'));
    });
    assert.equal(answer(ask('treatment', b)), undefined);
    assert.equal(answer(ask('alignment', b)), undefined);
  });

  test(n + '人报验冲突按目标合答，多份自称不丢第三席，不把冲突解读为支持一边', () => {
    const answer = project([hit, good, say(2, '我是预言家。')], {
      stance: { ...stance, strength: 'attention', drivers: ['conflict'], evidenceRefs: [0, 1], reportTarget: t },
    });
    const result = answer(treat);
    assert.deepEqual(answer(ask('alignment', b)), result);
    assert.deepEqual(answer(counter), result);
    assert.deepEqual(new Set(result.eventIndices), new Set([0, 1, 2]));
    all(result, text => {
      assert.ok(text.includes(a + '号报' + t + '号查杀'));
      assert.ok(text.includes(b + '号报' + t + '号金水'));
      assert.match(text, /2号都跳预/);
      assert.match(text, /有对跳.*冲突.*暂不站边/);
      assert.doesNotMatch(text, /暂按/);
    });
    const different = project([hit, say(b, '我是预言家。我验4号是好人。')])(role);
    all(different, text => assert.doesNotMatch(text, /报验冲突|4号金水|暂按/));
  });

  test(n + '人只用有效声明，区分撤回查验和撤回身份，不从引述或条件补造报验', () => {
    for (const prior of [
      [], [{ ...hit, private: true }], [{ ...hit, day: 3 }], [hit, say(a, '我退水。')],
      [say(a, '如果我是预言家，我验' + t + '号是狼呢？')], [say(b, a + '号说“我验' + t + '号是狼。”')],
      [say(1, '我是预言家。我验' + t + '号是狼。')],
    ]) {
      const answer = project(prior);
      assert.equal(answer(role), undefined);
      assert.equal(answer(treat), undefined);
      assert.equal(answer(counter), undefined);
    }
    const cancel = project([hit, say(a, '撤回对' + t + '号的查杀。')]);
    assert.equal(cancel(treat), undefined);
    all(cancel(role), text => assert.doesNotMatch(text, /查杀|金水|暂按/));
    const changed = project([hit, say(a, '我撤回对' + t + '号的查杀。我验' + t + '号是好人。')]);
    assert.deepEqual(changed(treat).eventIndices, [0, 1]);
    all(changed(treat), text => {
      assert.match(text, /不凭金水/);
      assert.doesNotMatch(text, /查杀|暂按|认好/);
    });
  });

  test(n + '人同席跨轮报验按公开重点选取，未获准的候选次序不影响引用', () => {
    const later = say(a, '我验4号是好人。');
    const history = [{ ...hit, day: 1 }, later];
    const separate = project(history);
    assert.deepEqual(separate(role), separate(treat));
    all(separate(ask('treatment', 4)), text => {
      assert.ok(text.includes('4号金水'));
      assert.doesNotMatch(text, /查杀|暂按/);
    });
    const hidden = { ...stance, strength: 'none', topicSeat: null, drivers: [], evidenceRefs: [] };
    const result = project(history, { stance: hidden })(role);
    assert.deepEqual(result, project(history, { target: b, stance: hidden })(role));
    assert.match(result.fact, /4号金水/);
    const rival = say(b, '我验1号是狼。');
    all(project([hit, rival])(role), text => assert.doesNotMatch(text, /暂按|1号查杀/));
  });

  test(n + '人同分、无关目标和未获准的身份信息不会扩大立场', () => {
    for (const answer of [
      project([hit], { target: b }), project([hit], { stance: { ...stance, ties: [b] } }),
      project([hit], { stance: { ...stance, evidenceRefs: [1] } }),
      project([hit], {}, {}, { estimate: () => ({ wolf: 0 }) }),
      project([hit], {}, { role: 'WOLF', privateInfo: { teammates: [t] } }),
    ]) all(answer(role), text => assert.doesNotMatch(text, /暂按/));
    const secrets = { role: 'WITCH', privateInfo: { victim: t, potions: [{ kind: 'save', day: 1, seat: t }] } };
    assert.deepEqual(project([hit], {}, secrets)(role), project([hit])(role));
    assert.equal(project([hit], { identity: 'SEER', reports: [{ seat: t, wolf: false }] }, { role: 'SEER' })(treat), undefined);
    assert.equal(project([hit], { defense: true })(role), undefined);
    assert.equal(project([hit], { actionType: 'WOLF_KILL' })(role), undefined);
  });

  test(n + '人讨论两套范围时分别核准发言者，优先级不改变另一人的对象', () => {
    const frames = ask('frameworks', a, b);
    assert.equal(project([hit])(frames), undefined);
    const answer = project([hit, say(b, '我怀疑4号。')]);
    const pair = answer(frames);
    assert.deepEqual(pair, answer(ask('frameworks', b, a)));
    all(pair, text => {
      assert.ok(text.includes(b + '号怀疑4号'));
      assert.ok(text.includes('优先看' + t + '号'));
    });
    all(answer(ask('scope', b)), text => assert.doesNotMatch(text, /优先看|查杀/));
  });

  test(n + '人范围与站边分开判断，不凭身份自述确认范围或排除提议者', () => {
    const pair = ask('frameworks', b, a);
    const one = ask('scope', b);
    const me = say(b, '我是平民。');
    const actual = project([hit, me], { questions: [pair, one] });
    const claim = actual(one);
    assert.deepEqual(actual(pair), claim);
    assert.deepEqual(new Set(claim.eventIndices), new Set([0, 1]));
    all(claim, text => {
      assert.ok(text.includes(b + '号认民'));
      assert.ok(text.includes('不会凭自述排除' + b + '号'));
      assert.ok(text.includes(a + '号的报验只作参考'));
    });
    for (const veto of [
      project([hit, say(b, '有人说我是平民。')]),
      project([hit, me, say(b, '我撤回身份。')]),
      project([hit, me], { reports: [{ seat: b, wolf: false }] }),
      project([hit, me], {}, {}, { estimate: () => ({ wolf: 0 }) }),
    ]) assert.equal(veto(pair), undefined);
  });

  test(n + '人多人追问按实际成稿合答，单方查杀和相反报验各自保持原决定', () => {
    const questions = [say(2, '1号请明确：认不认' + a + '号预言家、有没有对跳、对' + t + '号怎么处理。'),
      say(3, '1号请说明对' + t + '号怎么处理。')];
    for (const evidence of [[hit], [hit, good]]) {
      // 十二人估值会区分尚未发言的席位。基线保留相同的发言顺序和参与者。
      const before = speak([...evidence, say(2, '过。'), say(3, '过。')]).audit.selected;
      for (const limit of [15, 75, 210]) {
        const { action, audit } = speak([...evidence, ...questions], limit);
        assert.deepEqual(audit.selected, before);
        const answers = audit.delivery.speech.answers;
        assert.equal(answers.length, 4);
        assert.ok(answers.every(answer => answer.delivered === (limit >= 75)));
        if (limit < 75) continue;
        assert.equal(action.speech.split(a + '号报' + t + '号查杀').length, 2);
        if (evidence.length === 1) assert.match(action.speech, /暂按.*先看/);
        else assert.match(action.speech, /金水.*冲突.*暂不站边/);
      }
    }
  });
}
