import test from 'node:test';
import assert from 'node:assert/strict';
import { twelveSeats as seats } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const lines = (...items) => items.filter(Boolean).join('\n');
const voter = { role: 'VILLAGER', selfSeat: 11 };
const king = { role: 'WHITE_WOLF_KING', selfSeat: 9, teammates: [3, 5, 7] };
const election = '### 公开事件时间线\n- 第1天警长竞选报名：上警10号\n- 第1天警长竞选结果：10号当选警长';
const timeline = '### 公开死亡与放逐时间线';
const ballots = '### 公开票线';
const first = '- 第1天首次投票票型：' + seats.map(s =>
  s === 9 ? '9号超时未投票' : s === 10 ? '10号弃票' : s + '号->' + (s % 2 ? 12 : 11) + '号').join('、');
const second = '- 第1天平票PK投票票型：' + seats.slice(0, 10).map(s =>
  s === 9 ? '9号异常未投票' : s + '号->11号').join('、');
const out = '- 第1天平票PK放逐：11号';
const read = (p, stage, actions, extra, previous) =>
  parseTask(turn(p, stage, actions, extra), parseTask(opening(p)).brief, previous).view;
const defense = () => read(voter, '第1天平票 PK 自辩', { DAY_SPEAK: [] },
  { history: lines(election, ballots, first), board: '- 平票候选：11号、12号（含你）。' });
const words = (previous, ...votes) => read(voter, '第1天白天出局遗言', { LAST_WORD: [] }, {
  dead: [11], board: '- 当前发表遗言：11号。', history: lines(timeline, out, votes.length && ballots, ...votes),
}, previous);
const cast = view => view.events.filter(e => e.type === 'vote' || e.type === 'missedVote' && !e.sheriff);

const panel = (dead = [], previous) => read(voter, '第1天平票 PK 自辩', { DAY_SPEAK: [] },
  { dead, history: election, board: '- 平票候选：11号、12号（含你）。' }, previous);
const nextDay = (previous, dead, history = '') =>
  read(voter, '第2天白天发言', { DAY_SPEAK: [] }, { history, dead }, previous);
const nextVote = (previous, dead, history = '') =>
  read(voter, '第2天白天投票', { DAY_VOTE: [1, 2] }, { history, dead }, previous);

test('首次见到 PK 名单时已出局的席位也不能参加首投，复投和白狼王询问共用这条规则', () => {
  const dead = [4];
  const first11 = '- 第1天首次投票票型：' + seats.filter(s => s !== 4).map(s =>
    s === 10 ? '10号弃票' : s + '号->' + (s <= 6 ? 11 : 12) + '号').join('、');
  const other = { role: 'VILLAGER', selfSeat: 1 };
  const turns = [panel(dead), read(other, '第1天平票 PK 二次投票', { DAY_VOTE: [11, 12] },
    { history: election, dead }), read(king, '第1天白狼王自爆判断窗口', { WOLF_KING_PASS: [] },
    { history: election, dead, board: '- 此刻处于放逐PK发言阶段，可以发动自爆。\n- 放逐 PK 台候选：11号、12号。' })];
  for (const prior of turns) {
    const person = prior.selfSeat === 1 ? other : prior.selfSeat === 9 ? king : voter;
    const later = votes => read(person, '第2天白天发言', { DAY_SPEAK: [] },
      { dead, history: lines(ballots, votes) }, prior);
    assert.equal(cast(later(first11)).length, 11);
    assert.throws(() => later(first));
  }
  const before = read(voter, '第1天白天投票', { DAY_VOTE: [1, 2] }, { history: election });
  assert.throws(() => panel(dead, before), /DEATH_CONFLICT/);
});

