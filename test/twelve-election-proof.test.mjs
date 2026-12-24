import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playTask } from '../adapters/dsh/player.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { retryTask } from '../adapters/dsh/retry.mjs';
import { twelveSeats } from '../core/board.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const voter = { role: 'VILLAGER', selfSeat: 12 };
const runner = { role: 'VILLAGER', selfSeat: 10 };
const king = { role: 'WHITE_WOLF_KING', selfSeat: 9, teammates: [3, 5, 7] };
const list = seats => seats.map(s => s + '号').join('、');
const signup = seats => '### 公开事件时间线\n- 第1天警长竞选报名：上警' + (list(seats) || '无人');
const result = seat => '\n- 第1天警长竞选结果：' + seat + '号当选警长';
const elect = seat => signup([seat]) + result(seat);
const pair = [10, 11];
const withdrawn = signup(pair) + '\n- 第1天警长竞选退水：11号退水';
function ballots(choose, entrants = pair, pk = false) {
  return twelveSeats.filter(s => !entrants.includes(s)).map((s, i) => {
    const target = choose(i);
    return '\n- 第1天警长竞选' + (pk ? 'PK重投' : '') + ' ' + s + '号' + (target ? '投票给' + target + '号' : '弃票');
  }).join('');
}
const tied = signup(pair) + ballots(i => pair[i % 2]);
const read = (person, stage, actions, history, board = '', previous, dead = []) =>
  parseTask(turn(person, stage, actions, { history, board, dead }), parseTask(opening(person)).brief, previous).view;
const speech = (history, pk, board) => read(runner, pk ? '第1天警长竞选平票PK发言' : '第1天警上发言',
  { SHERIFF_SPEAK: [] }, history, board);
const vote = (history, pk, targets = pair, previous) => read(voter, pk ? '第1天警长竞选PK重投' : '第1天警下投票',
  { SHERIFF_VOTE: targets }, history, '', previous);
const interrupt = (history, pk) => read(king, '第1天白狼王自爆判断窗口',
  { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [2, 10] }, history,
  '- 此刻处于警上' + (pk ? 'PK' : '') + '发言阶段，可以发动自爆。');
const day = (history, previous, dead) => read(voter, '第1天白天发言', { DAY_SPEAK: [] }, history, '', previous, dead);
const exile = (history, previous, dead) => read(voter, '第1天白天投票', { DAY_VOTE: [1, 2] }, history, '', previous, dead);

for (const [label, request] of [['发言', speech], ['投票', vote], ['白狼王独立窗口', interrupt]]) {
  test('警选' + label + '只在首投确有平票时延续到 PK，首投和重投各只开放一次', () => {
    for (const history of [signup(pair) + ballots(() => 10), signup(pair) + ballots(() => null)]) {
      assert.throws(() => request(history, true), /ELECTION|SHERIFF/);
    }
    assert.throws(() => request(tied, false), /FUTURE_EVENT|SHERIFF/);
    assert.equal(request(tied, true).round, 2);
    assert.throws(() => request(tied + ballots(() => 11, pair, true), true), /FUTURE_EVENT|SHERIFF/);
    assert.throws(() => request(elect(10), true), /FUTURE_EVENT|ELECTION|SHERIFF/);
  });
}

test('单人、全员、无人报名都不开竞选发言和自爆窗口，历史也不能携带这些发言', () => {
  for (const seats of [[10], twelveSeats, []]) {
    const history = signup(seats);
    assert.throws(() => speech(history, false), /SHERIFF/);
    assert.throws(() => interrupt(history, false), /SHERIFF/);
    assert.throws(() => day(history + '\n### 第1天警上公开发言原文\n- 第1天警上 10号公开发言原文：“先听意见。”'),
      /ELECTION|SPEECH/);
  }
  assert.throws(() => speech('', false, '- 警上候选人：10号。'), /SHERIFF/);
});

