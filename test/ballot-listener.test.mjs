import assert from 'node:assert/strict';
import test from 'node:test';
import { standardTwelve as counts } from '../core/board.mjs';
import { appendExchange, oldView, verifyExchange, audienceRows, fitListener, chooseFromRows } from '../evaluation/ballot-listener.mjs';
import { pairedInterval } from '../evaluation/ballot-listener-score.mjs';
import { train, trial } from '../evaluation/ballot-listener-probe.mjs';
import { createTwelvePool } from '../evaluation/twelve-pool.mjs';

const alive = [3, 11, 7, 12, 10, 6];
const view = (events, selfSeat = 3, actionType = 'DAY_VOTE') => ({
  day: 3, round: 1, phase: 'day', pk: false, selfSeat, role: 'VILLAGER', counts, events, alive,
  options: [{ actionType, targets: alive }], limits: { speech: 210 }, privateInfo: { checks: [] }, prior: [],
  speaking: { complete: true, source: 'board', day: 3, round: 1, channel: 'day', order: alive,
    pending: alive.slice(alive.indexOf(selfSeat)), spoken: alive.slice(0, alive.indexOf(selfSeat)) },
});
const ballot = (seat, target) => ({ type: 'vote', day: 2, round: 1, seat, target });
const saying = (seat, text) => ({ type: 'speech', day: 3, round: 1, seat, text });
const say = speech => ({ actionType: 'DAY_SPEAK', actionData: {}, speech });
const slots = () => [ballot(3, 9), ballot(11, 9)];
function exchange(mode, events = slots()) {
  const ask = appendExchange(view(events, 3, 'DAY_SPEAK'), say('我倾向投11号。'), mode);
  const prefix = [...events, saying(3, ask.speech)];
  const reply = appendExchange(view(prefix, 11, 'DAY_SPEAK'), say('我倾向投7号。'), mode);
  return view([...prefix, saying(11, reply.speech)]);
}

test('问答按放逐日期、轮次和双方实票核对，保留原事件索引', () => {
  const v = exchange('exact', [{ ...ballot(11, 3), type: 'sheriffVote' }, ...slots()]);
  const r = verifyExchange(v);
  assert.equal(r.status, 'verified');
  assert.deepEqual(r.source, [1, 2]);
  assert.deepEqual(r.stated, [9, 9]);
  assert.equal(r.eventIndex, 3);
  assert.equal(r.reply, 4);
  const { events } = oldView(v);
  assert.deepEqual(events.slice(3), [saying(3, '我倾向投11号。'), saying(11, '我倾向投7号。')]);
});

test('同义答案相同，错误转述由公开实票反驳，拒绝越席和错轮回答', () => {
  assert.deepEqual(audienceRows(exchange('exact')), audienceRows(exchange('paraphrase')));
  const v = exchange('rumor');
  assert.equal(verifyExchange(v).status, 'contradicted');
  assert.deepEqual(verifyExchange(v).stated, [9, 10]);
  assert.equal(verifyExchange(exchange('generic')).status, 'missing');
  v.events.at(-1).seat = 12;
  assert.equal(verifyExchange(v).status, 'missing');
  for (const [before, after] of [['答3号', '答6号'], ['第1轮', '第2轮'], ['第2天', '第1天']]) {
    const changed = exchange('exact');
    const reply = changed.events.at(-1);
    reply.text = reply.text.replace(before, after);
    assert.equal(verifyExchange(changed).status, 'unrelated');
  }
});

test('同轮投票、未来和私密资料不影响判断，已隐藏原始票不能被发言补回', () => {
  const v = exchange('exact');
  const before = audienceRows(v);
  v.events.push({ ...ballot(11, 12), day: 3 }, { ...ballot(3, 7), day: 4 },
    { ...ballot(11, 3), private: true }, { ...saying(3, '我投7号。'), hidden: true });
  assert.deepEqual(audienceRows(v), before);
  v.events[0].private = true;
  assert.equal(verifyExchange(v), undefined);
});

