import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const seat = alive.length - 1;
  // 卷积模型锚定一个码位，序列模型给身份标签的锚点是整段原文。
  function read(text, kind, at) {
    const i = text.indexOf(at);
    const anchor = at ? [i, i + at.length] : [0, text.length];
    const events = [{ type: 'speech', seat, text, day: 1, round: 1 }];
    const table = readTable({ counts, alive, events, selfSeat: 1, role: 'VILLAGER', day: 1, round: 1, phase: 'day' },
      () => [{ kind, target: 0, anchor, score: .97 }]);
    assert.deepEqual(table.statements.find(s => s.estimate).estimate.anchor, anchor);
    return table;
  }

  test(alive.length + '人本人报号后的身份简述只供估计，不能据此公开举证', () => {
    for (const at of ['民', undefined]) {
      const own = seat + '号，平民。';
      const table = read(own, 'VILLAGER', at);
      assert.deepEqual(table.claims, { [seat]: 'VILLAGER' });
      assert.deepEqual(table.confirmed.claims, {});
      assert.deepEqual(citationTable(table.confirmed).claims, {});
      for (const text of ['2号，平民。', '大家，平民。', seat + '号，平民？', '上局，' + own, '如果' + own]) {
        assert.deepEqual(read(text, 'VILLAGER', at).claims, {}, text);
      }
    }
  });

  test(alive.length + '人整段身份标签只核对对应角色的语境，保留独立的当前估计', () => {
    const old = '上局，我是女巫。';
    for (const at of ['巫', undefined]) {
      for (const text of [old, old + '说回本局，我怀疑2号。', '上局，女巫牌在我手里。']) {
        const table = read(text, 'WITCH', at);
        assert.equal(table.claims[seat], undefined, text);
        assert.equal(table.statements.find(s => s.estimate).estimate.withheld, 'quotation');
      }
      const current = '说回本局，女巫牌在我手里。';
      const mixed = read(old + current, 'WITCH', at);
      assert.equal(mixed.claims[seat], at ? undefined : 'WITCH');
      assert.deepEqual(mixed.confirmed.claims, {});
      assert.equal(read(current, 'WITCH', at).claims[seat], 'WITCH');
    }
  });
}