test('退水后仍走完警上发言队列，剩一人时跳过警下投票和 PK', () => {
  assert.equal(speech(withdrawn, false).round, 1);
  assert.equal(interrupt(withdrawn, false).round, 1);
  for (const history of [signup([10]), withdrawn, '']) {
    assert.throws(() => vote(history, false, [10]), /SHERIFF/);
    assert.throws(() => vote(history, true, [10]), /SHERIFF|ELECTION/);
  }
  assert.throws(() => interrupt(withdrawn, true), /SHERIFF|ELECTION/);
  assert.equal(day(withdrawn + result(10)).sheriffSeat, 10);
});

test('同局核对最初报名集合和结果，顺序变化、历史节选及合法警徽处置不改变当选记录', () => {
  const first = day(elect(10));
  assert.throws(() => exile(elect(11), first), /ELECTION/);
  assert.throws(() => exile(withdrawn + result(10), first), /ELECTION/);
  const before = day(signup(pair) + ballots(() => 10) + result(10));
  assert.throws(() => exile(signup(pair) + ballots(() => 11) + result(11), before), /ELECTION/);
  assert.equal(exile(signup([11, 10]) + ballots(() => 10) + result(10), before).sheriffSeat, 10);
  const short = exile('', first);
  assert.throws(() => read(voter, '第2天白天发言', { DAY_SPEAK: [] }, elect(11), '', short), /ELECTION/);
  for (const [change, expected] of [['警徽传给11号', 11], ['警徽被撕毁', null]]) {
    const history = elect(10) + '\n- 第2天警徽：' + change + '\n### 公开死亡与放逐时间线\n- 第2天公布死亡：10号';
    const next = read(voter, '第2天白天发言', { DAY_SPEAK: [] }, history, '', first, [10]);
    assert.equal(next.sheriffSeat, expected);
    if (expected) {
      const order = '### 公开事件时间线\n- 第2天白天发言顺序：警长归票方向RIGHT';
      const now = read(voter, '第2天白天投票', { DAY_VOTE: [1, 2] }, order, '', next, [10]);
      assert.equal(now.events.find(e => e.type === 'sheriffOrder').seat, expected);
      assert.throws(() => read(voter, '第2天白天投票', { DAY_VOTE: [1, 2] },
        history.replace(change, '警徽传给8号'), '', next, [10]), /PUBLIC_BADGE/);
    }
    for (const excerpt of ['', history, history.replace(elect(10), '### 公开事件时间线'), elect(10)]) {
      const now = read(voter, '第2天白天投票', { DAY_VOTE: [1, 2] }, excerpt, '', next, [10]);
      assert.equal(now.sheriffSeat, expected);
      assert.equal(now.events.filter(e => e.type === 'sheriffBadge').length, 1);
    }
  }
});

test('省略首投时沿用本席看过的实票，不能改写为另一种票型或重开投票', () => {
  const previous = day(signup(pair) + ballots(() => 10));
  for (const history of ['', signup(pair)]) {
    assert.throws(() => vote(history, true, pair, previous), /ELECTION|SHERIFF/);
    assert.throws(() => vote(history, false, pair, previous), /FUTURE_EVENT|SHERIFF/);
  }
  assert.throws(() => vote(tied, true, pair, previous), /ELECTION/);
  const priorTie = day(tied);
  assert.equal(vote('', true, pair, priorTie).round, 2);
});

test('同任务更正按原窗口之前的记录核对，票型和候选保持一致', () => {
  const current = turn(voter, '第1天警长竞选PK重投', { SHERIFF_VOTE: pair }, { history: tied });
  const brief = parseTask(opening(voter)).brief;
  const earlier = vote(signup(pair), false);
  const original = parseTask(current, brief, earlier);
  assert.deepEqual(retryTask({ type: 'turn', current }, original, brief, undefined, earlier), original);
});

test('明示 PK 名单可来自节选，缺失首投不能推断全部报名者都平票', () => {
  const history = signup([8, 10, 11]);
  assert.deepEqual(vote(history, true).sheriffCandidates, pair);
  assert.equal(speech(history, true, '- PK 台候选：10号、11号。').round, 2);
  assert.throws(() => vote(history, true, [2, 10]), /SHERIFF/);
  const completed = history + ballots(i => i < 8 ? pair[i % 2] : 8, [8, 10, 11]);
  assert.throws(() => vote(completed, true, [8, 10]), /SHERIFF/);
  assert.equal(vote(completed, true).round, 2);
});

