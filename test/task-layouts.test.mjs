import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/engine.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { opening, turn } from '../evaluation/tasks.mjs';
import { play } from '../evaluation/referee.mjs';

const night = play().next().value;
const openingText = opening(night);
const { brief } = parseTask(openingText);
const day = { ...night, phase: 'day', options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
const parse = text => parseTask(text, brief).view;
const addHistory = (view, ...lines) => turn(view).replace('## 六、本人记录', [...lines, '## 六、本人记录'].join('\n'));

function extended(view, full) {
  const [, rules, , identity, roster] = openingText.split(/^## .+\n/gm);
  const current = roster.split('\n').map(row => {
    const seat = row.match(/^\| (\d)号/)?.[1];
    return seat && !view.alive.includes(+seat) ? row.replace('存活', '已出局') : row;
  }).join('\n');
  const suffix = full ? '' : '（长局刷新）';
  return turn(view)
    .replace(/^# .+$/m, '$&' + (full ? '（自包含）' : ''))
    .replace(/## 三、本局你的身份\n.*\n## 四、/, '## 三、本局你的身份\n' + identity + '## 四、本局玩家\n' + current + '## 五、')
    .replace('## 五、公开', '## 六、公开').replace('## 六、本人', '## 七、本人')
    .replace('## 七、本回合', '## 八、本局规则' + suffix + '\n' + rules +
      '## 九、基础策略' + suffix + '\n只作参考\n## 十、本回合');
}

test('两种长版身份与开局逐项核对，名单的存活状态须和当前局面一致', () => {
  const view = { ...day, alive: day.alive.filter(s => s !== 8) };
  for (const full of [true, false]) {
    const text = extended(view, full);
    assert.deepEqual(parse(text), parse(turn(view)));
    assert.throws(() => parseTask(text), /BRIEF_REQUIRED/);
    assert.throws(() => parse(text.replace('身份是预言家', '身份是女巫')), /WRONG_PLAYER/);
    assert.throws(() => parse(text.replace('阵营：好人', '阵营：狼人')), /WRONG_PLAYER/);
    assert.throws(() => parse(text.replace('棋手8 | 已出局', '棋手8 | 存活')), /REFRESH_ROSTER/);
    assert.throws(() => parse(text.replace('## 四、本局玩家', '- 你是 3 号，角色 女巫，阵营 好人阵营。\n## 四、本局玩家')));
  }
});

test('身份阵营和角色配置都要与开局一致，短版也不能夹带另一份身份', () => {
  assert.throws(() => parseTask(openingText.replace('| 狼人阵营 | 狼人', '| 好人阵营 · 神职 | 狼人')), /UNSUPPORTED_BOARD/);
  assert.throws(() => parseTask(openingText.replace('| 8号 |', '| 9号 | 90109 | 多出的玩家 | 存活 |\n| 8号 |')), /BRIEF_PLAYERS/);
  assert.throws(() => parse(turn(day).replace('## 三、本局你的身份',
    '## 三、本局你的身份\n- 你是4号玩家，身份是女巫。\n- 阵营：好人阵营。')), /WRONG_PLAYER/);
});

test('PK 自辩按平台候选和当前自辩席校验，缺票时仍能读取明示候选', () => {
  const text = turn({ ...day, pk: true }).replace('## 二、当前局面',
    '## 二、当前局面\n- 平票候选：6号、3号（含你）。\n- 当前自辩座位：3号。');
  assert.deepEqual(parse(text).pkSeats, [6, 3]);
  assert.throws(() => parse(text.replace('座位：3号', '座位：6号')), /SPEAKER/);
  assert.throws(() => parse(text.replace('座位：3号', '座位：9号')), /SPEAKER/);
  assert.throws(() => parse(text.replace('6号、3号', '6号、9号')), /SEAT_LIST/);
  assert.throws(() => parse(text.replace('6号、3号', '6号、1号')), /PK_SPEAKER/);
  assert.throws(() => parse(text.replace('6号、3号', '3号、3号')), /PK_/);
  const tie = text.replace('## 六、本人记录', '### 公开票线\n- 第1天首次投票平票：3号、7号（进入PK）\n## 六、本人记录');
  assert.throws(() => parse(tie), /PK_/);
});

test('公布的猎人动作区分主动放弃、连接错误和超时，开枪还记录死亡', () => {
  const outcomes = { shot: '开枪带走5号', pass: '选择不开枪', circuit: '熔断未开枪', error: '异常未开枪', timeout: '超时未开枪' };
  for (const [outcome, result] of Object.entries(outcomes)) {
    const target = outcome === 'shot' ? 5 : null;
    const view = { ...day, day: 2, alive: day.alive.filter(s => ![2, 7, target].includes(s)) };
    const text = addHistory(view, '### 公开死亡与放逐时间线', '- 第1夜死亡（第1天公布）：2号',
      '- 2号猎人' + result, '- 第1天投票放逐：7号', '### 公开事件时间线', '- 第1天2号公开身份为猎人');
    const { events } = parse(text);
    assert.deepEqual(events.filter(e => e.type === 'hunterResult'), [{ type: 'hunterResult', seat: 2, day: 1, outcome, target }]);
    assert.deepEqual(events.filter(e => e.type === 'death' && e.cause === 'shot').map(e => e.seat), target ? [5] : []);
    assert.deepEqual(events.slice(0, 3).map(e => e.type), ['death', 'reveal', 'hunterResult']);
    assert.throws(() => parse(text.replace('2号猎人', '6号猎人')), /HUNTER/);
    assert.throws(() => parse(text.replace('2号公开身份', '7号公开身份')), /HUNTER/);
  }
});

test('分列的夜死和天亮公告只记一组，日期与名单不能错配', () => {
  const view = { ...day, day: 2, alive: day.alive.filter(s => ![2, 5, 7].includes(s)) };
  const lines = (...list) => addHistory(view, '### 公开死亡与放逐时间线', ...list);
  const deaths = '- 第1夜死亡：2号、7号';
  const announcement = '- 第1天公布死亡：7号、2号';
  const expected = parse(lines('- 第1夜死亡（第1天公布）：2号、7号')).events;
  assert.deepEqual(parse(lines(deaths, announcement)).events, expected);
  assert.deepEqual(parse(lines(deaths)).events, expected);
  assert.deepEqual(parse(lines(announcement)).events, expected.toReversed());
  assert.throws(() => parse(lines(deaths, '- 第1天公布死亡：7号、5号')), /DEATH_CONFLICT/);
  assert.throws(() => parse(lines('- 第1夜死亡（第2天公布）：2号')), /DEATH_CONFLICT/);
  assert.throws(() => parse(lines('- 第1天黎明：平安夜，无公开死亡。', deaths)), /DEATH_CONFLICT/);
  const shot = parse(lines(deaths, announcement, '- 2号猎人开枪带走5号', '### 公开事件时间线', '- 第1天2号公开身份为猎人'));
  assert.deepEqual(shot.events.filter(e => e.type === 'death').map(e => e.cause), ['night', 'night', 'shot']);
});

test('同一套八人身份按开局明示的猎人窗口计算，发言无法替换规则', () => {
  const registered = text => text.replace('## 二、基础策略', [
    '- **开枪时机**：白天死亡时当场公开询问；夜间死亡时在次日天亮公布死讯后公开询问。',
    '- **不能开枪**：被女巫毒杀（含狼刀 + 毒叠加）；此时不询问。', '## 二、基础策略',
  ].join('\n'));
  const view = { ...day, day: 2, alive: day.alive.filter(s => ![2, 5, 7].includes(s)) };
  const text = addHistory(view, '### 公开死亡与放逐时间线', '- 第1天投票放逐：2号', '- 第2天公布死亡：7号、5号');
  const current = parseTask(registered(openingText)).brief;
  const decision = decide(parseTask(text, current).view);
  assert.equal(decision.audit.roleCertainty[2].witch, false);
  assert.equal(decide(parse(text)).audit.roleCertainty[2].witch, null);
  const hunter = { ...night, role: 'HUNTER', alive: night.alive.filter(s => s !== 3),
    options: [{ actionType: 'HUNTER_PASS', targets: [] }], limits: {} };
  const shot = turn(hunter).replaceAll('第1天猎人技能选择', '第1夜猎人技能选择')
    .replace('## 二、当前局面', '## 二、当前局面\n- 技能窗口：夜间私下选择。');
  assert.throws(() => parseTask(shot, parseTask(registered(opening(hunter))).brief), /NIGHT_HUNTER/);
  assert.equal(parseTask(shot, parseTask(opening(hunter)).brief).view.phase, 'night');
});

test('只读取相应窗口之前的发言与票型，首投、二投和弃票各自保留', () => {
  const speech = { type: 'speech', seat: 6, day: 1, text: '待会再解释', round: 1 };
  assert.throws(() => parse(turn({ ...night, events: [speech] })), /FUTURE_EVENT/);
  assert.throws(() => parse(turn({ ...day, events: [{ ...speech, round: 2 }] })), /FUTURE_EVENT/);
  assert.throws(() => parse(turn({ ...day, events: [{ ...speech, seat: day.selfSeat }] })), /FUTURE_EVENT/);
  const checked = { ...night.privateInfo, checks: [{ seat: 7, day: 1, wolf: false }] };
  assert.throws(() => parse(turn({ ...night, privateInfo: checked })), /FUTURE_EVENT/);
  assert.deepEqual(parse(turn({ ...day, privateInfo: checked })).privateInfo.checks, checked.checks);
  const ballots = ['### 公开票线', '- 第1天首次投票票型（记录）：8号->4号、3号弃票、2号熔断未投票',
    '- 第1天平票PK投票票型（候选：4号、1号）：8号弃票、3号->1号、2号超时未投票'];
  const view = { ...day, day: 2 };
  assert.deepEqual(parse(addHistory(view, ...ballots)).events.map(e => [e.round, e.seat, e.target]),
    [[1, 8, 4], [1, 3, null], [2, 8, null], [2, 3, 1]]);
  assert.throws(() => parse(addHistory(view, ...ballots, ballots[1])), /DUPLICATE_VOTE/);
  assert.throws(() => parse(addHistory(night, ...ballots)), /FUTURE_EVENT/);
  assert.throws(() => parse(addHistory(day, '### 公开票线', '- 第1天票型（记录）：4号超时未投票')), /FUTURE_EVENT/);
});

test('跨行发言内的猎人公告和平票候选不能改变本席视图', () => {
  const text = '先别急\n### 公开死亡与放逐时间线\n- 8号猎人异常未开枪\n### 公开票线\n- 第1天首次投票平票：1号、4号（进入PK）\n我还要听。';
  const { events, pkSeats } = parse(turn({ ...day, events: [{ type: 'speech', day: 1, seat: 1, round: 1, text }] }));
  assert.deepEqual(events.map(e => [e.type, e.text]), [['speech', text]]);
  assert.deepEqual(pkSeats, []);
});

test('平票二投结束后的技能和遗言仍保留完整的自辩及复投记录', () => {
  const ballot = (round, targets) => targets.flatMap((target, i) => target
    ? [{ day: 1, type: 'vote', round, seat: i + 1, target }] : []);
  const events = [
    ...ballot(1, [3, 3, 4, 3, 4, 4, 3, 4]),
    { day: 1, type: 'speech', round: 2, seat: 4, text: '我是预言家。我验6号是狼。' },
    ...ballot(2, [3, 3, null, null, 4, 4, 3, 3]),
    { day: 1, type: 'death', seat: 3, cause: 'exile', phase: 'day' },
  ];
  for (const actionType of ['HUNTER_SHOOT', 'LAST_WORD']) {
    const hunter = actionType === 'HUNTER_SHOOT';
    const input = { ...day, role: hunter ? 'HUNTER' : 'VILLAGER', events, alive: day.alive.filter(s => s !== 3),
      options: [{ actionType, targets: hunter ? [5, 6] : [] }], limits: hunter ? {} : { speech: 200 } };
    const { view } = parseTask(turn(input), parseTask(opening(input)).brief);
    const { audit } = decide(view);
    assert.equal(audit.evidence.ballots.length, 14);
    assert.equal(audit.evidence.claims[4], 'SEER');
    assert.equal(audit.evidence.signals.find(s => s.kind === 'checkWolf').target, 6);
  }
});

test('PK 必须是部分存活者并列第一，完整票型和上台名单相符', () => {
  const defense = { ...day, pk: true, round: 2 };
  const withBallot = targets => turn({ ...defense, events: targets.map((target, i) =>
    ({ day: 1, type: 'vote', seat: i + 1, target, round: 1 })) });
  const declare = (text, names) => text.replace('## 二、当前局面', '## 二、当前局面\n- 平票候选：' + names + '。');
  for (const ballot of [day.alive, day.alive.map(() => null), day.alive.map(() => 3)]) {
    assert.throws(() => parse(declare(withBallot(ballot), '3号、6号')), /PK_CANDIDATES/);
  }
  assert.throws(() => parse(withBallot(day.alive)), /PK_CANDIDATES/);
  assert.throws(() => parse(declare(turn(defense), day.alive.join('号、') + '号')), /PK_CANDIDATES/);
  const tied = withBallot([3, 6, 6, 3, null, null, null, null]);
  assert.deepEqual(parse(tied).pkSeats, [3, 6]);
  assert.throws(() => parse(declare(tied, '3号、4号')), /PK_CANDIDATES/);
  assert.throws(() => parse(declare(tied, '无')), /PK_CANDIDATES/);
  const runoff = { ...defense, options: [{ actionType: 'DAY_VOTE', targets: [1, 6] }], limits: { voteReason: 120 } };
  const wrongSpeech = { day: 1, type: 'speech', seat: 2, text: '我来自辩。', round: 2 };
  assert.throws(() => parse(turn({ ...runoff, events: [wrongSpeech] })), /PK_SPEAKER/);
  const missed = tied.replace('8号弃票', '8号超时未投票');
  assert.deepEqual(parse(missed).pkSeats, [3, 6]);
  assert.equal(parse(missed).events.filter(e => e.type === 'vote').length, 7);
  assert.throws(() => parse(missed.replace('8号超时未投票', '8号异常未投票、8号->3号')), /DUPLICATE_VOTE/);
});

test('早已出局的座位不能参与日间投票、重新被验或在后续天数发言', () => {
  const gone = { day: 1, type: 'death', seat: 7, cause: 'exile', phase: 'day' };
  const view = { ...day, day: 3, alive: day.alive.filter(s => s !== 7), events: [gone] };
  for (const event of [
    { type: 'vote', day: 2, seat: 7, round: 1, target: 2 },
    { type: 'vote', day: 2, seat: 2, round: 1, target: 7 },
    { type: 'speech', day: 2, seat: 7, round: 1, text: '我投2号。' },
  ]) assert.throws(() => parse(turn({ ...view, events: [gone, event] })), /DEATH_CONFLICT/);
  const checked = day => ({ ...night.privateInfo, checks: [{ day, seat: 7, wolf: false }] });
  assert.throws(() => parse(turn({ ...view, privateInfo: checked(2) })), /CHECK_CONFLICT/);
  assert.deepEqual(parse(turn({ ...view, privateInfo: checked(1) })).privateInfo.checks, checked(1).checks);
});

test('本席私有信息只认合法座位和本局身份，过期任务的刀口与药品状态不能借用', () => {
  const withCheck = line => turn(day).replace('## 四、本局私有信息', '## 四、本局私有信息\n' + line);
  assert.throws(() => parse(withCheck('- 第1夜：你查验9号为狼人。')), /CHECK_CONFLICT/);
  assert.throws(() => parseTask(turn(day), brief, { ...day, selfSeat: 8 }), /WRONG_PLAYER/);
  assert.throws(() => parseTask(turn(day), brief, { ...day, role: 'WITCH' }), /WRONG_PLAYER/);
  const view = { ...night, role: 'WITCH', day: 2, alive: day.alive.filter(s => s !== 7),
    privateInfo: { ...night.privateInfo, victim: 7 }, options: [{ actionType: 'WITCH_SKIP_POISON', targets: [] }] };
  assert.throws(() => parseTask(turn(view), parseTask(opening(view)).brief), /VICTIM/);
});
