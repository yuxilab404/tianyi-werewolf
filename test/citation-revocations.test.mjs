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

function concealed(state) {
  const { action, audit } = decide(state);
  assert.ok(audit.evidence.signals.some(s => s.kind === 'checkWolf' && s.target === state.selfSeat));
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
