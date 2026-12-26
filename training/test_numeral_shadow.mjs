import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeTable } from '../core/table-input.mjs';
import { speechTokens } from '../core/seat-text.mjs';
import { numeralShadow } from './numeral_shadow.mjs';

const targets = (text, size) => speechTokens(text, size).filter(t => t.target).map(t => t.target);

test('原编码保留两种冲突，影子把计数留在上下文', () => {
  for (const [text, old, expected] of [
    ['第2天，3号是狼。', [2, 3], [3]],
    ['2号有2票，我投3号。', [2, 2, 3], [2, 3]],
  ]) {
    assert.deepEqual(targets(text, 8), old);
    assert.deepEqual(targets(numeralShadow(text, 8), 8), expected);
    assert.deepEqual(targets(text, 8), old);
  }
});

test('整段数字、查杀目标、计数和主体分别核对', () => {
  for (const [text, expected] of [
    ['第２夜验了３是查杀，D3我投１１号。', [3, 11]],
    ['第 1 2 轮，１０号反对十一号，我投12。', [10, 11, 12]],
    ['2号有2票，差1票，剩4人、2狼。', [2]],
    ['我投2，查杀3，1、４、5号听我说。', [2, 3, 1, 4, 5]],
    ['投2和3、验4狼，2票给了5号。', [2, 3, 4, 2, 5]],
    ['3号有1.5票，2号仅0.5票，1:2，胜率8%。', [3, 2]],
    ['第2号是狼，2号票型奇怪，3是好人。', [2, 2, 3]],
    ['💬 第十二夜验十一号，11号有２张票。', [11, 11]],
    ['09号、13号、112号、二十一号。', []],
    ['我投1\n2号说投10号。', [1, 2, 10]],
  ]) {
    const projected = numeralShadow(text, 12);
    assert.deepEqual(targets(projected, 12), expected, text);
    assert.equal(numeralShadow(projected, 12), projected);
  }
  assert.equal(numeralShadow('第２夜，３号有２票。', 8), '第二夜，３号有二票。');
  assert.equal(numeralShadow('我查杀了３号，验4，投5。', 8), '我查杀了３号，验4，投5。');
});

function* orders(items) {
  if (!items.length) yield [];
  for (const s of items) {
    for (const tail of orders(items.filter(x => x !== s))) yield [s, ...tail];
  }
}

function rows(order, phrase) {
  const [a, b, c, d, e] = order;
  return [
    { seat: a, text: phrase(b, c) },
    { seat: b, text: '我是平民。' },
    { seat: c, text: '我是平民。' },
    { seat: d, text: '我是平民。' },
    { seat: e, text: null },
  ];
}

function encoded(speeches, size) {
  return encodeTable(speeches.map(s => ({
    ...s, text: s.text === null ? null : numeralShadow(s.text, size),
  })), size);
}

test('仅改真席号，五人全排列对照日序及票数两例', () => {
  const identity = [1, 2, 3, 4, 5];
  for (const phrase of [(_, c) => `第2天，${c}号是狼。`, (b, c) => `${b}号有2票，我投${c}号。`]) {
    const before = rows(identity, phrase);
    const expected = encoded(before, 8);
    let mismatch = 0;
    for (const order of orders(identity)) {
      const current = rows(order, phrase);
      if (JSON.stringify(encodeTable(current, 8)) !== JSON.stringify(encodeTable(before, 8))) mismatch++;
      assert.deepEqual(encoded(current, 8), expected);
    }
    assert.equal(mismatch, 96);
  }
});

test('八席、十二席随机合法重编号含多位席、裸号、数量、小数和缺席', () => {
  let state = 5258;
  for (const size of [8, 12]) {
    const seats = Array.from({ length: size }, (_, i) => i + 1);
    for (const phrase of [
      (b, c) => `D2，昨夜查验${b}号是狼，第3轮我投${c}。`,
      (b, c) => `${b}号得1.5票，${c}号得2票，差0.5票。`,
      (b, c) => `第2晚验${b}查杀。还剩2人，我投${c}号。`,
      (b, c) => `我投${b}、${c}号中更可疑的一位。`,
    ]) {
      const expected = encoded(rows(seats, phrase), size);
      for (let j = 0; j < 64; j++) {
        const order = [...seats];
        for (let k = size - 1; k > 0; k--) {
          state = (Math.imul(1664525, state) + 1013904223) >>> 0;
          const other = Math.floor(state / 2 ** 32 * (k + 1));
          [order[k], order[other]] = [order[other], order[k]];
        }
        assert.deepEqual(encoded(rows(order, phrase), size), expected);
      }
    }
  }
});