test('警上名单、已退水席位、警选 PK 名单只在面板出现时也能约束后续窗口', () => {
  const a = speech('', false, '- 警上候选人：10号、11号、12号。');
  assert.throws(() => read(runner, '第1天警下投票', { SHERIFF_VOTE: [11, 12] }, '', '', a), /SHERIFF/);
  const first = read(voter, '第1天警下投票', { SHERIFF_VOTE: pair }, signup([8, 10, 11]), '- 已退水：8号。');
  assert.throws(() => vote('', true, [10, 8], first), /SHERIFF/);
  assert.deepEqual(vote('', true, pair, first).sheriffCandidates, pair);
  const panel = read(king, '第1天白狼王自爆判断窗口',
    { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [2, 10] }, signup([8, 10, 11]),
    '- 此刻处于警上PK发言阶段，可以发动自爆。\n- PK 台候选：10号、11号。');
  assert.throws(() => read(king, '第1天警长竞选PK重投', { SHERIFF_VOTE: [8, 10] }, '', '', panel),
    /SHERIFF/);
});

const entrants = [8, 10, 11];
const poll = { SHERIFF_VOTE: pair };
const panel = '- 已退水：8号。';
const tieAfterWithdrawal = signup(entrants) + ballots(i => i === 8 ? null : pair[i % 2], entrants);

test('警下首投只见退水面板，重投补齐报名和票型时复用退水事实', () => {
  const first = read(voter, '第1天警下投票', poll, '', panel);
  const evidence = [{ day: 1, type: 'sheriffWithdraw', seat: 8 }];
  assert.deepEqual(first.events, evidence);
  assert.equal(first.sheriffEntrants, undefined);
  assert.equal(first.sheriffSeat, undefined);
  const short = vote('', true, pair, first);
  assert.equal(short.sheriffEntrants, undefined);
  assert.deepEqual(short.events.filter(e => e.type === 'sheriffWithdraw'), evidence);
  assert.equal(short.events.some(e => e.type === 'sheriffVote'), false);
  const next = vote(tieAfterWithdrawal, true, pair, first);
  const full = tieAfterWithdrawal + '\n- 第1天警长竞选退水：8号退水';
  assert.deepEqual(next, vote(full, true, pair, first));
  assert.deepEqual(next.sheriffEntrants, entrants);
  assert.deepEqual(next.sheriffCandidates, pair);
  assert.equal(next.events.filter(e => e.type === 'sheriffVote').length, 9);
  assert.deepEqual(next.events.filter(e => e.type === 'sheriffWithdraw'), evidence);
  assert.equal(day(tieAfterWithdrawal + result(10), short).sheriffSeat, 10);
});

test('退水不能代替报名表、个人票或未明示的其他退水记录', () => {
  const first = read(voter, '第1天警下投票', poll, '', panel);
  const pk = history => vote(history, true, pair, first);
  assert.throws(() => pk(tieAfterWithdrawal.replace(signup(entrants), '### 公开事件时间线')), /PUBLIC_ELECTION/);
  assert.throws(() => pk(tieAfterWithdrawal.split('\n').slice(0, -1).join('\n')), /PUBLIC_BALLOT_INCOMPLETE/);
  assert.throws(() => pk(signup(pair)), /PUBLIC_ELECTION/);
  assert.throws(() => pk(signup([7, ...entrants])), /PUBLIC_ELECTION_CONFLICT/);
  assert.throws(() => pk(tieAfterWithdrawal.replace('1号投票给10号', '1号投票给8号')), /投票目标无效/);
  assert.throws(() => pk(tieAfterWithdrawal.replace('12号弃票', '8号弃票')), /没有投票权/);
  assert.throws(() => pk(signup(entrants) + '\n- 第1天警长竞选退水：10号退水'), /PUBLIC_ELECTION_CONFLICT/);
  assert.throws(() => vote(tieAfterWithdrawal, true, pair, vote('', false)), /PUBLIC_ELECTION_CONFLICT/);
});

