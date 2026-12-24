import test from 'node:test';
import assert from 'node:assert/strict';
import { twelveSeats } from '../core/board.mjs';
import { readTwelvePublic } from '../adapters/dsh/twelve-public.mjs';

const dayOne = { day: 1, phase: 'day', primary: 'DAY_VOTE', selfSeat: 11 };
const nextNight = { day: 2, phase: 'night', primary: 'GUARD_ACT', selfSeat: 10 };
const lines = (...items) => items.flat().join('\n');
const noBadge = lines('### 公开事件时间线', '- 第1天警长竞选报名：上警无人',
  '- 第1天警长竞选结果：本局无警长(ALL_DECLINED)');
const campaign = lines('### 公开事件时间线', '- 第1天警长竞选报名：上警6号、10号、12号',
  '- 第1天警长竞选退水：6号退水');
const voters = [1, 2, 3, 4, 5, 7, 8, 9, 11];
const election = lines(campaign,
  voters.map((s, i) => '- 第1天警长竞选 ' + s + '号' + (i === 8 ? '弃票' : '投票给' + (i < 4 ? 10 : 12) + '号')),
  '- 第1天警长竞选警下投票票型：10号4票、12号4票');
const elect = lines('### 公开事件时间线', '- 第1天警长竞选报名：上警12号', '- 第1天警长竞选结果：12号当选警长');
const nightDeath = '### 公开死亡与放逐时间线';
const text = (s, sheriff = false) => '- 第1天' + (sheriff ? '警上' : '') + ' ' + s + '号公开发言原文：“我先听其余人的判断。”';
const speech = (...speakers) => lines('### 第1天白天公开发言原文', speakers.map(n => text(n)));
const history = (main, pk) => lines('### 公开票线', '- 第1天首次投票票型（谁投给谁）：' + main.join('、'),
  ...(pk ? ['- 第1天平票PK投票票型：' + pk.join('、')] : []));

test('警上同栏的 PK 发言在警下首投后，退水者不能改当选民', () => {
  const talks = lines('### 第1天警上公开发言原文', [10, 12, 6, 12, 10].map(n => text(n, true)));
  const context = { ...dayOne, primary: 'SHERIFF_VOTE', sheriffPk: true };
  const result = readTwelvePublic(lines(election, talks), context);
  assert.deepEqual(result.sheriffEntrants, [6, 10, 12]);
  assert.deepEqual(result.sheriffCandidates, [10, 12]);
  assert.equal(result.sheriffSeat, undefined);
  assert.equal(result.events.some(e => e.type === 'vote'), false);
  assert.deepEqual(result.events.slice(-2).map(e => [e.seat, e.sheriff, e.round]), [[12, true, 2], [10, true, 2]]);
  assert.equal(result.events.filter(e => e.type === 'sheriffVote' && e.target === null).length, 1);
  assert.throws(() => readTwelvePublic(election.replace('11号弃票', '6号弃票'), context));
  assert.throws(() => readTwelvePublic(election, { ...context, sheriffPk: false }), /FUTURE_EVENT/);
  assert.throws(() => readTwelvePublic(lines(election, talks, text(6, true)), context), /SPEECH_ACTOR/);
});

test('警长未知、明确无警长和已当选都能按原本字段重放', () => {
  for (const entry of ['', noBadge, elect, campaign]) {
    const record = readTwelvePublic(entry, dayOne);
    assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  }
});

test('时间线遗漏的出局只从核实名单的窗口起生效，不能靠未来名单补齐旧票', () => {
  const dead = [3, 4, 10];
  const alive = twelveSeats.filter(n => !dead.includes(n));
  const before = lines('### 公开事件时间线', '- 第1天警长竞选报名：上警8号、12号',
    '- 第1天3号白狼王翻牌自爆，带走4号', '- 第1天警长竞选结果：本局无警长(EXPLODE_SWALLOWED)');
  const second = { ...nextNight, selfSeat: 8, dead, alive };
  const previous = { ...second, ...readTwelvePublic(before, second) };
  assert.deepEqual(previous.events.at(-1), {
    type: 'rosterExit', day: 2, phase: 'night', seat: 10, beforeVote: true, beforeNight: true,
  });
  const after = lines(nightDeath, '- 第2天投票放逐：11号', '### 公开票线',
    '- 第2天票型（谁投给谁）：' + alive.map(n => n + '号->11号').join('、'), before);
  const third = { ...second, day: 3, dead: [...dead, 11], alive: alive.filter(n => n !== 11) };
  const { events } = readTwelvePublic(after, { ...third, previous });
  assert.equal(events.filter(e => e.type === 'rosterExit').length, 1);
  assert.equal(events.some(e => e.type === 'death' && e.seat === 10), false);
  assert.throws(() => readTwelvePublic(after, third), /PUBLIC_BALLOT_INCOMPLETE/);
  assert.throws(() => readTwelvePublic(after, { ...third, previous, dead: [3, 4, 11] }), /DEATH_CONFLICT/);
  assert.throws(() => readTwelvePublic(lines(nightDeath, '- 第3天公布死亡：10号', before),
    { ...third, previous, phase: 'day', primary: 'DAY_SPEAK' }), /DEATH_CONFLICT/);
});

