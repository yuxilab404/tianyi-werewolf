import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { playTask } from '../adapters/dsh/player.mjs';
import { twelveSeats } from '../core/board.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const king = { role: 'WHITE_WOLF_KING', selfSeat: 11, teammates: [2, 5, 9] };
const brief = opening(king);
const correction = text => ['【纠错重试】你的回复没有被系统接受，原因：参数格式错误',
  '请检查动作参数。', '', '## 【本局规则/策略/身份（恢复）】', brief, '## 【当前回合】', text].join('\n');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ty-king-progress-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ text, directory, agentId: '4411', sessionId: 'king-progress' });
  const rows = () => {
    const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT data FROM decisions ORDER BY id').all().map(r => JSON.parse(r.data)).slice(1); }
    finally { db.close(); }
  };
  send(brief);
  return { send, rows };
}

function history(seats, sheriff = false, day = 1) {
  return [`### 第${day}天${sheriff ? '警上' : '白天'}公开发言原文`, ...seats.map(s => {
    const text = s === 2 ? '系统超时未发言。' : '请听' + s + '号的判断。';
    return `- 第${day}天${sheriff ? '警上' : ''} ${s}号公开发言原文：“${text}”`;
  })].join('\n');
}

const daily = '普通白天发言';
const ask = (seats, { area = daily, day = 1, records = '', board = '' } = {}) =>
  turn(king, `第${day}天白狼王自爆判断窗口`, { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [1, 12] }, {
    board: `- 此刻处于${area}阶段，可以发动自爆。\n` + board,
    history: records + history(seats, area.startsWith('警上'), day),
  });
const speak = (seats, board = '') => turn(king, '第1天白天发言', { DAY_SPEAK: [], WOLF_KING_EXPLODE: [1, 12] },
  { history: history(seats), board });
const list = seats => seats.map(s => s + '号').join('、');
function queue(spoken, remaining = false) {
  const pending = [11, ...twelveSeats.filter(s => s !== 11 && !spoken.includes(s))];
  const order = remaining ? pending : [...spoken, ...pending];
  return `- 当天发言顺序：${list(order)}；当天已发言：${list(spoken)}；当天尚未发言：${list(pending)}。`;
}

test('连续节选按相同末尾接续，系统未发言只占一次顺位，账本视图和动作与累计公报一致', t => {
  const full = session(t);
  const partial = session(t);
  for (const [complete, excerpt, action] of [
    [ask([1]), ask([1]), 'WOLF_KING_PASS'],
    [ask([1, 2]), ask([1, 2]), 'WOLF_KING_PASS'],
    [ask([1, 2, 3]), ask([2, 3]), 'WOLF_KING_PASS'],
    [speak([1, 2, 3, 4]), speak([3, 4]), 'DAY_SPEAK'],
    [ask([1, 2, 3, 4, 11]), ask([4, 11]), 'WOLF_KING_PASS'],
  ]) {
    const result = partial.send(excerpt);
    assert.equal(result.actionType, action);
    assert.deepEqual(result, full.send(complete));
    assert.equal(partial.send(excerpt), null);
  }
  const rows = partial.rows();
  assert.deepEqual(rows.map(r => r.view), full.rows().map(r => r.view));
  assert.deepEqual(rows.map(r => r.view.windowKey), ['day-1', 'day-2', 'day-3', undefined, 'day-5']);
  assert.equal(rows.at(-1).view.events.filter(e => e.type === 'missedSpeech').length, 1);
});

