import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask } from '../adapters/dsh/task.mjs';
import { retryTask } from '../adapters/dsh/retry.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const witch = { role: 'WITCH', selfSeat: 11 };
const guard = { role: 'GUARD', selfSeat: 10 };
const poison = '- 你此前的记录：第1夜你使用毒药毒了3号。';
const save = '- 你此前的记录：第1夜你使用解药救了2号。';
const protect = '- 你此前的记录：第1夜你守护了2号。';
const spent = '- 你当前的药瓶状态：解药可用；毒药已用。';
const peace = '第1天黎明：平安夜，无公开死亡';
const single = '第1天公布死亡：2号';
const pair = single + '、3号';
const hunter = '第1天2号公开身份为猎人';

function read(person, { day = 1, dead = [], hidden, rows = [], reveal, stage, actions, board, old } = {}, prior) {
  const { brief } = parseTask(opening(person));
  if (!old) brief.publicHunter = true;
  const history = [
    ...(rows.length ? ['### 公开死亡与放逐时间线', ...rows.map(row => '- ' + row)] : []),
    ...(reveal ? ['### 公开事件时间线', '- ' + reveal] : []),
  ].join('\n');
  return parseTask(turn(person, stage ?? '第' + day + '天白天发言', actions ?? { DAY_SPEAK: [] },
    { hidden, dead, history, board }), brief, prior).view;
}

test('公开询枪局毒口须在同晚夜死，不能以平安、枪杀、放逐或晚一夜死亡代替', () => {
  const join = read(witch, { stage: '第1天警长竞选报名', actions: { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] },
    hidden: poison });
  assert.equal(join.alive.length, 12);
  for (const row of [{}, { dead: [3], rows: [peace] }, { dead: [2], rows: [single] },
    { dead: [2, 3], rows: [single, '2号猎人开枪带走3号'], reveal: hunter },
    { dead: [3], day: 2, rows: ['第1天投票放逐：3号'] },
    { dead: [3], day: 2, rows: ['第2天公布死亡：3号'] }]) {
    assert.throws(() => read(witch, { ...row, hidden: poison }), /POTION_CONFLICT/);
    assert.throws(() => read(witch, row, join), /POTION_CONFLICT/);
  }
  const gap = read(witch, { dead: [3] }, join);
  assert.deepEqual(gap.privateInfo.potions, [{ day: 1, kind: 'poison', seat: 3 }]);
  assert.deepEqual(read(witch, { dead: [3], rows: ['第1天公布死亡：3号'] }, gap).privateInfo, gap.privateInfo);
  assert.equal(read(witch, { old: true, hidden: poison, dead: [2], rows: [single] }).publicHunter, undefined);
});

test('救人当夜的夜死只可能是同守同救，首夜可自救，开枪另算', () => {
  const row = { dead: [2], rows: [single], hidden: save };
  assert.throws(() => read(witch, { ...row, hidden: save.replace('2号', '3号') }), /POTION_CONFLICT/);
  assert.throws(() => read(witch, { ...row, hidden: save.replace('2号', '11号') }), /POTION_CONFLICT/);
  assert.equal(read(witch, { rows: [peace], hidden: save.replace('2号', '11号') }).privateInfo.potions[0].seat, 11);
  const shot = read(witch, { ...row, dead: [2, 3], rows: [single, '2号猎人开枪带走3号'], reveal: hunter });
  assert.equal(shot.privateInfo.potions[0].kind, 'save');
  assert.equal(read(guard, { ...row, hidden: protect, reveal: hunter }).privateInfo.guards[0].seat, 2);
});

