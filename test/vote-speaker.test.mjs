import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const seat = 4, other = alive.length - 2, target = alive.length - 1;
  const view = { counts, alive, day: 2, round: 1, selfSeat: 1 };
  const intro = other + '号说了两句：';
  const report = '【查验结果】第一夜我验了3号是狼。';
  const plan = '【行动计划】我投' + target + '号。';
  function read(words, kind = 'vote') {
    const events = words.map(text => ({ type: 'speech', seat, day: 2, round: 1, text }));
    // 模型只识别票向，没有转述标签，锚点仍对应原文中具体的一次提及。
    return readTable({ ...view, events }, ({ text }) => [...text.matchAll(/投(\d+)号/gu)].map(m => ({
      kind, score: .99, target: +m[1], anchor: [m.index + 1, m.index + 1 + m[1].length],
    })));
  }

  test(alive.length + '人转述的票意不能成为发言人自己的预测或承诺', () => {
    for (const kind of ['vote', 'lean']) {
      for (const body of [report + plan, plan + report, '“' + plan + report + '”']) {
        const t = read([intro + body], kind);
        assert.deepEqual(t.tentative, {});
        assert.deepEqual(t.confirmed.announced, {});
        assert.deepEqual(forecastVotes(view, t, alive).predictions, {});
        assert.equal(t.statements.find(s => s.estimate)?.estimate.withheld, 'quotation');
      }
    }
  });

  test(alive.length + '人转述不抹去原承诺，另有本人票向或条件时只核对对应提及', () => {
    const quoted = other + '号说他投' + target + '号。';
    const old = read(['我投2号。', quoted]);
    assert.deepEqual(old.tentative, { [seat]: 2 });
    assert.deepEqual(old.confirmed.announced, { [seat]: 2 });
    for (const text of [quoted + plan, plan + quoted, plan + report]) {
      const t = read([text]);
      assert.deepEqual(t.tentative, { [seat]: target });
      assert.deepEqual(t.confirmed.announced, { [seat]: target });
    }
    const conditional = read(['如果2号不解释，我投' + target + '号。']);
    assert.deepEqual(conditional.tentative, { [seat]: target });
    assert.deepEqual(conditional.confirmed.announced, {});
  });
}