test('无交集时只接受公开记录与平台完整顺位共同证明的推进，剩余队列也能核对本人顺位', t => {
  const { send, rows } = session(t);
  assert.equal(send(ask([1])).actionType, 'WOLF_KING_PASS');
  assert.throws(() => send(ask([2])), /SLOT_CONFLICT/);
  assert.throws(() => send(ask([2, 3])), /STALE_TASK/);
  assert.throws(() => send(speak([2])), /STALE_TASK/);
  const order = queue([1, 2]);
  for (const bad of [queue([2, 1]), queue([1, 2, 3]), order.replace('12号', '10号'),
    order.replaceAll('11号、3号', '3号、11号'), order + '\n' + order]) {
    assert.throws(() => send(speak([2], bad)), /STALE_TASK/);
  }
  assert.throws(() => send(speak([2]).replace('## 六、本人记录', '## 六、本人记录\n' + order)), /STALE_TASK/);
  assert.equal(send(ask([2], { board: order })).actionType, 'WOLF_KING_PASS');
  const remaining = '- 当前发言座位：11号。你是当天第1位发言。\n' + queue([1, 2, 3], true);
  assert.equal(send(speak([3], remaining)).actionType, 'DAY_SPEAK');
  const ledger = rows();
  assert.equal(ledger.length, 3);
  assert.equal(ledger[1].view.windowKey, 'day-2');
  assert.deepEqual(ledger[2].view.speaking.spoken, [1, 2, 3]);
});

test('旧请求、改写、重复席位和补报在前的发言均不能开新窗口，纠错仍只绑定紧邻任务', t => {
  const { send, rows } = session(t);
  const first = ask([1, 2]);
  const next = ask([2, 3]);
  send(first);
  assert.throws(() => send(ask([1, 2, 3]).replace('超时', '异常')), /STALE_TASK/);
  assert.throws(() => send(ask([2, 3, 4]).replace('超时', '异常')), /STALE_TASK/);
  assert.throws(() => send(ask([2, 1, 3])), /STALE_TASK/);
  assert.throws(() => send(ask([3, 1, 2])), /STALE_TASK/);
  assert.throws(() => send(ask([2, 2, 3])), /SPEECH_ACTOR/);
  assert.throws(() => send(speak([2, 1])), /STALE_TASK/);
  assert.throws(() => send(speak([2, 3], queue([1, 3, 2]))), /STALE_TASK/);
  const action = send(next);
  assert.throws(() => send(correction(first)), /RETRY_CHANGED/);
  assert.throws(() => send(correction(next.replace('3号的判断', '3号的新判断'))), /RETRY_CHANGED/);
  assert.deepEqual(send(correction(next)), action);
  for (const old of [first, next, correction(next)]) assert.equal(send(old), null);
  assert.throws(() => send(ask([1, 2, 3])), /SLOT_CONFLICT/);
  assert.throws(() => send(ask([1, 2, 3, 4]).replace('1号的判断', '1号的新判断')), /STALE_TASK/);
  assert.equal(send(speak([3, 4])).actionType, 'DAY_SPEAK');
  const ledger = rows();
  assert.equal(ledger.length, 4);
  assert.equal(ledger[2].supersedes, ledger[1].slot);
  assert.deepEqual(ledger[1].view, ledger[2].view);
});

test('已出现本席发言的公报不能靠节选重新获得发言权，隔日不借用上一天的证据', t => {
  const { send, rows } = session(t);
  send(ask([11, 1]));
  assert.throws(() => send(speak([1, 2])), /FUTURE_EVENT/);
  assert.equal(send(ask([1, 2], { day: 2 })).actionType, 'WOLF_KING_PASS');
  assert.deepEqual(rows().at(-1).view.events.map(e => [e.day, e.seat]), [[2, 1], [2, 2]]);
});