test('明示 PK 名单保留至后续节选，按候选核实结果和复投，不从名单生成首投', () => {
  const before = panel();
  const later = nextDay(before, [3]);
  assert.equal(cast(later).length, 0);
  assert.deepEqual(later.events.filter(e => e.type === 'exileRunoff'),
    [{ type: 'exileRunoff', day: 1, round: 2, seats: [11, 12] }]);
  assert.throws(() => nextVote(later, [3], lines(timeline, '- 第1天平票PK放逐：3号')), /PUBLIC_EXILE/);
  const unique = '- 第1天首次投票票型：' + seats.map(s => s + '号->12号').join('、');
  assert.throws(() => nextVote(later, [3], lines(ballots, unique)), /PK_CANDIDATES/);
  assert.throws(() => nextVote(later, [3], lines(ballots, first.replaceAll('->11号', '->3号'))), /PK_CANDIDATES/);
  assert.equal(cast(nextVote(later, [3], lines(ballots, first))).length, 12);
  for (const line of [second, second.replace('票型：', '票型（候选：11号、12号）：')]) {
    const after = words(before, line);
    assert.equal(after.round, 2);
    assert.equal(cast(after).length, 10);
    assert.ok(cast(after).every(e => e.round === 2));
  }
  assert.throws(() => words(before, second.replace('票型：', '票型（候选：3号、11号）：')), /PK_CANDIDATES/);
  assert.throws(() => words(before, second.replace('1号->11号', '1号->3号')));
});

test('跨过仅有缺席名单的发言后，最后确认在场时点仍排除更早的死亡，未见结果允许补充', () => {
  const firstDay = read(voter, '第1天白天投票', { DAY_VOTE: [1, 2] }, { history: election });
  const gap = JSON.parse(JSON.stringify(nextDay(firstDay, [4])));
  const late = row => nextVote(gap, [4], lines(timeline, row));
  assert.throws(() => late('- 第1天公布死亡：4号'), /DEATH_CONFLICT/);
  assert.equal(late('- 第1天投票放逐：4号').events.at(-1).cause, 'exile');
  assert.equal(late('- 第2天公布死亡：4号').events.at(-1).cause, 'night');
  const early = read(voter, '第1天警长竞选报名', { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] }, {});
  const later = nextDay(early, [4]);
  assert.equal(nextVote(later, [4], lines(timeline, '- 第1天公布死亡：4号')).events.at(-1).cause, 'night');
});

test('明示平安夜在节选后依旧有效，不限制同日白天出局', () => {
  const peace = '- 第1天黎明：平安夜，无公开死亡。';
  const view = nextDay(undefined, [4], lines(election, timeline, peace));
  const next = line => nextVote(view, [4], lines(timeline, line));
  assert.throws(() => next('- 第1天公布死亡：4号'), /DEATH_CONFLICT/);
  assert.equal(next('- 第1天投票放逐：4号').events.at(-1).cause, 'exile');
  assert.equal(next(peace).events.filter(e => e.type === 'peacefulNight').length, 1);
});

test('错过发言消耗本轮顺位，空白记录不成为说法，末席不再催问', () => {
  const list = ns => ns.map(s => s + '号').join('、');
  for (const selfSeat of [11, 12]) {
    const spoken = seats.slice(0, selfSeat - 1);
    const pending = seats.slice(selfSeat - 1);
    const board = '- 当前发言座位：' + selfSeat + '号。\n- 当天发言顺序：' + list(seats) +
      '；当天已发言：' + list(spoken) + '；当天尚未发言：' + list(pending) + '。';
    const history = lines('### 第1天白天公开发言原文',
      ...spoken.map(s => '- 第1天 ' + s + '号公开发言原文：“系统超时未发言。”'));
    const get = order => read({ ...voter, selfSeat }, '第1天白天发言', { DAY_SPEAK: [] }, { board: order, history });
    const view = get(board);
    assert.deepEqual(view.speaking?.pending, pending);
    assert.equal(get(board.replace('已发言：1号、2号', '已发言：2号、1号')).speaking, undefined);
    const { action, audit } = decide(view);
    assert.deepEqual(audit.evidence.statements, []);
    if (selfSeat === 12) assert.doesNotMatch(action.speech, /追问|请说/);
    else assert.match(action.speech, /12号/);
  }
});