test('刀口或守护与双夜死合并核对，夜死猎人已公开询枪时不能是毒口', () => {
  const before = target => read(witch, { stage: '第1夜女巫行动',
    actions: { WITCH_SAVE: [target], WITCH_SKIP_SAVE: [] }, hidden: '- 狼刀目标是' + target + '号。' });
  const both = { dead: [2, 3], rows: [pair], reveal: hunter };
  assert.throws(() => read(witch, both, before(3)), /POTION_CONFLICT/);
  assert.throws(() => read(guard, { ...both, hidden: protect }), /GUARD_CONFLICT/);
  assert.equal(read(witch, both, before(2)).privateInfo.potions, undefined);
  assert.equal(read(guard, { ...both, hidden: protect.replace('2号', '3号') }).privateInfo.guards[0].seat, 3);
  assert.equal(read(guard, { ...both, hidden: protect, reveal: undefined }).privateInfo.guards[0].seat, 2);
  const singleDeath = { dead: [2], rows: [single] };
  assert.throws(() => read(witch, { ...singleDeath, hidden: spent, reveal: hunter }), /POTION_CONFLICT/);
  assert.throws(() => read(witch, { ...singleDeath, hidden: spent.replace('毒药已用', '毒药可用') }, before(3)),
    /POTION_CONFLICT/);
  assert.equal(read(witch, singleDeath, before(3)).privateInfo.spentPotions, undefined);
});

test('用药时间与名单只排除不可能的夜次，截断、旧版和未结算的技能保持未知', () => {
  assert.throws(() => read(witch, { rows: [peace], hidden: spent }), /POTION_CONFLICT/);
  assert.equal(read(witch, { hidden: spent }).privateInfo.potions, undefined);
  const gap = { day: 2, dead: [3], rows: [peace], hidden: spent };
  assert.equal(read(witch, gap).privateInfo.potions, undefined);
  assert.throws(() => read(witch, { ...gap, rows: [peace, peace.replace('第1天', '第2天')] }), /POTION_CONFLICT/);
  const alive = read(witch);
  const lost = read(witch, { day: 2, dead: [3] }, alive);
  assert.throws(() => read(witch, { day: 3, dead: [3], hidden: poison }, lost), /POTION_CONFLICT/);
  assert.equal(read(witch, { day: 3, dead: [3], hidden: poison.replace('第1夜', '第2夜') }, lost)
    .privateInfo.potions[0].day, 2);
});

test('跨夜共用两瓶药，只有被守的夜死占用药品，不能把缺失的守护记录补成守中', () => {
  const row = { day: 3, dead: [2, 3, 4, 5], rows: [pair, '第2天公布死亡：4号', '第3天公布死亡：5号'] };
  const hidden = '- 你此前的记录：第2夜你守护了4号；第3夜你守护了5号。';
  assert.throws(() => read(guard, { ...row, hidden }), /GUARD_CONFLICT/);
  const gap = read(guard, { ...row, hidden: hidden.replace('第2夜你守护了4号；', '') });
  assert.deepEqual(gap.privateInfo.guards, [{ day: 3, seat: 5 }]);
  const shot = read(guard, { ...row, rows: [pair, '第2天公布死亡：4号', '4号猎人开枪带走5号'],
    reveal: '第2天4号公开身份为猎人', hidden: protect.replace('第1夜你守护了2号', '第2夜你守护了5号') });
  assert.equal(shot.events.find(e => e.seat === 5).cause, 'shot');
});

test('纠错前拟交的毒药不能充当用药记录，首夜自救或自毒后仍有遗言', () => {
  const brief = { ...parseTask(opening(witch)).brief, publicHunter: true };
  const current = turn(witch, '第1夜女巫行动', { WITCH_POISON: [3], WITCH_SKIP_POISON: [] });
  const task = parseTask(current, brief);
  const rejected = { ...task, action: { actionType: 'WITCH_POISON', actionData: { targetSeat: 3 } } };
  const retry = retryTask({ type: 'turn', current }, rejected, brief);
  const dawn = read(witch, { rows: [peace], hidden: '- 你此前的记录：第1夜你选择不使用毒药。' }, retry.view);
  assert.equal(dawn.privateInfo.potions, undefined);
  assert.equal(dawn.privateInfo.spentPotions, undefined);
  for (const hidden of [save.replace('2号', '11号'), poison.replace('3号', '11号')]) {
    const own = read(witch, { stage: '第1夜出局遗言', actions: { LAST_WORD: [] }, dead: [11],
      rows: ['第1天公布死亡：11号'], board: '- 当前发表遗言：11号。\n- 遗言阶段：首夜遗言。', hidden });
    assert.equal(own.privateInfo.potions[0].seat, 11);
  }
});