test('弃票、未投、警选、不同轮次不制造问题，缺顺位和字数不足保留原话', () => {
  for (const extra of [{ target: null }, { type: 'missedVote' }, { type: 'sheriffVote' },
    { round: 2 }, { ballot: 'unknown' }]) {
    assert.equal(verifyExchange(exchange('exact', [slots()[0], { ...slots()[1], ...extra }])), undefined);
  }
  const question = say('我投11号。');
  for (const change of [{ speaking: undefined }, { limits: { speech: 12 } }, { pk: true }]) {
    assert.equal(appendExchange({ ...view(slots(), 3, 'DAY_SPEAK'), ...change }, question, 'exact'), question);
  }
});

test('证据方向从独立样例学习，回答本身不指定改投目标，查验约束优先', () => {
  const b = audienceRows(exchange('exact'));
  const me = 3;
  const rows = b.rows.filter(r => r.seat === 11 || r.seat === 7);
  const evidence = rows[0].relation;
  const compare = { ...b, rows: rows.map(r => ({ ...r, base: [1] })) };
  const model = label => fitListener([{ base: [1], relation: evidence, label },
    { base: [1], relation: evidence.map(() => 0), label: 1 - label }]);
  assert.equal(chooseFromRows(compare, model(1), me).target, 11);
  assert.equal(chooseFromRows(compare, model(0), me).target, 7);
  assert.equal(chooseFromRows(compare, model(0), 6), undefined);
  const bad = { ...compare, request: verifyExchange(exchange('rumor')) };
  assert.equal(chooseFromRows(bad, model(0), me).scores[0].delta, 0);
  const checked = { ...exchange('exact'), role: 'SEER', privateInfo: { checks: [
    { day: 2, seat: 11, wolf: false }, { day: 3, seat: 12, wolf: true }] } };
  const choice = chooseFromRows(audienceRows(checked), { baseSize: 13, w: Array(23).fill(0) }, me);
  assert.equal(choice.target, 12);
  assert(!choice.scores.some(r => r.seat === 11));
});

test('独立训练与盲测运行完整合成裁判，核对同义、谣言、自查和旧策略负控', () => {
  const model = train(1, 2);
  assert(model.candidates > 0);
  const result = trial(4, createTwelvePool, model);
  assert.equal(result.reason, 'eligible');
  assert.equal(result.request.status, 'verified');
  assert(result.a.winner && result.b.winner);
});

test('同牌零变化仍有区间宽度，反向比较时上下界对称', () => {
  const [lo, hi] = pairedInterval(100, 0, 0);
  assert(Math.abs(hi - (1 - 0.0125 ** 0.01)) < 1e-12);
  assert.equal(lo, -hi);
  const [a, b] = pairedInterval(100, 3, 1);
  assert.deepEqual(pairedInterval(100, 1, 3), [-b, -a]);
  assert.equal(pairedInterval(0, 0, 0), null);
});

test('“听说”或带条件复述逐票内容不能充当本人可查答复', () => {
  for (const prefix of ['听说', '如果', '他让我这么说，']) {
    const v = exchange('exact');
    const reply = v.events.at(-1);
    reply.text = reply.text.replace('答3号', prefix + '答3号');
    assert.equal(verifyExchange(v).status, 'missing');
  }
});

test('顺位过期、残缺、来源不明或与已发言者不符时不添加追问', () => {
  const action = say('我投11号。');
  const v = view(slots(), 3, 'DAY_SPEAK');
  assert.notEqual(appendExchange(v, action, 'exact'), action);
  for (const fields of [{ day: 2 }, { source: 'guess' }, { order: [11, 3, ...alive.slice(2)] },
    { spoken: [11] }, { pending: undefined }]) {
    assert.equal(appendExchange({ ...v, speaking: { ...v.speaking, ...fields } }, action, 'exact'), action);
  }
});
