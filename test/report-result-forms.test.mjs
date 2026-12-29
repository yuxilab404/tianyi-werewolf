import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

for (const [counts, selfSeat, role, name] of [
  [standardEight, 8, 'WITCH', '女巫'], [standardTwelve, 10, 'GUARD', '守卫'],
]) {
  const view = (...texts) => ({
    counts, alive: seatsFor(counts), selfSeat, role, day: 3, phase: 'day', round: 1, sheriffSeat: null,
    events: texts.map(text => ({ type: 'speech', seat: 3, day: 3, round: 1, text })),
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 5 }] } : { guards: [{ day: 1, seat: 5 }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
  });
  const seat = selfSeat + '号';
  const forms = ['我验出' + seat + '是狼', '我本局查验了' + seat + '，结果是狼人',
    '昨夜' + seat + '是我验出来的狼', '我昨夜的查杀是' + seat];

  test(name + '受验席前后位置不影响结果，只有带可靠原发言日的回忆可换算相对夜次', () => {
    for (const [i, line] of forms.entries()) {
      const table = citationTable(readTable(view(line + '。')));
      assert.deepEqual(table.signals.map(s => [s.kind, s.target, s.night]),
        [['checkWolf', selfSeat, i < 2 ? undefined : 3]], line);
      assert.equal(decide(view(line + '。')).audit.plan.identity, role);
      const undo = '我收回“' + line + '”。';
      assert.deepEqual(readTable(view(line, undo)).signals, [], line);
      if (i >= 2) assert.equal(readTable(view('昨天我报的是：' + line)).signals[0]?.night, 2);
    }
    assert.deepEqual(readTable(view('我拿到的牌是' + name)).claims, { 3: role });
    assert.deepEqual(readTable(view('我抽的是' + name, '我收回“我抽的是' + name + '”。')).claims, {});
  });

  test(name + '新句式遇到未解的前后文不补全，不能靠相同模型锚点披露', () => {
    for (const line of [...forms, '我拿的牌是' + name]) {
      for (const text of ['有人听说，' + line + '。', '我根本没说，' + line + '。', line + '，这段话我没说过。',
        '假设' + line + '。', line + '？', '“' + line + '”', '上一场，' + line + '。', line + '。仅作参考。']) {
        const input = view(text);
        const classify = ({ text }) => {
          const at = text.indexOf(seat);
          return at < 0 ? [{ kind: role, target: 0, score: .99, anchor: [0, text.length] }]
            : [{ kind: 'wolf', target: selfSeat, score: .99, anchor: [at, at + seat.length - 1] }];
        };
        for (const table of [readTable(input), readTable(input, classify).confirmed]) {
          const proof = citationTable(table);
          assert.deepEqual(proof.signals, [], text);
          assert.deepEqual(proof.claims, {}, text);
        }
        assert.doesNotMatch(decide(input).action.speech, /对跳|报我查杀|用药记录|守护记录/u, text);
      }
    }
    for (const text of ['我明晚验出' + seat + '是狼。', seat + '是7号验出来的狼。', '我没验出' + seat + '是狼。',
      '我拿的牌不是' + name + '。', '我抽到的牌是' + name + '的票。']) {
      assert.equal(decide(view(text)).audit.plan.identity, undefined, text);
    }
  });
}
