import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLateVoteLearner, lateVoteInput } from '../evaluation/late-vote-value.mjs';
import { probeLateVote } from '../evaluation/late-vote-probe.mjs';

function view(offset = 0) {
  const alive = [1, 2, 3, 4, 5].map(s => s + offset);
  const [a, b, c, d, e] = alive;
  return { alive, selfSeat: a, role: 'HUNTER', sheriffSeat: b, pk: false,
    privateInfo: { teammates: [] }, claims: { [a]: 'HUNTER' }, lean: { [b]: c, [c]: b, [d]: c, [e]: b },
    options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN' }] };
}

test('仅相对席、公开发言、当前票权和本人角色影响五席试验编码', () => {
  const a = lateVoteInput(view());
  assert.deepEqual(a, lateVoteInput({ ...view(7), hidden: '不可用', future: { winner: 'WOLF' } }));
  assert.deepEqual(a.order, [2, 3, 4, 5, 0, 1]);
  assert.notEqual(a.key, lateVoteInput({ ...view(), sheriffSeat: null }).key);
  assert.throws(() => lateVoteInput({ ...view(), pk: true }), /五席/);
  assert.throws(() => lateVoteInput(view(8)), /五席/);
  assert.throws(() => lateVoteInput({ ...view(), lean: {} }), /五席/);
  assert.throws(() => lateVoteInput({ ...view(), sheriffSeat: undefined }), /五席/);
  assert.throws(() => lateVoteInput({ ...view(), options: view().options.slice(0, 1) }), /五席/);
});

test('同一输入按配对回报学习，未见局面不选票，冻结后不能补结局', () => {
  const m = createLateVoteLearner();
  const input = lateVoteInput(view());
  function labels(wins) {
    return wins.map((win, i) => {
      const score = i === 2 || i === 3 ? 1 : 0;
      return { direct: score, day: score, win };
    });
  }
  assert.throws(() => m.observe(input, '甲', 1, []), /完整结局/);
  m.observe(input, '甲', 3, labels([0, 0, 0, 0.5, 1, 0]));
  m.observe(input, '乙', 1, labels([0, 0, 0.5, 1, 0, 0]));
  const choose = m.finish();
  const row = choose(lateVoteInput(view(7)));
  assert.equal(row.direct, 2);
  assert.equal(row.day, 2);
  assert.equal(row.terminal, 4);
  assert.equal(row.tieDay, 3);
  assert.equal(row.tieBoth, 3);
  assert.equal(row.safe, 3);
  assert.equal(row.values[4].win, 0.75);
  assert.equal(choose(lateVoteInput({ ...view(), sheriffSeat: null })), undefined);
  assert.throws(() => { row.terminal = 2; }, TypeError);
  assert.throws(() => m.observe(input, '甲', 1, []), /冻结/);
});

const blankScores = () => Array.from({ length: 6 }, () => ({ direct: 0, day: 0, win: 0 }));

test('缺位、重复、越界和非整数顺序都不能让六个结局的核验漏项', () => {
  const m = createLateVoteLearner();
  const input = lateVoteInput(view());
  const partial = [null, null, { direct: 1, day: 1, win: 1 }, null, null, null];
  assert.throws(() => m.observe({ ...input, order: [2] }, '甲', 1, partial), /行动顺序/);
  for (const order of [[], [2], [0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4, 4],
    [0, 1, 2, 3, 4, -1], [0, 1, 2, 3, 4, 6], [0, 1, 2, 3, 4, 4.5],
    [0, 1, 2, 3, 4, '5'], [0, 1, , 3, 4, 5], '012345']) {
    assert.throws(() => m.observe({ ...input, order }, '甲', 1, blankScores()), /行动顺序/);
  }
  assert.throws(() => m.observe(input, '甲', 1, partial), /完整结局/);
  for (const invalid of [{ direct: -2 }, { day: 0.5 }, { win: 2 }, { win: NaN }]) {
    const bad = blankScores();
    Object.assign(bad[5], invalid);
    assert.throws(() => m.observe(input, '甲', 1, bad), /完整结局/);
  }
  for (let i = 0; i < 6; i++) {
    const bad = blankScores();
    delete bad[i];
    assert.throws(() => m.observe(input, '甲', 1, bad), /完整结局/);
  }
  assert.equal(m.finish()(input), undefined);
});

test('观察复制顺序与回报，外部修改和被拒的冲突样本不能改变同分裁决', () => {
  const m = createLateVoteLearner();
  const a = lateVoteInput(view());
  const observations = blankScores();
  observations[2].win = observations[3].win = 1;
  m.observe(a, '甲', 1, observations);
  a.order.length = 0;
  a.key = '已改写';
  observations[2].win = 0;
  observations.length = 0;
  const fresh = lateVoteInput(view());
  const conflict = { ...fresh, order: fresh.order.toReversed() };
  assert.throws(() => m.observe(conflict, '乙', 2, blankScores()), /顺序不一致/);
  const result = m.finish()(fresh);
  assert.equal(result.terminal, 2);
  assert.equal(result.day, 2);
  assert.equal(result.values[2].win, 1);
  assert.throws(() => { result.values[2].win = 0; }, TypeError);
  assert.throws(() => { result.values.length = 0; }, TypeError);
});

test('同前缀女巫换位会反转争平得失，只能按同一个可见输入选票', () => {
  const { witch5, witch6, scenarios } = probeLateVote();
  for (const paths of [witch5, witch6]) {
    assert.deepEqual(paths.map(r => r.ballot), [null, 3, 4, 5, 6, 7]);
    assert.deepEqual(paths.map(r => r.pk), [false, false, true, true, false, false]);
    assert.deepEqual(paths.map(r => r.exile), [6, 6, 4, 5, 6, 6]);
  }
  assert.deepEqual([witch5[1], witch5[3], witch6[1], witch6[3]].map(r => r.winner),
    ['GOOD', 'WOLF', 'WOLF', 'GOOD']);
  assert.deepEqual(scenarios.map(r => r.day), [3, 3, 3]);
  assert.deepEqual(scenarios.map(r => r.terminal), [3, 3, 5]);
  assert.deepEqual(scenarios.map(r => r.dayWin), [0.75, 0.5, 0.25]);
  assert.deepEqual(scenarios.map(r => r.terminalWin), [0.75, 0.5, 0.75]);
});