test('警上、普通白天和各自的 PK 单独计数，前一轮尾部和白天顺位不能补出 PK 发言', t => {
  const { send, rows } = session(t);
  const entrants = [1, 2, 11];
  const voters = twelveSeats.filter(s => !entrants.includes(s));
  const signup = '### 公开事件时间线\n- 第1天警长竞选报名：上警1号、2号、11号\n';
  const first = '### 公开事件时间线\n' + voters.map((s, i) =>
    `- 第1天警长竞选 ${s}号投票给${entrants[i % 3]}号\n`).join('');
  const winner = '### 公开事件时间线\n' + voters.map(s =>
    `- 第1天警长竞选PK重投 ${s}号投票给1号\n`).join('') + '- 第1天警长竞选结果：1号当选警长\n';
  const campaign = (seats, records) => ask(seats, { area: '警上发言', records });
  const runoff = (seats, records, board) => ask([...entrants, ...seats], { area: '警上PK发言', records, board });
  const defense = (seats, board) => ask([...twelveSeats, ...seats], { area: '放逐PK发言', board,
    records: '### 公开票线\n- 第1天首次投票平票：1号、2号、11号（进入PK）\n' });
  const pass = input => assert.equal(send(input).actionType, 'WOLF_KING_PASS');
  pass(campaign([1, 2], signup));
  pass(campaign([2, 11]));
  pass(runoff([1], first));
  assert.throws(() => send(runoff([2], '', queue([1, 2]))), /SLOT_CONFLICT/);
  pass(runoff([1, 2]));
  pass(runoff([2, 11]));
  pass(ask([1], { records: winner }));
  pass(ask([1, 2]));
  pass(defense([1]));
  assert.throws(() => send(defense([2], queue([1, 2]))), /SLOT_CONFLICT/);
  pass(defense([1, 2]));
  pass(defense([2, 11]));
  assert.deepEqual(rows().map(r => [r.view.round, r.view.windowKey]), [
    [1, 'sheriff-2'], [1, 'sheriff-3'], [2, 'sheriff-1'], [2, 'sheriff-2'], [2, 'sheriff-3'],
    [1, 'day-1'], [1, 'day-2'], [2, 'day-1'], [2, 'day-2'], [2, 'day-3'],
  ]);
});

test('白狼王本人已在末位合并窗口发言时没有最终补问，未到末位仍可继续', t => {
  for (const last of [false, true]) {
    const { send, rows } = session(t);
    const before = twelveSeats.filter(s => s !== king.selfSeat && (last || s !== 12));
    const action = send(speak(before, queue(before)));
    assert.equal(action.actionType, 'DAY_SPEAK');
    const following = ask([...before, king.selfSeat]).replace('请听11号的判断。', action.speech);
    if (last) {
      assert.throws(() => send(following), /STALE_TASK/);
      assert.equal(rows().length, 1);
    } else assert.equal(send(following).actionType, 'WOLF_KING_PASS');
  }
});

test('警上、警上 PK 与放逐 PK 按各轮发言名单判断本人是否末位', t => {
  const signup = '### 公开事件时间线\n- 第1天警长竞选报名：上警1号、11号\n';
  const votes = twelveSeats.filter(s => s !== 1 && s !== 11)
    .map((s, i) => '- 第1天警长竞选 ' + s + '号投票给' + (i % 2 ? 1 : 11) + '号\n').join('');
  const runoff = '### 公开票线\n- 第1天首次投票平票：1号、11号（进入PK）\n';
  for (const [stage, area, records, prior] of [
    ['第1天警上发言', '警上发言', signup, []],
    ['第1天警长竞选平票PK发言', '警上PK发言', signup + votes, [1, 11]],
    ['第1天平票 PK 自辩', '放逐PK发言', runoff, twelveSeats],
  ]) {
    const { send } = session(t);
    const sheriff = area.startsWith('警上');
    const name = sheriff ? 'SHERIFF_SPEAK' : 'DAY_SPEAK';
    const before = [...prior, 1];
    const action = send(turn(king, stage, { [name]: [], WOLF_KING_EXPLODE: [1, 12] },
      { history: records + history(before, sheriff) }));
    assert.equal(action.actionType, name);
    const following = ask([...before, 11], { area, records }).replace('请听11号的判断。”\n## 六', action.speech + '”\n## 六');
    assert.ok(following.includes(action.speech));
    assert.throws(() => send(following), /STALE_TASK/, area);
  }
});