test('本席警长凭身份栏定向后，票权和交徽延续到节选，不能改写为另一席当选', () => {
  const officer = { selfSeat: 11, role: 'GUARD' };
  const order = read(officer, '第1天警长归票定向', { SHERIFF_ORDER: [] }, {});
  const vote = history => read(officer, '第1天白天投票', { DAY_VOTE: [2, 4] }, { history }, order);
  const after = vote('');
  assert.equal(after.sheriffSeat, 11);
  assert.equal(decide(after).action.actionType, 'DAY_VOTE');
  assert.equal(after.events.some(e => e.type === 'sheriffResult'), false);
  assert.throws(() => vote(election), /SHERIFF_IDENTITY/);
  assert.equal(vote(election.replaceAll('10号', '11号')).sheriffSeat, 11);
  const death = lines(timeline, '- 第1天投票放逐：11号');
  const badge = read(officer, '警徽处置', { SHERIFF_BADGE: [2, 4] }, { dead: [11], history: death }, after);
  assert.equal(badge.sheriffSeat, 11);
  assert.equal(decide(badge).action.actionType, 'SHERIFF_BADGE');
});

test('只在第二天定向时确认持徽人，不倒推第一天的放逐票权', () => {
  const order = read(voter, '第2天警长归票定向', { SHERIFF_ORDER: [] }, {});
  const vote = history => read(voter, '第2天白天投票', { DAY_VOTE: [2, 4] }, { history }, order);
  assert.equal(vote('').sheriffSeat, 11);
  assert.throws(() => vote(lines(ballots, first)), /未核实当轮警长票权/);
});

test('警下首投后只公布结果，依据可投名单核对当选人，不能编造实投和报名', () => {
  const header = '### 公开事件时间线';
  const signup = lines(header, '- 第1天警长竞选报名：上警4号、12号');
  for (const history of ['', signup]) {
    const poll = read(voter, '第1天警下投票', { SHERIFF_VOTE: [4, 12] }, { history });
    const result = winner => read(voter, '第1天白天发言', { DAY_SPEAK: [] },
      { history: lines(header, '- 第1天警长竞选结果：' + winner) }, poll);
    const won = result('12号当选警长');
    assert.equal(won.sheriffSeat, 12);
    assert.equal(won.events.some(e => e.type === 'sheriffVote'), false);
    assert.equal(won.events.some(e => e.type === 'sheriffJoin'), Boolean(history));
    assert.equal(read(voter, '第1天白天投票', { DAY_VOTE: [1] }, {}, won).sheriffSeat, 12);
    assert.equal(result('本局无警长(NO_VALID_VOTES)').sheriffSeat, null);
    assert.throws(() => result('2号当选警长'), /PUBLIC_ELECTION/);
    assert.throws(() => result('本局无警长(ALL_JOINED)'), /PUBLIC_ELECTION/);
  }
});

test('警下首投候选跨越节选，报名和退水不能改写当时的投票资格', () => {
  const head = '### 公开事件时间线';
  const poll = (options, history = '') => read(voter, '第1天警下投票', { SHERIFF_VOTE: options }, { history });
  const after = (previous, ...items) => read(voter, '第1天白天发言', { DAY_SPEAK: [] },
    { history: lines(head, ...items.map(s => '- 第1天警长竞选' + s)) }, previous);
  const bare = poll([4, 12]);
  assert.throws(() => after(bare, '报名：上警4号、11号、12号', '退水：11号退水'), /PUBLIC_ELECTION/);
  const short = after(bare, '报名：上警4号、12号');
  assert.throws(() => after(short, '退水：4号退水', '结果：12号当选警长'), /PUBLIC_ELECTION/);
  const only = seats.filter(s => s !== 11);
  const all = lines(head, '- 第1天警长竞选报名：上警' + only.join('号、') + '号');
  for (const history of [all, '']) {
    assert.throws(() => after(poll(only, history), '结果：本局无警长(PK_TIE)'), /PUBLIC_ELECTION/);
  }
});

test('警选重投后仅有当选结果，按已核实的候选核对，不虚构重投票型', () => {
  const signup = '### 公开事件时间线\n- 第1天警长竞选报名：上警4号、12号';
  const history = lines(signup, ...seats.filter(s => ![4, 12].includes(s)).map((s, i) =>
    '- 第1天警长竞选 ' + s + '号投票给' + (i < 5 ? 4 : 12) + '号'));
  for (const text of [history, signup, '']) {
    const previous = read(voter, '第1天警长竞选PK重投', { SHERIFF_VOTE: [4, 12] }, { history: text });
    const later = winner => read(voter, '第1天白天发言', { DAY_SPEAK: [] },
      { history: '### 公开事件时间线\n- 第1天警长竞选结果：' + winner }, previous);
    const result = later('12号当选警长');
    assert.equal(result.sheriffSeat, 12);
    assert.equal(result.events.some(e => e.type === 'sheriffVote' && e.round === 2), false);
    assert.deepEqual(result.events.filter(e => e.type === 'sheriffRunoff'), text === history ? [] :
      [{ type: 'sheriffRunoff', day: 1, round: 2, seats: [4, 12], sheriff: true }]);
    assert.equal(read(voter, '第1天白天投票', { DAY_VOTE: [1] }, {}, result).sheriffSeat, 12);
    assert.equal(later('本局无警长(PK_TIE)').sheriffSeat, null);
    assert.throws(() => later('3号当选警长'), /PUBLIC_ELECTION/);
    assert.throws(() => later('本局无警长(ALL_DECLINED)'), /PUBLIC_ELECTION/);
  }
});