test('夜间结算前的名单排除同夜死亡，首夜遗言的名单允许稍后补出同夜死讯', () => {
  const alive = twelveSeats.filter(s => s !== 10);
  for (const primary of ['GUARD_PASS', 'WOLF_STRIKE', 'WITCH_SKIP_SAVE', 'SEER_CHECK']) {
    const turn = { ...nextNight, selfSeat: 11, primary, dead: [10], alive };
    const previous = { ...turn, ...readTwelvePublic('', turn) };
    const day = { ...dayOne, day: 2, dead: [10], alive, previous };
    assert.equal(readTwelvePublic('', day).events[0].beforeNight, true);
    assert.throws(() => readTwelvePublic(lines(nightDeath, '- 第2天公布死亡：10号'), day), /DEATH_CONFLICT/);
    assert.equal(readTwelvePublic(lines(nightDeath, '- 第1天公布死亡：10号'), day).events[0].cause, 'night');
  }
  const words = { ...nextNight, day: 1, primary: 'LAST_WORD', selfSeat: 12, dead: [12], alive: twelveSeats.slice(0, 11) };
  const previous = { ...words, ...readTwelvePublic(elect, words) };
  assert.equal(Object.hasOwn(previous.events.find(e => e.type === 'rosterExit'), 'beforeNight'), false);
  const badge = { ...words, day: null, phase: null, primary: 'SHERIFF_BADGE', previous };
  const later = readTwelvePublic(lines(nightDeath, '- 第1天公布死亡：12号'), badge);
  assert.equal(later.events.at(-1).cause, 'night');
});

test('选警先于首夜死讯，死亡的警下选民有票。平票重投与放逐票隔离', () => {
  const done = lines(nightDeath, '- 第1天公布死亡：11号', election,
    voters.map(s => '- 第1天警长竞选PK重投 ' + s + '号投票给12号'),
    '- 第1天警长竞选PK投票票型：12号9票', '- 第1天警长竞选结果：12号当选警长');
  const { events, sheriffSeat } = readTwelvePublic(done, { ...dayOne, selfSeat: 1 });
  assert.equal(sheriffSeat, 12);
  assert.equal(events.at(-1).type, 'death');
  assert.equal(events.filter(e => e.type === 'sheriffVote' && e.seat === 11 && e.round === 2).length, 1);
  assert.throws(() => readTwelvePublic(done.replace('12号当选', '10号当选'), dayOne), /PUBLIC_ELECTION/);
  assert.throws(() => readTwelvePublic(done.replace('12号9票', '12号8票'), dayOne), /PUBLIC_TALLY/);
});

test('重复传徽后使用当次放逐前的警长计票，撕毁后无警长', () => {
  const ballots = twelveSeats.slice(0, 11).map(n => n + '号' + (n < 10 ? '弃票' : n === 10 ? '->11号' : '->10号'));
  const data = lines(nightDeath, '- 第1天公布死亡：12号', '- 第1天投票放逐：11号', '- 第2天公布死亡：8号',
    history(ballots), '- 第1天得票：11号1.5票、10号1票', elect, '- 第1天警徽：警徽传给10号',
    '- 第1天白天发言顺序：警长归票方向LEFT');
  const context = { ...dayOne, day: 2, selfSeat: 1 };
  assert.throws(() => readTwelvePublic(data, { primary: 'SHERIFF_BADGE', selfSeat: 10, day: null }), /PUBLIC_BADGE/);
  const later = data.replace('第2天公布死亡：8号', '第2天公布死亡：10号');
  const badge = readTwelvePublic(later, { primary: 'SHERIFF_BADGE', selfSeat: 10, day: null });
  assert.equal(badge.sheriffSeat, 10);
  assert.equal(readTwelvePublic(lines(later, '- 第2天警徽：警徽传给8号'), context).sheriffSeat, 8);
  assert.equal(readTwelvePublic(lines(later, '- 第2天警徽：警徽被撕毁'), context).sheriffSeat, null);
  assert.throws(() => readTwelvePublic(lines(later, '- 第2天警徽：警徽传给11号'), context), /PUBLIC_BADGE/);
  assert.throws(() => readTwelvePublic(data.replace('11号1.5票', '11号1票'), context), /PUBLIC_TALLY/);
});