test('省略退水栏与明示无人退水不同，退水者不能投票或成为 PK 候选', () => {
  const first = read(voter, '第1天警下投票', poll, '', panel);
  const pk = board => read(voter, '第1天警长竞选PK重投', poll, '', board, first);
  assert.deepEqual(pk('').sheriffCandidates, pair);
  assert.deepEqual(pk(panel).sheriffCandidates, pair);
  for (const seats of ['无', '7号', '8号、10号', '8号、12号']) {
    assert.throws(() => pk('- 已退水：' + seats + '。'), /PUBLIC_ELECTION_CONFLICT|SHERIFF_CANDIDATES/);
  }
  assert.throws(() => vote('', true, [8, 10], first), /SHERIFF_CANDIDATES/);
  assert.throws(() => read(voter, '第1天警下投票', poll, '', '- 已退水：12号。'), /SHERIFF_CANDIDATES/);
  assert.throws(() => read(voter, '第1天警下投票', poll, '', '- 已退水：10号。'), /SHERIFF_CANDIDATES/);
});

test('只见面板时按退水和首投候选人数限制 PK 人数，不能把落选者当作警下选民', () => {
  const first = (count, targets = pair) => read(voter, '第1天警下投票', { SHERIFF_VOTE: targets },
    '', '- 已退水：' + list(twelveSeats.slice(0, count)) + '。');
  const one = first(9);
  assert.throws(() => vote('', true, pair, one), /SHERIFF_CANDIDATES/);
  assert.throws(() => day('### 公开事件时间线\n- 第1天警长竞选结果：本局无警长(PK_TIE)', one),
    /PUBLIC_ELECTION/);
  assert.equal(day('### 公开事件时间线' + result(10), one).sheriffSeat, 10);
  assert.equal(vote('', true, pair, first(8)).round, 2);
  const three = [9, 10, 11];
  assert.throws(() => vote('', true, pair, first(8, three)), /SHERIFF_CANDIDATES/);
  const two = first(7, three);
  assert.equal(vote('', true, pair, two).round, 2);
  assert.throws(() => vote('', true, three, two), /SHERIFF_CANDIDATES/);
  assert.equal(vote('', true, three, first(6, three)).round, 2);
});

test('警选退水随本局视图落盘，另一局同席同候选不能借用', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ty-election-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = (sessionId, text) => playTask({ directory, sessionId, text });
  for (const session of ['a', 'b']) {
    send(session, opening(voter));
    send(session, turn(voter, '第1天警下投票', poll, { board: session === 'a' ? panel : '' }));
  }
  const pk = turn(voter, '第1天警长竞选PK重投', poll, { history: tieAfterWithdrawal });
  assert.throws(() => send('b', pk), /PUBLIC_ELECTION_CONFLICT/);
  assert.equal(send('a', pk).actionType, 'SHERIFF_VOTE');
  assert.equal(send('a', pk), null);
});

test('警选期白狼王自爆后即使吞徽结果缺行也不能进入当天发言', () => {
  assert.throws(() => day(signup(pair) + '\n- 第1天9号白狼王翻牌自爆，带走6号', undefined, [6, 9]),
    /DAY_WINDOW|FUTURE_EVENT/);
});

