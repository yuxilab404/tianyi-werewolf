import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable, reportSources } from '../core/evidence.mjs';
import { interpret, citationClauses } from '../core/language.mjs';

const say = (text, seat = 7) => ({ type: 'speech', day: 3, round: 1, seat, text });
const checks = table => table.signals.filter(s => s.kind.startsWith('check')).map(s => [s.target, s.kind, s.night]);
const snapshot = t => [t.claims[7], t.announced[7], checks(t)];

for (const [counts, target, role] of [[standardEight, 8, 'WITCH'], [standardTwelve, 11, 'GUARD']]) {
  const alive = seatsFor(counts);
  const size = alive.length;
  const old = [4, 'checkGood', 1], accusation = [target, 'checkWolf', 3];
  const both = [old, accusation];
  const all = ['SEER', target, both];
  const action = '昨夜我验' + target + '号查杀';
  const history = say('我是预言家。首夜我验4号金水。' + action + '。我投' + target + '号。');
  const state = events => ({ counts, alive, events, selfSeat: target, role, day: 3, round: 1,
    phase: 'day', sheriffSeat: null, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
    privateInfo: role === 'GUARD' ? { guards: [{ day: 1, seat: 2 }] } : { potions: [{ day: 1, seat: 2, kind: 'save' }] },
    limits: { speech: 300 } });
  function verify(text, expected) {
    const input = state([history, say(text)]);
    const table = readTable(input);
    for (const t of [table, citationTable(table)]) assert.deepEqual(snapshot(t), expected, text);
    assert.deepEqual(checks({ signals: reportSources(table) }), expected[2], text);
  }

  test(size + ' 人先核对撤回的人和宾语，再分别处理票、身份、查验和指定的席位', () => {
    for (const text of ['我把对' + target + '号的查杀收回。', '我撤销给' + target + '号发的查杀。',
      '昨夜的查验作废。', '本人正式收回昨夜查验结果。']) verify(text, ['SEER', target, [old]]);
    for (const text of ['我撤回我投' + target + '号的表态。', target + '号这票我收回。', '本人撤销投票意向。']) {
      verify(text, ['SEER', undefined, both]);
    }
    for (const text of ['我把预言家身份收回。', '本人正式撤销预言家身份。', '预言家身份我撤回。']) {
      verify(text, [undefined, target, []]);
    }
    for (const text of ['我撤回我的女巫身份。', '我撤销“我投4号”。', '我收回投4号的决定。',
      '我把首夜对' + target + '号的查杀撤回。', '我把对' + target + '号的金水收回。']) verify(text, all);
  });

  test(size + ' 人并列撤回逐项保留原文锚点，不把撤回的宾语当作新表态', () => {
    const text = '我撤回给' + target + '号的查杀以及投' + target + '号的承诺';
    const event = say(text);
    verify(text, ['SEER', undefined, [old]]);
    verify('我把身份和票向一并收回。', [undefined, undefined, []]);
    verify('我撤回报验和身份。', [undefined, target, []]);
    verify('我撤回查杀和金水。', ['SEER', target, []]);
    const { statements } = interpret([event], size);
    assert.deepEqual(statements.map(s => [s.kind, s.scope, s.target]), [
      ['withdraw', 'check', target], ['withdraw', 'vote', target],
    ]);
    const clauses = citationClauses(event, size);
    assert.deepEqual(clauses.map(c => text.slice(c.start, c.end)), statements.map(s => s.source));
    assert.ok(clauses[0].end <= clauses[1].start);
    const after = say('我改投5号。');
    const cast = { type: 'vote', seat: 7, target: 5, day: 3, round: 1 };
    const events = [history, event, after, cast, { ...say('本人撤销票向。'), afterVote: true }];
    assert.deepEqual(readTable(state(events)).ballots, []);
    const record = readTable({ ...state(events), day: 4 });
    assert.equal(record.ballots[0].target, 5);
    assert.equal(record.ballots[0].promised, 5);
    assert.equal(citationTable(record).ballots[0].promiseEventIndex, 2);
  });

  test(size + ' 人条件撤回不更新主张，条件后件不能成为公开定票', () => {
    for (const object of ['我的票向', '预言家身份', '预言家身份和查验', '票向和查杀']) {
      const text = '我撤回' + object + '的话，我就改投5号。';
      verify(text, all);
      const without = readTable(state([say(text)]));
      assert.equal(without.announced[7], undefined, text);
      assert.equal(citationTable(without).announced[7], undefined, text);
    }
    verify('我撤销‘我是预言家’的话怎么办？', all);
    const combined = history.text + '我撤回预言家身份的话，就等于认狼。';
    assert.deepEqual(snapshot(readTable(state([say(combined)]))), all);
    // “刚才的话”是撤回宾语。不能按条件句留下旧查杀，也不能吞掉后面的本人定票。
    const current = state([say('我是预言家。' + action + '。我撤回刚才的话，我改投5号。')]);
    assert.deepEqual(snapshot(readTable(current)), ['SEER', 5, []]);
    assert.equal(decide(current).audit.plan.identity, undefined);
  });

  test(size + ' 人拆分不扩展到近指、发布时间或混有他人主张的并列项', () => {
    const day = (d, body) => ({ ...say(body), day: d });
    const prior = [day(1, '首夜我验4号金水。'), day(2, '第二夜我验5号金水。'), say(action + '。')];
    const selected = tail => checks(readTable(state([...prior, say(tail)]))).map(c => c[0]);
    assert.deepEqual(selected('我撤回昨天公布的查验。'), [4, target]);
    for (const text of ['我撤销昨天公布的查验。', '我把昨天公布的查验撤回。', '我撤回票向和昨天公布的查验。',
      '我撤回票向和刚才的查验。', '我撤回查杀和3号的票向。', '我没把查杀和票向一起收回。']) {
      assert.deepEqual(selected(text), [4, 5, target], text);
    }
  });

  test(size + ' 人发言稿与转述不得新建查杀，也不能授权本席亮身份', () => {
    for (const text of ['我的发言稿：更正为第1夜我验了' + target + '号，是查杀。',
      '3号说。改口为我查杀' + target + '号。', '别人说：我更正为' + action + '。']) {
      const input = state([say(text)]);
      const table = readTable(input);
      for (const t of [table, citationTable(table)]) assert.deepEqual(checks(t), [], text);
      const { action: chosen, audit } = decide(input);
      assert.equal(audit.plan.identity, undefined, text);
      assert.doesNotMatch(chosen.speech, /女巫|守卫|守护|解药|报我查杀/u, text);
    }
  });

  test(size + ' 人撤回后不因模型再次命中亮身份，跨席、私有和未来事件不影响本席原有主张', () => {
    const undo = say('我把对' + target + '号的查杀和票向一起撤回。');
    const others = [say(undo.text, 5), { ...undo, private: true }, { ...undo, day: 4 }, { ...undo, round: 2 }];
    assert.deepEqual(snapshot(readTable(state([history, ...others]))), all);
    const input = state([history, undo]);
    const classify = ({ text }) => [...text.matchAll(/([1-9]\d*)号(?:的)?查杀/gu)].map(m => ({
      target: +m[1], kind: 'wolf', anchor: [m.index, m.index + m[1].length], score: .99,
    }));
    const merged = readTable(input, classify);
    for (const table of [merged, merged.confirmed, citationTable(merged.confirmed)]) {
      assert.ok(!checks(table).some(([seat]) => seat === target));
    }
    assert.equal(decide(state([history])).audit.plan.identity, role);
    const { action: chosen, audit } = decide(input);
    assert.equal(audit.plan.identity, undefined);
    assert.doesNotMatch(chosen.speech, /女巫|守卫|守护|解药|报我查杀/u);
  });
}
