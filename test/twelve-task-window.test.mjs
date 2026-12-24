import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTask } from '../adapters/dsh/task.mjs';
import { twelveSeats } from '../core/board.mjs';
import { inWindow } from '../core/visibility.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const guard = { role: 'GUARD', selfSeat: 11 };
const hunter = { role: 'HUNTER', selfSeat: 11 };
const wolf = { role: 'WOLF', selfSeat: 11, teammates: [1, 2, 10] };
const ask = { HUNTER_SHOOT: [1, 12], HUNTER_PASS: [] };
const action = (player, stage, options, extra, prev) => parseTask(turn(player, stage, options, extra),
  parseTask(opening(player)).brief, prev);
const shoot = (extra, day = 1) => action(hunter, '第' + day + '天猎人技能选择', ask, extra).view;
const night = '- 触发原因：你已在夜间出局。';
const explosion = '- 触发原因：你被白狼王自爆带走。';
const exile = '- 触发原因：你被白天投票放逐。';
const publicNight = '### 公开死亡与放逐时间线\n- 第1天公布死亡：11号';
const reveal = '- 第1天11号公开身份为猎人';
const swallowed = [
  '### 公开事件时间线', '- 第1天警长竞选报名：上警6号、8号', '- 第1天8号白狼王翻牌自爆，带走2号',
  '- 第1天警长竞选结果：本局无警长(EXPLODE_SWALLOWED)',
].join('\n');

test('竞选自爆取消首夜遗言与当天普通发言放逐，仍处理应触发的猎人和下一夜', () => {
  const history = publicNight + '\n' + swallowed;
  const dead = [2, 8, 11];
  const board = '- 当前发表遗言：11号。\n- 遗言阶段：首夜遗言。';
  assert.throws(() => action(guard, '第1夜出局遗言', { LAST_WORD: [] }, { history, dead, board }), /LAST_WORD_WINDOW/);
  const alive = { ...guard, selfSeat: 12 };
  const extra = { history, dead };
  assert.throws(() => action(alive, '第1天白天发言', { DAY_SPEAK: [] }, extra), /DAY_WINDOW/);
  assert.throws(() => action(alive, '第1天白天投票', { DAY_VOTE: [1] }, extra), /DAY_WINDOW/);
  assert.equal(action(alive, '第2夜守卫行动', { GUARD_PASS: [] }, extra).view.day, 2);
  assert.equal(shoot({ board: night, dead, history: history + '\n' + reveal }).role, 'HUNTER');
});

test('白狼王在放逐 PK 发言期带走猎人，已发生的自辩与未发言标记均可见', () => {
  const before = [
    '### 公开事件时间线', '- 第1天警长竞选报名：上警无人', '- 第1天警长竞选结果：本局无警长(ALL_DECLINED)',
    '- 第1天8号白狼王翻牌自爆，带走11号', reveal, '### 公开票线',
    '- 第1天首次投票票型（谁投给谁）：' + twelveSeats.map(s => s + '号->' + (s % 2 ? 9 : 10) + '号').join('、'),
    '### 第1天白天公开发言原文', ...twelveSeats.map(s => '- 第1天 ' + s + '号公开发言原文：“我先听听。”'),
  ];
  for (const entry of ['请先投10号。', '系统超时未发言']) {
    const history = [...before, '- 第1天 9号公开发言原文：“' + entry + '”'].join('\n');
    const view = shoot({ history, dead: [8, 11], board: explosion });
    assert.equal(view.pk, false);
    assert.equal(view.round, 2);
    const spoken = view.events.find(e => !e.sheriff && e.round === 2);
    assert.equal(spoken.seat, 9);
    assert.ok(inWindow(view, spoken));
  }
});

test('竞选 PK 二轮不计入放逐进度', () => {
  const voters = twelveSeats.filter(s => ![8, 9].includes(s));
  const history = [
    '### 公开事件时间线', '- 第1天警长竞选报名：上警8号、9号',
    ...voters.map((s, i) => '- 第1天警长竞选 ' + s + '号投票给' + (i % 2 ? 8 : 9) + '号'),
    '- 第1天8号白狼王翻牌自爆，带走11号', reveal, '### 第1天警上公开发言原文',
    ...[8, 9, 9].map(s => '- 第1天警上 ' + s + '号公开发言原文：“我希望当选。”'),
  ].join('\n');
  const view = shoot({ history, dead: [8, 11], board: explosion });
  assert.equal(view.round, 1);
  assert.equal(view.events.filter(e => e.sheriff && e.round === 2 && inWindow(view, e)).length, 1);
});

