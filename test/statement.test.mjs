import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { project, prepare } from '../training/statement_slots.mjs';

const row = {
  family: '复报',
  size: 12,
  speaker: 3,
  text: '三号报验。十一号是我的查杀，１１号再听一轮。１ ２号也是查杀。十号金水。',
  guard: 0,
  civilian: null,
  targets: [11, 12],
};

test('整段报验按席对齐，重复提及共用一份监督', () => {
  const { words, slots, labels, truth } = project(row);
  assert.deepEqual(words.filter((_, i) => slots[i]), ['11', '11', '12', '10']);
  assert.deepEqual(slots.filter(Boolean), [11, 11, 12, 10]);
  assert.deepEqual(labels, [0, -1, ...Array(9).fill(-1), 0, 1, 1]);
  assert.deepEqual(truth, [11, 12]);
  const changed = project({ ...row, guard: 1, civilian: 0, targets: [] });
  assert.deepEqual(changed.words, words);
  assert.deepEqual(changed.slots, slots);
});

test('限十号只核对十号，未知标签不补负例，缺定位的阳性仍留给整段评分', () => {
  const partial = project({ ...row, targets: [], scope: [10] });
  assert.deepEqual(partial.labels.slice(2), [...Array(9).fill(-1), 0, -1, -1]);
  assert.equal(partial.truth, null);
  assert.ok(project({ ...row, targets: null }).labels.slice(2).every(y => y === -1));
  const missed = project({ ...row, text: '我的查杀是前置位。' });
  assert.ok(missed.labels.slice(2).every(y => y === -1));
  assert.deepEqual(missed.truth, [11, 12]);
});

test('只给合法他席建槽，跨行与越界数字不能拆成有效提及', () => {
  const eight = { ...row, size: 8, text: '３号说十三号，１２号，1\n2号。', targets: [] };
  assert.deepEqual(project(eight).slots.filter(Boolean), [1, 2]);
  for (const targets of [[0], [3], [9], [2, 2], [true]]) {
    assert.throws(() => project({ ...eight, targets }), /标注无效/);
  }
  assert.throws(() => project({ ...row, scope: [10] }), /标注无效/);
});

test('拦截跨组模板和归一化后重复文本，跑通公开生成器', () => {
  const split = held => prepare({ train: [row], validation: [held] });
  assert.throws(() => split({ ...row, text: '我报守卫。' }), /语境族/);
  assert.throws(() => split({ ...row, family: '换号', text: ' ' + row.text.normalize('NFKC') }), /重复/);
  const out = execFileSync('python3', ['-B', 'training/statement_data.py'], { encoding: 'utf8' });
  assert.match(out, /^train 640 /);
  assert.match(out, /\nvalidation 160 /);
});