test('PK 自辩后遗言仅列复投也保留已见首投，未投、弃票和警长票权分别核对', () => {
  const before = defense();
  const all = words(before, first, second);
  const excerpt = words(before, second, '- 第1天平票PK得票：11号9.5票');
  assert.deepEqual(cast(excerpt), cast(all));
  assert.equal(cast(excerpt).length, 22);
  assert.deepEqual(cast(excerpt).filter(e => e.type === 'missedVote').map(e => e.outcome), ['timeout', 'error']);
  assert.equal(cast(excerpt).filter(e => e.target === null).length, 1);
  assert.equal(decide(excerpt).action.actionType, 'LAST_WORD');
  assert.throws(() => words(before, second, '- 第1天平票PK得票：11号9票'), /PUBLIC_TALLY/);
});

test('已知首投平票和 PK 放逐时只核对候选，不把首投当最终结果或补出复投票', () => {
  const before = defense();
  for (const after of [words(before), words(before, first)]) {
    assert.deepEqual(cast(after), cast(before));
    assert.equal(after.round, 2);
    assert.equal(after.events.find(e => e.cause === 'exile').pk, true);
  }
  const later = (history, prior = before) =>
    read(voter, '第2天白天发言', { DAY_SPEAK: [] }, { history, dead: [2] }, prior);
  assert.throws(() => later(lines(timeline, '- 第1天平票PK放逐：2号')), /PUBLIC_EXILE/);
  const unique = '- 第1天首次投票票型：' + seats.map(s => s + '号->2号').join('、');
  assert.throws(() => later(lines(election, timeline, '- 第1天平票PK放逐：2号', ballots, unique), null),
    /PUBLIC_EXILE/);
  const known = later(lines(election, timeline, '- 第1天平票PK放逐：2号'), null);
  assert.throws(() => later(lines(ballots, unique), known), /PUBLIC_EXILE/);
});

test('票型重述逐席核对，交换投向不改变总计也不能改写历史，节选缺项沿用已核实的记录', () => {
  const before = defense();
  const swapped = first.replace('1号->12号、2号->11号', '1号->11号、2号->12号');
  for (const change of [swapped, first.replace('超时未投票', '弃票'), first.replace('超时', '熔断')]) {
    assert.throws(() => words(before, change, second), /PUBLIC_BALLOT_CONFLICT/);
  }
  const subset = first.split('、')[0];
  const after = words(before, subset, second);
  assert.equal(cast(after).length, 22);
  assert.throws(() => words(before, subset + '、1号->12号', second), /DUPLICATE_VOTE/);
});

test('选警和放逐同日同席均未投时，原因和票种独立恢复', () => {
  const history = lines('### 公开事件时间线', '- 第1天警长竞选报名：上警10号、12号',
    ...seats.filter(s => ![10, 12].includes(s)).map(s =>
      '- 第1天警长竞选 ' + s + '号' + (s === 9 ? '熔断未投票' : '投票给10号')),
    '- 第1天警长竞选结果：10号当选警长', ballots, first);
  const prior = read(voter, '第1天平票 PK 自辩', { DAY_SPEAK: [] },
    { board: '- 平票候选：11号、12号（含你）。', history });
  const after = words(prior, second);
  assert.deepEqual(after.events.filter(e => e.type === 'missedVote').map(e => [e.sheriff, e.round, e.outcome]),
    [[true, 1, 'circuit'], [false, 1, 'timeout'], [false, 2, 'error']]);
});