test('被猎人开枪带走时追溯开枪起因，白狼王自爆链没有遗言，放逐链仍能发言', () => {
  const end = dead => action(guard, '第1天白天出局遗言', { LAST_WORD: [] }, {
    dead, board: '- 当前发表遗言：11号。',
    history: [
      '### 公开死亡与放逐时间线', '- 第1天黎明：平安夜，无公开死亡。',
      ...(!dead.includes(8) ? ['- 第1天投票放逐：2号'] : []),
      '- 2号猎人开枪带走11号', '### 公开事件时间线', '- 第1天警长竞选报名：上警无人',
      '- 第1天警长竞选结果：本局无警长(ALL_DECLINED)',
      ...(dead.includes(8) ? ['- 第1天8号白狼王翻牌自爆，带走2号'] : []),
      '- 第1天2号公开身份为猎人',
    ].join('\n'),
  });
  assert.throws(() => end([8, 2, 11]), /LAST_WORD_WINDOW/);
  assert.equal(end([2, 11]).view.options[0].actionType, 'LAST_WORD');
});

const lastWords = seat => ['### 第1天白天遗言公开发言原文', `- 第1天 ${seat}号遗言原文：“请大家回看我的判断。”`];
const finalWords = (person, period, dead, records) => action(person, `第1${period}出局遗言`, { LAST_WORD: [] }, {
  board: '- 当前发表遗言：11号。' + (period === '夜' ? '\n- 遗言阶段：首夜遗言。' : ''),
  dead, history: records.join('\n'),
}).view.events.filter(e => e.lastWord).map(e => e.seat);

test('首夜公开询枪的猎人先遗言，未公开的毒死猎人与其他夜死者按席号升序', () => {
  const pair = (seat, ...result) => [publicNight + '、' + seat + '号', ...result, ...lastWords(seat)];
  const pass = ['- 11号猎人选择不开枪', '### 公开事件时间线', reveal];
  assert.throws(() => finalWords(hunter, '夜', [2, 11], pair(2, ...pass)), /FUTURE_EVENT/);
  assert.deepEqual(finalWords(hunter, '夜', [2, 11], pair(2)), [2]);
  assert.throws(() => finalWords(guard, '夜', [11, 12], pair(12)), /FUTURE_EVENT/);
  assert.deepEqual(finalWords(guard, '夜', [11, 12], pair(12, '- 12号猎人选择不开枪',
    '### 公开事件时间线', '- 第1天12号公开身份为猎人')), [12]);
});

test('同批被枪杀者最后遗言，放逐窗口可见首夜遗言，缺少前文不补写', () => {
  const dawn = [publicNight + '、12号', '- 12号猎人开枪带走2号',
    '### 公开事件时间线', '- 第1天12号公开身份为猎人'];
  assert.throws(() => finalWords(guard, '夜', [2, 11, 12], [...dawn, ...lastWords(2)]), /FUTURE_EVENT/);
  assert.deepEqual(finalWords(guard, '夜', [2, 11, 12], dawn), []);
  const voted = (person, shooter, target, prior = []) => finalWords(person, '天白天', [1, 2, 11], [
    '### 公开死亡与放逐时间线', '- 第1天公布死亡：1号', `- 第1天投票放逐：${shooter}号`,
    `- ${shooter}号猎人开枪带走${target}号`, '### 公开事件时间线', `- 第1天${shooter}号公开身份为猎人`,
    ...lastWords(1), ...prior,
  ]);
  assert.deepEqual(voted(hunter, 11, 2), [1]);
  assert.throws(() => voted(hunter, 11, 2, lastWords(2)), /FUTURE_EVENT/);
  assert.deepEqual(voted(guard, 2, 11, lastWords(2)), [1, 2]);
});

test('任务栏绝对截止允许行内空格，重复和非法值不能降为未知', () => {
  const parse = request => action(guard, '第1夜守卫行动', { GUARD_PASS: [] }, {
    request, personal: '- deadlineEpochMs：2',
  }).deadlineMs;
  assert.equal(parse('- deadlineEpochMs： 1'), 1);
  assert.equal(parse('- deadlineEpochMs：1  \n请回复。'), 1);
  assert.equal(parse('- deadlineEpochMs： \t 9000\t'), 9000);
  assert.equal(parse('本轮没有提供绝对截止。'), null);
  for (const field of ['- deadlineEpochMs： 1\n- deadlineEpochMs：2', '- deadlineEpochMs：2\n- deadlineEpochMs：2',
    '- deadlineEpochMs：', '- deadlineEpochMs：\n1', '- deadlineEpochMs：1ms', '- deadlineEpochMs：9007199254740992']) {
    assert.throws(() => parse(field), /DEADLINE/);
  }
});

