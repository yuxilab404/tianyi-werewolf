import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { activeDeclarations } from '../core/claim-likelihood.mjs';

function table(counts, texts, classify) {
  const alive = seatsFor(counts);
  const events = texts.map((text, i) => ({ type: 'speech', seat: 2, text, day: i + 1, round: 1 }));
  return readTable({ counts, selfSeat: 1, role: 'VILLAGER', alive, day: events.length, phase: 'day', round: 1,
    options: [{ actionType: 'DAY_VOTE', targets: alive }], events }, classify);
}

for (const counts of [standardEight, standardTwelve]) {
  const n = seatsFor(counts).length;
  test(n + ' 人反驳他人时本人的强调自报与普通自报等价，归属和撤回规则不变', () => {
    for (const [name, role] of [['预言家', 'SEER'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
      ['守卫', n === 12 ? 'GUARD' : undefined]]) {
      const statement = '我才是' + name;
      for (const [text, expected] of [
        [statement + '。', role], ['【身份声明】' + statement, role],
        ['他拿错了身份，' + statement + '。', role],
        ['他才是' + name + '。', undefined], ['我刚才是说' + name + '。', undefined],
        ['3号说“' + statement + '”。', undefined], ['如果' + statement + '，你怎么办？', undefined],
        [statement + '？', undefined], [statement + '，才怪。', undefined],
        [statement + '。我收回' + name + '身份。', undefined],
      ]) {
        const current = table(counts, [text]);
        for (const parsed of [current, citationTable(current)]) {
          assert.equal(parsed.claims[2], expected, text);
          assert.equal(activeDeclarations(parsed.statements).get(2)?.claimed, expected, text);
        }
      }
    }
  });

  test(n + ' 人撤回的后置条件只限制同一分句，不可提前清除身份和报验', () => {
    const lead = '我是预言家。我验4号是狼。';
    const estimate = ({ text }) => text === lead
      ? [{ kind: 'wolf', target: 4, anchor: [lead.indexOf('4号'), lead.indexOf('4号') + 2], score: .98 }] : [];
    for (const classify of [undefined, estimate]) {
      for (const what of ['对4号的查杀', '预言家身份']) {
        const prefix = '我收回' + what;
        for (const tail of ['，如果你也撤回。', '，除非3号先把承诺说清楚。', '，前提是3号认狼。',
          '，仅是假设。', '，这只是举例。', '，这是他说的。', '，才怪。']) {
          const result = table(counts, [lead, prefix + tail], classify);
          assert.equal(result.claims[2], 'SEER', prefix + tail);
          assert.equal(activeDeclarations(result.statements).get(2)?.claimed, 'SEER', prefix + tail);
          for (const signals of [result.signals, result.confirmed?.signals].filter(Boolean)) {
            assert.deepEqual(signals.filter(s => s.kind === 'checkWolf').map(s => s.target), [4], prefix + tail);
          }
        }
        for (const tail of ['。如果你不解释，我投6号。', '，如果你不解释，我投6号。', '，今晚验6号。', '，这不是假设。']) {
          const result = table(counts, [lead, prefix + tail], classify);
          assert.equal(result.claims[2], what === '预言家身份' ? undefined : 'SEER', prefix + tail);
          assert.equal(result.signals.some(s => s.kind === 'checkWolf'), false, prefix + tail);
        }
      }
    }
  });
  test(n + ' 人撤回遇到并列条件、另起票向及反讽，引用与当前声明一致', () => {
    const lead = '我是预言家。我验4号是狼。我验5号是好人。';
    for (const undo of ['我撤回预言家身份', '我撤回对4号的查杀']) {
      for (const [tail, keep] of [
        ['，如果3号认狼，或者5号认狼。', true], ['，才怪。', true],
        ['，除非3号说清楚，否则我投6号。', false], ['，如果3号不解释，我改投6号，才怪。', false],
      ]) {
        const text = undo + tail;
        const result = table(counts, [lead, text]);
        const claim = keep || undo.includes('查杀') ? 'SEER' : undefined;
        const reports = keep ? [4, 5] : claim ? [5] : [];
        for (const t of [result, citationTable(result)]) {
          assert.equal(t.claims[2], claim, text);
          assert.deepEqual(t.signals.filter(s => s.kind.startsWith('check')).map(s => s.target), reports, text);
          assert.equal(t.announced[2], undefined, text);
        }
      }
    }
  });

  test(n + ' 人同一后置条件或反讽也不能把报验和自称变成已交付的主张', () => {
    for (const body of ['我验4号是狼', '我查杀4号', '我是预言家']) {
      for (const [tail, asserted] of [
        ['，如果3号没撒谎。', false], ['，前提是3号的消息没错。', false],
        ['，才怪。', false], ['，这只是我举例。', false],
        ['，如果3号不解释，我投6号。', true], ['。如果3号认狼，我就投3号。', true],
      ]) {
        const text = body + tail;
        const identity = body.includes('预言家');
        const estimate = () => identity
          ? [{ kind: 'SEER', target: 0, anchor: [0, body.length], score: .98 }]
          : [{ kind: 'wolf', target: 4, anchor: [text.indexOf('4号'), text.indexOf('4号') + 2], score: .98 }];
        for (const classify of [undefined, estimate]) {
          const result = table(counts, [text], classify);
          for (const t of [result, citationTable(result), result.confirmed].filter(Boolean)) {
            if (identity) assert.equal(t.claims[2], asserted ? 'SEER' : undefined, text);
            else assert.equal(t.signals.some(s => s.kind === 'checkWolf' && s.target === 4), asserted, text);
          }
        }
      }
    }
  });

  test(n + ' 人点名撤回报验只影响同一查验对象与结果，不能凭模型重新补回', () => {
    const estimate = ({ text }) => [...text.matchAll(/([45])号/gu)].map(m => ({
      kind: m[1] === '4' ? 'wolf' : 'good', target: Number(m[1]), anchor: [m.index, m.index + 2], score: .98,
    }));
    const lead = '我是预言家。我验4号是狼。我验5号是好人。';
    const undo = '我撤回对4号的查杀。';
    for (const classify of [undefined, estimate]) {
      for (const [texts, targets] of [
        [[lead, undo], [5]], [[lead + undo], [5]], [[lead, '我取消查验。'], []],
        [[lead, '我撤回金水。'], [4]], [[lead, undo, '我验4号是狼。'], [4, 5]],
        [[lead, undo + '我验4号是狼。'], [4, 5]],
        [[lead, '我撤回对4号的金水。'], [4, 5]], [[lead, '我收回对5号的报验。'], [4]],
      ]) {
        const result = table(counts, texts, classify);
        for (const signals of [result.signals, result.confirmed?.signals].filter(Boolean)) {
          assert.deepEqual(signals.filter(s => s.kind.startsWith('check')).map(s => s.target).sort(), targets, texts.join(''));
        }
        assert.equal(result.claims[2], 'SEER');
      }
    }
    for (const text of ['如果我撤回对4号的查杀。', '我没有撤回对4号的查杀。', '3号说我撤回对4号的查杀。',
      '我撤回对4号的查杀吗？', '请撤回对4号的查杀。', '我撤回对99号的查杀。']) {
      assert.equal(table(counts, [lead, text]).signals.filter(s => s.kind.startsWith('check')).length, 2, text);
    }
  });

  test(n + ' 人同段否认预言家能撤下先前模型报验，不影响另一身份的撤回', () => {
    const estimate = ({ text }) => {
      const start = text.indexOf('4号');
      return [{ kind: 'wolf', target: 4, anchor: [start, start + 2], score: .98 }];
    };
    for (const [text, count] of [
      ['我验4号是狼。我不是预言家。', 0],
      ['我验4号是狼。我撤回预言家身份。', 0],
      ['我验4号是狼。我不是平民。', 1],
      ['我验4号是狼。我撤回平民身份。', 1],
      ['我不是预言家。我验4号是狼。', 1],
    ]) {
      const result = table(counts, [text], estimate);
      assert.equal(result.signals.filter(s => s.kind === 'checkWolf').length, count, text);
    }
  });

  test(n + ' 人模型误把撤回或否认识别成新身份时，仍保留上一条无关声明', () => {
    const classify = ({ text }) => text.includes('平民') ?
      [{ kind: 'VILLAGER', target: 0, anchor: [3, 5], score: .99 }] : [];
    for (const text of ['我撤回平民身份。', '我不是平民。']) {
      const result = table(counts, ['我是预言家。', text], classify);
      assert.equal(result.claims[2], 'SEER', text);
      assert.equal(activeDeclarations(result.statements).get(2).claimed, 'SEER');
      assert.equal(result.confirmed.claims[2], 'SEER');
      assert.equal(table(counts, ['我是平民。', text], classify).claims[2], undefined);
    }
    const changed = table(counts, ['我是预言家。', '我撤回平民身份。我是猎人。'], classify);
    assert.equal(changed.claims[2], 'HUNTER');
    assert.equal(activeDeclarations(changed.statements).get(2).claimed, 'HUNTER');
  });

  test(n + ' 人撤回指明的身份只撤销同一主张，报验和实投另行核对', () => {
    for (const classify of [undefined, () => []]) {
      for (const text of ['我撤回平民身份。', '我收回之前的村民身份声明。', '我取消民的声明。']) {
        const result = table(counts, ['我是平民。', text], classify);
        assert.equal(result.claims[2], undefined, text);
        assert.equal(activeDeclarations(result.statements).has(2), false);
        const other = table(counts, ['我是预言家。', text], classify);
        assert.equal(other.claims[2], 'SEER');
        assert.equal(activeDeclarations(other.statements).get(2).claimed, 'SEER');
      }
      for (const text of ['如果我撤回平民身份。', '我没有撤回平民身份。', '3号说我撤回平民身份。',
        '我撤回3号的平民身份。', '我撤回平民身份吗？', '请撤回平民身份。']) {
        assert.equal(table(counts, ['我是平民。', text], classify).claims[2], 'VILLAGER', text);
      }
    }
    const start = '我是预言家。我验4号是狼。';
    const kept = table(counts, [start, '我撤回平民身份。']);
    assert.equal(kept.signals.filter(r => r.kind === 'checkWolf').length, 1);
    const revoked = table(counts, [start, '我撤回预言家的身份声明。我投4号。']);
    assert.equal(revoked.signals.filter(r => r.kind === 'checkWolf').length, 0);
    assert.equal(revoked.announced[2], 4);
  });
}

test('只认本局允许的身份词，撤回守卫身份不等于撤回守护行动', () => {
  const texts = ['我是守卫。', '我收回守卫身份声明。'];
  assert.equal(table(standardTwelve, texts).claims[2], undefined);
  assert.equal(table(standardEight, texts).statements.some(s => s.scope === 'claim'), false);
  assert.equal(table(standardTwelve, ['我是守卫。', '我取消守卫。']).claims[2], 'GUARD');
});