test('次日只带节选时保留前日两轮票和无人出局，已见复投的投向或系统原因不能变', () => {
  const tie = second.replace('10号->11号', '10号弃票')
    .replace(/([1-4])号->11号/g, '$1号->12号');
  const no = '- 第1天放逐投票平票，本局平安日';
  const prior = read(voter, '第2天白天发言', { DAY_SPEAK: [] },
    { history: lines(election, no, ballots, first, tie) });
  const next = history => read(voter, '第2天白天投票', { DAY_VOTE: [1, 2] }, { history }, prior);
  const later = next('');
  assert.deepEqual(cast(later), cast(prior));
  assert.equal(later.events.find(e => e.type === 'noExile').reason, 'tie');
  assert.throws(() => next(lines(ballots, tie.replace('异常', '超时'))), /PUBLIC_BALLOT_CONFLICT/);
  assert.throws(() => next(lines(ballots, second)), /PUBLIC_BALLOT_CONFLICT/);
  assert.throws(() => next('### 公开事件时间线\n- 第1天全员弃票，无人出局'), /PUBLIC_EXILE/);
});

test('普通发言期白狼王独立窗口所见的出局名单在当日计票前生效，不能改成同日放逐', () => {
  const dead = [4];
  const window = read(king, '第1天白狼王自爆判断窗口', { WOLF_KING_PASS: [] }, {
    history: election, dead, board: '- 此刻处于普通白天发言阶段，可以发动自爆。',
  });
  assert.equal(decide(window).action.actionType, 'WOLF_KING_PASS');
  const previous = read(king, '第1天白天投票', { DAY_VOTE: [1, 2] }, { dead }, window);
  const next = (history, dead = [1, 4]) =>
    read(king, '第2夜狼人行动', { WOLF_STRIKE: [2] }, { dead, history }, previous);
  const votes = lines(ballots, '- 第1天首次投票票型：' +
    seats.filter(s => s !== 4).map(s => s + '号->1号').join('、'), '- 第1天得票：1号11.5票');
  assert.equal(cast(next(votes)).length, 11);
  assert.deepEqual(cast(next(votes)), cast(next(lines(timeline, '- 第1天公布死亡：4号', votes))));
  const dawn = lines(timeline, '- 第1天公布死亡：1号', '- 1号猎人开枪带走4号',
    '### 公开事件时间线', '- 第1天1号公开身份为猎人');
  assert.throws(() => next(dawn), /DEATH_CONFLICT/);
  const earlier = read(king, '第1天白天投票', { DAY_VOTE: [2] }, { dead: [1, 4], history: election });
  const shot = read(king, '第2夜狼人行动', { WOLF_STRIKE: [2] }, { history: dawn, dead: [1, 4] }, earlier);
  assert.equal(shot.events.find(e => e.seat === 4).cause, 'shot');
  assert.throws(() => next(lines(timeline, '- 第1天投票放逐：4号'), dead), /DEATH_CONFLICT/);
  assert.throws(() => next(lines(timeline, '- 第1天投票放逐：1号', '- 1号猎人开枪带走4号',
    '### 公开事件时间线', '- 第1天1号公开身份为猎人')), /DEATH_CONFLICT/);
});

test('警选和夜间结算前名单仍含夜死者，普通发言后不能补称在场者当晨已经死亡', () => {
  const guard = { role: 'GUARD', selfSeat: 8 };
  const signup = read(guard, '第1天警长竞选报名', { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] }, {});
  const start = read(guard, '第2夜守卫行动', { GUARD_PASS: [] }, {});
  const day = (n, prior) => read(guard, '第' + n + '天白天发言', { DAY_SPEAK: [] },
    { dead: [1], history: lines(timeline, '- 第' + n + '天公布死亡：1号') }, prior);
  assert.equal(day(1, signup).events.at(-1).cause, 'night');
  assert.equal(day(2, start).events.at(-1).cause, 'night');
  const prior = read(guard, '第2天白天发言', { DAY_SPEAK: [] }, {});
  for (const n of [1, 2]) {
    assert.throws(() => read(guard, '第3夜守卫行动', { GUARD_PASS: [] },
      { dead: [1], history: lines(timeline, '- 第' + n + '天公布死亡：1号') }, prior), /DEATH_CONFLICT/);
  }
});