test('猎人技能核对当前死讯、翻牌和触发原因，即使名单本身无冲突', () => {
  const history = publicNight + '\n### 公开事件时间线\n' + reveal;
  const dead = [11];
  assert.equal(shoot({ history, dead, board: night }).selfSeat, 11);
  assert.throws(() => shoot({ history, dead, board: explosion }), /HUNTER_TRIGGER/);
  assert.throws(() => shoot({ history, dead, board: night + '\n' + exile }), /HUNTER_TRIGGER/);
  assert.throws(() => shoot({ history: '', dead, board: night }), /HUNTER_RESULT/);
  assert.throws(() => shoot({ history: publicNight, dead, board: night }));
  assert.throws(() => shoot({ history, dead, board: night }, 2));
  const daytime = history.replace('公布死亡', '投票放逐');
  assert.equal(shoot({ history: daytime, dead, board: exile }).selfSeat, 11);
  assert.throws(() => shoot({ history: daytime, dead, board: night }), /HUNTER_TRIGGER/);
});

test('开局和回合私有信息都核验本席职业，狼队成员也不能收到预言家和女巫字段', () => {
  for (const player of [guard, wolf]) {
    for (const hidden of ['- 你本人就是预言家；查验只能得到好人/狼人阵营结果。', '- 你当前的药瓶状态：解药可用；毒药可用。',
      '### 女巫药品状态（当前）\n- 解药：仍可用。\n- 毒药：仍可用。', '- 开局时：解药可用；毒药可用。',
      '- 你是白狼王，属于狼人阵营。', '- 你此前的记录：第1夜查验3号为狼人。']) {
      assert.throws(() => parseTask(opening(player).replace('## 六、本局行动方式', hidden + '\n## 六、本局行动方式')));
      assert.throws(() => action(player, '第1天白天投票', { DAY_VOTE: [1] }, { hidden }));
    }
  }
  assert.throws(() => parseTask(opening(wolf).replace('## 六、本局行动方式', '- 开局时：上晚守人：无。\n## 六、本局行动方式')));
  const identity = '- 你本人就是预言家；查验只能得到好人/狼人阵营结果。';
  assert.throws(() => parseTask(opening(guard).replace('## 四、本局玩家', identity + '\n## 四、本局玩家')), /PRIVATE_ROLE/);
  const text = turn(guard, '第1夜守卫行动', { GUARD_PASS: [] });
  assert.throws(() => parseTask(text.replace('## 四、本局私有信息', identity + '\n## 四、本局私有信息'),
    parseTask(opening(guard)).brief), /PRIVATE_ROLE/);
});

test('守卫上夜短记录与累计记录遵守相同的死亡与连守限制，同夜死亡、空守和遗漏历史另算', () => {
  const options = { GUARD_PASS: [] };
  const act = (hidden, prev, history = '') => action(guard, '第3夜守卫行动', options,
    { hidden, history, dead: [4] }, prev).view;
  const late = '### 公开死亡与放逐时间线\n- 第1天投票放逐：4号';
  const valid = late.replace('第1天投票放逐', '第2天公布死亡');
  assert.throws(() => act('- 上一夜守护目标：4号。', null, late), /DEATH_CONFLICT/);
  const before = action(guard, '第2夜守卫行动', options, { dead: [4] }).view;
  assert.throws(() => act('- 上一夜守护目标：4号。', before), /PRIVATE_CONFLICT/);
  assert.equal(act('- 上一夜守护目标：4号。', null, valid).privateInfo.guards[0].seat, 4);
  assert.throws(() => act('- 你此前的记录：第1夜你守护了3号；第2夜你守护了3号。'), /GUARD_CONFLICT/);
  const first = action(guard, '第2夜守卫行动', options, { hidden: '- 上一夜守护目标：3号。' }).view;
  assert.throws(() => act('- 上一夜守护目标：3号。', first), /GUARD_CONFLICT/);
  const two = act('- 你此前的记录：第1夜你守护了3号；第2夜你选择空守。');
  const later = action(guard, '第4夜守卫行动', options, { hidden: '- 上一夜守护目标：3号。', dead: [4] }, two).view;
  assert.deepEqual(later.privateInfo.guards.map(r => r.seat), [3, null, 3]);
  const gap = action(guard, '第4夜守卫行动', options, { hidden: '- 上一夜守护目标：3号。' }, first).view;
  assert.deepEqual(gap.privateInfo.guards.map(r => r.day), [1, 3]);
});
