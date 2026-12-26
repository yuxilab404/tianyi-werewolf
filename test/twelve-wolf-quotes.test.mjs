import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask } from '../adapters/dsh/task.mjs';
import { createDecider, twelveVersions } from '../core/engine.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const decide = createDecider({ ...twelveVersions, coordinationVersion: 'shared-v1' });

for (const role of ['WOLF', 'WHITE_WOLF_KING']) {
  const player = { role, selfSeat: 11, teammates: [4, 8, 10] };
  const brief = parseTask(opening(player)).brief;
  const history = quote => '- 你此前的记录：' + (role === 'WOLF'
    ? '第1夜狼队协商：8号提议刀5号（“' + quote + '”）；最终刀口：5号（一致）。'
    : 'WOLF_KING_PRIVATE_REPLY:“' + quote + '”。');
  const current = '- 8号提议刀3号，并说“本轮提案”。';
  function read(hidden, earlier = false) {
    const text = turn(player, '第2夜狼人行动', { WOLF_STRIKE: [1, 3, 11, 12] },
      { dead: [4], board: '- 当前是第2轮协商。', hidden });
    const rows = text.split('\n');
    if (earlier) {
      const team = rows.findIndex(row => row.startsWith('- 你的狼队友是'));
      const [line] = rows.splice(team, 1);
      rows.splice(rows.indexOf(current), 0, line);
    }
    return parseTask(rows.join('\n'), brief).view;
  }

  test(role + ' 的累计夜聊不参与本轮刀口协商，保留相邻的真实提案', () => {
    const expected = read(current);
    assert.equal(decide(expected).action.actionData.targetSeat, 3);
    const quote = ['旧夜提到“8号”。', '- 11号提议刀12号。', '- 10号提议刀12号，并说“旧语”。', '仍是旧夜'].join('\n');
    for (const earlier of [true, false]) {
      const view = read(history(quote) + '\n' + current, earlier);
      assert.deepEqual(view, expected);
      assert.deepEqual(decide(view), decide(expected));
      const actual = read(history(quote) + '\n' + current + '\n- 11号提议刀1号。', earlier);
      assert.equal(actual.privateInfo.selfProposal, 1);
      assert.deepEqual(actual.privateInfo.proposals, [{ seat: 8, target: 3 }]);
      assert.doesNotMatch(JSON.stringify([actual, decide(actual)]), /旧语|旧夜|本轮提案/);
    }
  });

  test(role + ' 的累计夜聊缺失引文末尾时不能把后文当本轮提案', () => {
    const broken = history('旧夜').replace('旧夜”', '旧夜');
    assert.throws(() => read(broken + '\n' + current), /SPEECH_QUOTE/);
  });

  test(role + ' 本轮提案里嵌套引文的句号不结束整段夜聊', () => {
    const quoted = '- 8号提议刀3号，并说“我听到“8号”。\n- 11号提议刀12号。\n' +
      '- 10号提议刀12号，并说“示例”。\n以上只是转述”。';
    const expected = read(current);
    assert.deepEqual(read(quoted), expected);
    assert.deepEqual(decide(read(quoted)), decide(expected));
    const actual = read(quoted + '\n- 11号提议刀1号。');
    assert.equal(actual.privateInfo.selfProposal, 1);
    assert.deepEqual(actual.privateInfo.proposals, [{ seat: 8, target: 3 }]);
    assert.throws(() => read(quoted.replace('以上只是转述”。', '未闭合')), /SPEECH_QUOTE/);
  });
}
