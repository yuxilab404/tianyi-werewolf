import assert from 'node:assert/strict';
import test from 'node:test';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { permitsForecast } from '../core/language.mjs';

const speech = text => ({ type: 'speech', seat: 4, day: 1, round: 1, text });
const permits = (text, start = text.indexOf('1')) => permitsForecast(speech(text), 12, 1, [start, start + 1]);
const model = ({ text }) => [{ kind: 'vote', target: 1, anchor: [text.indexOf('1'), text.indexOf('1') + 1], score: 0.9 }];
const proof = (text, classify, ...after) => {
  const table = readTable({ day: 1, round: 1, events: [speech(text), ...after] }, classify);
  return citationTable(table.confirmed ?? table);
};

test('预测核对同一处席号之后的本人撤销、改口和归属，不能借用重申后的方向', () => {
  for (const vote of ['我的票先搁1号。', '我投1号。']) {
    for (const after of ['上一句是口误。', '我撤回这句话。', '刚才那句作废。', '我撤回投1号。',
      '我不投1号。', '我改投2号。', '我弃票。', '这句话是2号说的。', '我改主意了。']) {
      assert.equal(permits(vote + after), false, vote + after);
    }
    for (const after of ['', '我撤回投3号。', '我撤回身份声明。', '2号说：“刚才那句作废。”',
      '我没有撤回。', '你撤回吗？', '如果我撤回，你会怎么办？', '警选，刚才那句作废。',
      '我怀疑2号。上一句是口误。']) {
      assert.equal(permits(vote + after), true, vote + after);
    }
    const text = vote + '我撤回这句话。' + vote;
    assert.equal(permits(text), false);
    assert.equal(permits(text, text.lastIndexOf('1')), true);
  }
});

test('模型独立预测需要指向对象的肯定谓词，保留原始估计，不补公开承诺', () => {
  for (const text of ['我的票肯定排除1号。', '这票避开1号。', '我的票绕开1号。', '我的票还得问1号。']) {
    assert.equal(permits(text), false, text);
    assert.equal(readTable({ day: 1, events: [speech(text)] }, model).tentative[4], 1);
  }
  for (const text of ['我的票先搁1号。', '这票就压在1号。', '我的票落到1号。']) {
    assert.equal(permits(text), true, text);
    assert.equal(proof(text, model).announced[4], undefined);
    assert.equal(proof(text, model).tentative[4], undefined);
  }
});

test('同一段同方向以最后一次本人表态核对依赖和实投前承诺', () => {
  const cast = { type: 'vote', seat: 4, day: 1, round: 1, target: 2 };
  for (const classify of [undefined, model]) {
    for (const text of ['说不清楚，我投1号。【行动计划】我投1号。', '说不清楚，我投1号。我决定投1号。',
      '说不清楚，我投1号。刚才那句作废。我投1号。']) {
      const shown = proof(text, classify);
      assert.equal(shown.announced[4], 1, text);
      assert.equal(shown.voteMentions, undefined, text);
      assert.equal(proof(text, classify, cast).ballots[0].promised, 1, text);
    }
    const reverse = '我决定投1号。说不清楚，我投1号。';
    assert.equal(proof(reverse, classify).announced[4], undefined);
    assert.equal(proof(reverse, classify).voteMentions[4].target, 1);
    assert.equal(proof(reverse, classify, cast).ballots[0].promised, null);
    for (const after of ['我撤回这句话。', '我改投2号。', '2号说：“我投1号。”', '如果不解释，我投1号。']) {
      assert.notEqual(proof(reverse + after, classify).announced[4], 1, after);
    }
  }
});
