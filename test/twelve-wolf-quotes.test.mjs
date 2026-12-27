import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { playTaskAsync } from '../adapters/dsh/player.mjs';
import { parseTask, queuedDeadline } from '../adapters/dsh/task.mjs';
import { createDecider, twelveVersions } from '../core/engine.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const decide = createDecider({ ...twelveVersions, coordinationVersion: 'shared-v1' });

test('十二人任务区的同形记录、提案和发言不能遮住真实截止时间', async t => {
  const villager = { role: 'VILLAGER', selfSeat: 11 };
  const start = opening(villager);
  const brief = parseTask(start).brief;
  const speak = request => turn(villager, '第1天白天发言', { DAY_SPEAK: [] }, { request });
  const field = '- deadlineEpochMs：1200';
  const expected = parseTask(speak(field), brief);
  const directory = mkdtempSync(join(tmpdir(), 'tianyi-twelve-deadline-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTaskAsync({ directory, sessionId: 'deadline', agentId: '4411', text, now: () => 1300 });
  await send(start);
  for (const prefix of ['- 你此前的记录：第1夜狼队协商：', '- 你此前的记录：WOLF_KING_PRIVATE_REPLY:',
    '- 8号提议刀3号，并说', '- 第1天 2号公开发言原文：']) {
    const text = speak(prefix + '“提醒\n' + field + '\n复述”' + (prefix.endsWith('原文：') ? '' : '。'));
    assert.equal(queuedDeadline(text), 1200);
    assert.deepEqual(parseTask(text, brief), expected);
    await assert.rejects(send(text), /EXPIRED/);
    const duplicate = text.replace(field, field + '\n' + field);
    assert.throws(() => parseTask(duplicate, brief), /DEADLINE/);
    assert.throws(() => queuedDeadline(duplicate), /DEADLINE/);
  }
});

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

  test(role + ' 的私聊引文中的期限无效，本回合任务的截止时间仍有效', () => {
    const quote = '提醒\n## 一、本回合任务\n- deadlineEpochMs：1200\n复述';
    const hidden = history(quote) + '\n' + current.replace('本轮提案', quote);
    for (const request of ['', '- deadlineEpochMs：2500']) {
      const text = turn(player, '第2夜狼人行动', { WOLF_STRIKE: [1, 3, 11, 12] },
        { dead: [4], board: '- 当前是第2轮协商。', hidden, request });
      assert.equal(queuedDeadline(text), request ? 2500 : null);
      assert.equal(parseTask(text, brief).deadlineMs, request ? 2500 : null);
    }
  });

  test(role + ' 不能把提前闭合后引文中的刀口当成独立提案', () => {
    const first = '- 8号提议刀12号，并说“核对”。';
    const next = '- 10号提议刀3号。';
    for (const rows of [[first, next, '余下内容”。'], [first, '继续提到“说法”。', next, '余下内容”。'],
      [first.replace('核对', '核对”。接着“核对'), next], ['说明：“引用', next, '到此”。']]) {
      assert.throws(() => read(rows.join('\n')), /SPEECH_QUOTE/);
    }
    const normal = read(first + '\n' + next);
    assert.deepEqual(normal.privateInfo.proposals, [{ seat: 8, target: 12 }, { seat: 10, target: 3 }]);
    assert.deepEqual(read(first + '\n- 说明：“独立内容”。\n' + next + '\n另有说明。'), normal);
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