test('传徽节选按原死亡先后恢复，晨间传徽改变当日计票，放逐后传徽只影响次日', () => {
  const update = (n, history, prior, dead = [10]) =>
    read(voter, '第' + n + '天白天发言', { DAY_SPEAK: [] }, history, '', prior, dead);
  const badge = '\n- 第2天警徽：警徽传给11号';
  const dawn = '\n### 公开死亡与放逐时间线\n- 第2天公布死亡：10号';
  const order = '### 公开事件时间线\n- 第2天白天发言顺序：警长归票方向RIGHT';
  const before = update(2, elect(10) + badge + dawn);
  const after = update(3, order, before);
  assert.equal(after.events.find(e => e.type === 'sheriffOrder').seat, 11);
  assert.equal(after.events.filter(e => e.type === 'death' && e.seat === 10).length, 1);
  assert.equal(update(3, order + badge, before).sheriffSeat, 11);
  const votes = '\n### 公开票线\n- 第2天首次投票票型（谁投给谁）：' +
    twelveSeats.filter(s => s !== 10).map(s => s + '号->1号').join('、') + '\n- 第2天得票：1号11.5票';
  assert.equal(update(3, order + votes, before).events.filter(e => e.type === 'vote').length, 11);
  assert.throws(() => update(3, dawn.replace('第2天', '第3天'), before), /DEATH_CONFLICT/);
  assert.throws(() => update(3, dawn.replace('公布死亡', '投票放逐'), before), /DEATH_CONFLICT|PUBLIC_BADGE/);
  const second = update(3, order + badge.replace('11号', '8号') + dawn + '\n- 第2天投票放逐：11号',
    before, [10, 11]);
  assert.equal(second.sheriffSeat, 8);
  assert.deepEqual(second.events.filter(e => e.type === 'sheriffBadge').map(e => e.target), [11, 8]);
  assert.equal(second.events.find(e => e.type === 'sheriffOrder').seat, 11);
  const later = update(4, order, second, [10, 11]);
  assert.equal(later.events.find(e => e.type === 'sheriffOrder').seat, 11);
  assert.equal(later.sheriffSeat, 8);
});

test('夜死的警长在交徽时不能提前看到同日的自爆或放逐', () => {
  const badge = (text, dead) => read(runner, '警徽处置', { SHERIFF_BADGE: [1, 2] }, text, '', undefined, dead);
  const history = '\n### 公开死亡与放逐时间线\n- 第1天公布死亡：10号';
  assert.throws(() => badge(elect(10) + '\n- 第1天9号白狼王翻牌自爆，带走6号' + history, [6, 9, 10]),
    /FUTURE_EVENT/);
  assert.throws(() => badge(elect(10) + history + '\n- 第1天投票放逐：9号', [9, 10]), /FUTURE_EVENT/);
  const hunter = elect(10) + '\n- 第1天9号公开身份为猎人' + history.replace('10号', '9号') +
    '\n- 9号猎人开枪带走10号';
  assert.equal(badge(hunter, [9, 10]).sheriffSeat, 10);
});

test('一名警下选民不能投出两名并列最高者，上一轮明确的 PK 名单可以在节选中沿用', () => {
  assert.throws(() => vote(signup(twelveSeats.slice(0, 11)), true), /SHERIFF/);
  const stage = '第1天白狼王自爆判断窗口';
  const options = { WOLF_KING_PASS: [], WOLF_KING_EXPLODE: [2, 10] };
  const board = '- 此刻处于警上PK发言阶段，可以发动自爆。';
  const before = read(king, stage, options, signup([8, 10, 11]), board + '\n- PK 台候选：10号、11号。');
  const later = read(king, stage, options, '', board, before);
  assert.deepEqual(later.sheriffCandidates, pair);
});

test('前一天已自爆的白狼王不会因节选而消失，也不允许同日继续放逐', () => {
  const before = read(voter, '第2天白天发言', { DAY_SPEAK: [] }, signup(pair) +
    '\n- 第1天9号白狼王翻牌自爆，带走6号\n- 第1天警长竞选结果：本局无警长(EXPLODE_SWALLOWED)',
    '', undefined, [6, 9]);
  const later = (text, dead = [6, 9]) => read(voter, '第3天白天发言', { DAY_SPEAK: [] }, text, '', before, dead);
  assert.throws(() => later('### 公开事件时间线\n- 第2天10号白狼王翻牌自爆，带走4号', [4, 6, 9, 10]),
    /DEATH_CONFLICT/);
  assert.throws(() => later('### 公开事件时间线\n- 第1天全员弃票，无人出局'), /PUBLIC_EXILE/);
  assert.equal(later('').events.find(e => e.type === 'reveal').seat, 9);
});