test('放逐 PK 同栏重复席位按得票验证，超时不计主动弃票，无效投票不产生身份事实', () => {
  const first = twelveSeats.map(n => n + '号' + (n < 3 ? '->10号' : n < 5 ? '->11号' : n === 12 ? '超时未投票' : '弃票'));
  const data = lines(history(first), '- 第1天得票：10号2票、11号2票', noBadge, speech(...twelveSeats, 11, 10));
  const result = readTwelvePublic(data, { ...dayOne, pk: true, selfSeat: 4 });
  assert.deepEqual(result.pkSeats, [10, 11]);
  assert.deepEqual(result.events.slice(-2).map(e => [e.seat, e.round]), [[11, 2], [10, 2]]);
  assert.equal(result.events.filter(e => e.type === 'missedVote').length, 1);
  assert.equal(result.events.filter(e => e.type === 'vote' && e.target === null).length, 7);
  assert.throws(() => readTwelvePublic(data, dayOne), /FUTURE_EVENT/);
  assert.throws(() => readTwelvePublic(data.replace('、12号超时未投票', ''), nextNight), /INCOMPLETE/);
  assert.throws(() => readTwelvePublic(data.replace('12号超时未投票', '11号弃票'), nextNight), /DUPLICATE_VOTE/);
  const pk = twelveSeats.filter(s => ![10, 11].includes(s)).map(s => s === 2 ? '第1天平票PK 2号异常未投票' : s + '号弃票');
  const after = lines(history(first, pk), noBadge, '- 第1天全员弃票，无人出局');
  const ballots = readTwelvePublic(after, nextNight).events;
  assert.equal(ballots.find(e => e.type === 'missedVote' && e.round === 2).outcome, 'error');
  assert.throws(() => readTwelvePublic(after.replace('第1天平票PK 2号', '第2天平票PK 2号'), nextNight));
});

test('首夜与放逐遗言同名，按死亡链定位。枪杀不为受害者补身份', () => {
  const data = lines(nightDeath, '- 第1天公布死亡：11号', '- 11号猎人开枪带走12号', '- 第1天投票放逐：8号',
    noBadge, '- 第1天11号公开身份为猎人', '### 第1天白天遗言公开发言原文', '- 第1天 11号遗言原文：“这一步我拿不准。”',
    '- 第1天 12号遗言原文：“听听8号。”', speech(8), '### 第1天白天遗言公开发言原文',
    '- 第1天 8号遗言原文：“请回看投票。”', '- 已公开身份的猎人：11号。', '- 已公布夜间死亡：11号、12号。');
  const { events } = readTwelvePublic(data, nextNight);
  assert.deepEqual(events.filter(e => e.type === 'reveal').map(e => e.seat), [11]);
  assert.deepEqual(events.filter(e => e.lastWord).map(e => [e.seat, e.phase]), [[11, 'night'], [12, 'night'], [8, 'day']]);
  assert.equal(events.find(e => e.type === 'death' && e.seat === 12).cause, 'shot');
  assert.throws(() => readTwelvePublic(data.replace('已公开身份的猎人：11号', '已公开身份的猎人：12号'), nextNight));
  assert.throws(() => readTwelvePublic(data, { ...dayOne, primary: 'HUNTER_SHOOT' }));
});

test('竞选期间自爆带走猎人，尚未询问时不能看到射击结果。吞徽链没有遗言', () => {
  const data = lines(campaign, '- 第1天12号白狼王翻牌自爆，带走9号', '- 第1天9号公开身份为猎人',
    '### 第1天警上公开发言原文', text(6, true));
  const hunter = { ...dayOne, primary: 'HUNTER_SHOOT', selfSeat: 9 };
  const { events } = readTwelvePublic(data, hunter);
  assert.deepEqual(events.filter(e => e.type === 'reveal').map(e => e.role), ['WHITE_WOLF_KING', 'HUNTER']);
  assert.deepEqual(events.filter(e => e.type === 'death').map(e => e.cause), ['selfDestruct', 'explode']);
  assert.throws(() => readTwelvePublic(lines(nightDeath, '- 9号猎人选择不开枪', data), hunter), /HUNTER_RESULT/);
  assert.throws(() => readTwelvePublic(lines(data, '### 第1天白天遗言公开发言原文',
    '- 第1天 9号遗言原文：“我已经出局。”'), nextNight), /LAST_WORD/);
});

test('引文中相似字段只作为发言内容，平安夜无法确认守卫动向', () => {
  const quote = lines('昨天记录写道', '### 公开事件时间线', '- 第1天11号公开身份为猎人');
  const data = lines(nightDeath, '- 第1天黎明：平安夜，无公开死亡。', noBadge,
    '### 第1天白天公开发言原文', '- 第1天 10号公开发言原文：“' + quote.replaceAll('\n', '\uE000') + '”',
    '- 第1天 12号公开发言原文：“系统超时未发言”');
  const { events } = readTwelvePublic(data, dayOne);
  assert.equal(events.find(e => e.type === 'speech').text, quote);
  assert.equal(events.at(-1).type, 'missedSpeech');
  assert.equal(events.some(e => ['death', 'reveal', 'guard'].includes(e.type)), false);
  assert.throws(() => readTwelvePublic(lines(data, '### 公开死亡与放逐时间线', '- 第1天公布死亡：9号'), dayOne));
  assert.throws(() => readTwelvePublic(lines('### 公开死亡与放逐时间线', '- 第1天4号公开身份为猎人'), dayOne));
  assert.throws(() => readTwelvePublic(data, { ...nextNight, day: 1 }), /FUTURE_EVENT/);
  assert.throws(() => readTwelvePublic(data.replace('第1天黎明', '第2天黎明'), dayOne), /FUTURE_EVENT/);
});
