import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { declarationAnchors } from '../core/language.mjs';

const labels = { 预言家: 'SEER', 女巫: 'WITCH', 猎人: 'HUNTER', 平民: 'VILLAGER', 狼人: 'WOLF', 守卫: 'GUARD' };
const prefixes = ['我拿的是', '我拿到的牌是', '我抽到的底牌是', '我的底牌是', '我这张牌是',
  '我本局拿到的身份牌是', '本人是', '我这里是', '我的角色是', '我是真'];

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const size = alive.length, seat = size - 1;
  const view = text => ({ counts, alive, day: 2, phase: 'day', round: 1, selfSeat: size, role: 'VILLAGER',
    events: [{ type: 'speech', seat, day: 2, round: 1, text }], privateInfo: {}, sheriffSeat: null,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 } });

  test(size + '人持牌自述按完整角色词识别，后续行动不吞原文锚点，不能扩大可声明身份范围', () => {
    for (const [name, role] of Object.entries(labels)) for (const prefix of prefixes) {
      const body = prefix + name;
      const text = '【身份声明】' + body + '。【当前判断】我怀疑5号。';
      const input = view(text);
      const expected = counts[role] ? { [seat]: role } : {};
      const table = readTable(input);
      assert.deepEqual(table.claims, expected, text);
      assert.deepEqual(citationTable(table).claims, expected, text);
      assert.deepEqual(declarationAnchors(input.events[0], size).map(a => text.slice(a.start, a.end)),
        counts[role] ? [body] : [], text);
    }
    const joined = readTable(view('本局，我拿的是预言家，首夜我验了2号，是好人。'));
    assert.deepEqual(joined.claims, { [seat]: 'SEER' });
    assert.deepEqual(joined.signals.map(s => [s.kind, s.target]), [['checkGood', 2]]);
    const compact = citationTable(readTable(view('我拿的是预言家，首夜2号金水。')));
    assert.deepEqual(compact.claims, { [seat]: 'SEER' });
    assert.deepEqual(compact.signals.map(s => [s.kind, s.target, s.night]), [['checkGood', 2, 1]]);
    const blank = decide(view('我怀疑5号。')).audit;
    for (const text of ['我这张牌是预言家。我怀疑5号。', '我抽的是狼人，我怀疑5号。']) {
      const { audit } = decide(view(text));
      assert.deepEqual(audit.evidence.claims, { [seat]: text.includes('狼人') ? 'WOLF' : 'SEER' });
      for (const key of ['constraints', 'worlds', 'roleCertainty']) assert.deepEqual(audit[key], blank[key], key);
    }
  });

  test(size + '人持牌自述的语境和整句宾语受限，转述与模拟不能流入本人声明', () => {
    const body = '我拿的是预言家';
    for (const fragment of ['3号说：' + body, '她说“' + body + '”', '他的底牌是预言家',
      '我没说' + body, '我拿到的牌不是预言家', body + '？', '假如' + body, '我跟跳预言家',
      '我打算跟跳，' + body, body + '，我只是跟跳', body + '，才怪', '上局' + body,
      '3号说。' + body, '请跟我念。' + body, body + '，我没说过', body + '，对吗？',
      '我拿的是预言家的金水', '我拿的是预言家或女巫', '我的底牌是预言家眼中的好人',
      '【追问】' + body, '【行动计划】' + body, '只是举例，' + body, body + '。仅作参考']) {
      const input = view(fragment + '。首夜我验了2号，是好人。');
      const table = readTable(input);
      assert.deepEqual(table.claims, {}, fragment);
      assert.deepEqual(citationTable(table).claims, {}, fragment);
      assert.deepEqual(decide(input).audit.evidence.claims, {}, fragment);
    }
    const input = view('我拿的是预言家。首夜我验了2号，是好人。');
    const matches = kind => ({ text }) => [{ kind, target: 0, score: 0.98, anchor: [0, text.length] }];
    for (const kind of ['SEER', 'HUNTER']) {
      const merged = readTable(input, matches(kind));
      assert.deepEqual(merged.claims, { [seat]: 'SEER' });
      assert.deepEqual(citationTable(merged.confirmed).claims, { [seat]: 'SEER' });
      const indirect = view('她说“我拿的是预言家。”');
      assert.deepEqual(citationTable(readTable(indirect, matches(kind)).confirmed).claims, {});
    }
  });
}

test('跨句跟跳、设例和朗读同样限制自述，新话题或第三人跟跳不代替本人表态', () => {
  const card = '我拿的是预言家。第1夜我验了2号，是好人。';
  const read = text => readTable({ selfSeat: 12, counts: standardTwelve, day: 1, round: 1,
    events: [{ type: 'speech', day: 1, round: 1, sheriff: true, seat: 10, text }] });
  for (const head of ['我跟跳3号。', '我准备跟着8号跳。', '我只是在跟跳。', '这是举例。', '跟读。']) {
    const t = read(head + card);
    assert.deepEqual(t.claims, {}, head);
    assert.deepEqual(citationTable(t).claims, {}, head);
    assert.deepEqual(citationTable(read(head + '说回我本人，' + card)).claims, { 10: 'SEER' }, head);
  }
  for (const head of ['我没跟跳。', '3号跟跳4号。', '你跟跳吗？']) {
    assert.deepEqual(citationTable(read(head + card)).claims, { 10: 'SEER' }, head);
  }
});
