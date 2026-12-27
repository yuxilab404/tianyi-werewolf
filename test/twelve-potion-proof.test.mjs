import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTask } from '../adapters/dsh/task.mjs';
import { retryTask } from '../adapters/dsh/retry.mjs';
import { decide } from '../core/engine.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const witch = { selfSeat: 11, role: 'WITCH' };
const { brief } = parseTask(opening(witch));
const read = (text, previous) => parseTask(text, brief, previous).view;
const day = (n, hidden, previous) => read(turn(witch, `第${n}天白天发言`, { DAY_SPEAK: [] }, { hidden }), previous);
const words = (hidden, previous) => read(turn(witch, '第1夜出局遗言', { LAST_WORD: [] }, {
  dead: [11], board: '- 当前发表遗言：11号。\n- 遗言阶段：首夜遗言。',
  history: '### 公开死亡与放逐时间线\n- 第1天公布死亡：11号', hidden,
}), previous);
const knife = '- 狼刀目标是2号。';
const available = '- 你当前的药瓶状态：解药可用；毒药可用。';
const spentSave = '- 你当前的药瓶状态：解药已用；毒药可用。';
const skip = '- 你此前的记录：第1夜你选择不使用解药。';
const save = '- 你此前的记录：第1夜你使用解药救了2号。';
const poison = '- 你此前的记录：第1夜你使用毒药毒了3号。';
const askSave = turn(witch, '第1夜女巫行动', { WITCH_SAVE: [2], WITCH_SKIP_SAVE: [] },
  { hidden: knife + '\n' + available });
const askPoison = turn(witch, '第1夜女巫行动', { WITCH_POISON: [3], WITCH_SKIP_POISON: [] },
  { hidden: skip + '\n' + knife });

test('明示毒杀与同夜猎人公开询枪冲突，跨轮补入、开枪、空枪均须核对', () => {
  const report = (hidden, result, previous) => read(turn(witch, '第1天白天发言', { DAY_SPEAK: [] }, {
    hidden, dead: result.includes('带走') ? [3, 4] : [3],
    history: ['### 公开死亡与放逐时间线', '- 第1天公布死亡：3号', result,
      '### 公开事件时间线', '- 第1天3号公开身份为猎人'].filter(Boolean).join('\n'),
  }), previous);
  const prior = read(turn(witch, '第1天警长竞选报名', { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] }, { hidden: poison }));
  for (const result of ['', '- 3号猎人开枪带走4号', '- 3号猎人选择不开枪', '- 3号猎人超时未开枪']) {
    assert.throws(() => report(poison, result), /POTION_CONFLICT/);
    assert.throws(() => report('', result, prior), /POTION_CONFLICT/);
    assert.equal(report(save.replace('救了2号', '救了3号'), result).privateInfo.potions[0].kind, 'save');
  }
});

test('没有公开询枪时保留毒杀记录，其他夜次的猎人结果仍可见', () => {
  const history = '### 公开死亡与放逐时间线\n- 第1天公布死亡：3号';
  const first = read(turn(witch, '第1天白天发言', { DAY_SPEAK: [] }, { hidden: poison, history, dead: [3] }));
  const later = read(turn(witch, '第2天白天发言', { DAY_SPEAK: [] }, {
    dead: [3, 4], history: [history, '- 第2天公布死亡：4号', '- 4号猎人选择不开枪', '### 公开事件时间线',
      '- 第2天4号公开身份为猎人'].join('\n'),
  }), first);
  assert.deepEqual(later.privateInfo.potions, [{ day: 1, kind: 'poison', seat: 3 }]);
  assert.equal(later.events.find(e => e.type === 'hunterResult').seat, 4);
});

test('首夜明示跳过解药，遗言不能改称已救人，即使救人目标与刀口相同', () => {
  const before = read(askPoison);
  assert.throws(() => words(save.replace('2号', '1号'), before), /POTION_CONFLICT|VICTIM/);
  assert.throws(() => words(save, before), /POTION_CONFLICT/);
  const silent = words('', before);
  assert.equal(silent.privateInfo.victim, null);
  assert.equal(silent.privateInfo.potions, undefined);
  assert.doesNotMatch(decide(silent).action.speech, /用药记录|解药|毒药|刀口|跳过/);
});

test('省略历史后仍按原夜刀口核对救人目标，本地动作不能确认用药', () => {
  const before = read(askSave);
  const join = read(turn(witch, '第1天警长竞选报名', { SHERIFF_JOIN: [], SHERIFF_DECLINE: [] }), before);
  assert.equal(join.privateInfo.victim, null);
  assert.equal(join.privateInfo.potions, undefined);
  assert.throws(() => words(save.replace('2号', '1号'), join), /VICTIM/);
  assert.match(decide(words(save, join)).action.speech, /解药救了2号/);
  const unknown = day(1, spentSave, before);
  assert.equal(unknown.privateInfo.potions, undefined);
  assert.deepEqual(unknown.privateInfo.spentPotions, ['WITCH_SAVE']);
  assert.equal(day(1, '').privateInfo.potionProof, undefined);
});

test('跳过解药可以接用毒，跳过毒药与同夜用药互斥，截断不丢失并可纠错', () => {
  const before = read(askSave);
  const view = read(askPoison, before);
  const retry = retryTask({ type: 'turn', current: askPoison }, { type: 'turn', view }, brief, null, before);
  assert.deepEqual(retry.view, view);
  const used = words(poison, retry.view);
  assert.deepEqual(used.privateInfo.potions, [{ day: 1, kind: 'poison', seat: 3 }]);
  assert.match(decide(used).action.speech, /毒药毒了3号/);
  const skipped = day(1, '- 你此前的记录：第1夜你选择不使用毒药。');
  const gap = day(2, '', JSON.parse(JSON.stringify(skipped)));
  assert.throws(() => day(3, poison, gap), /POTION_CONFLICT/);
  assert.throws(() => day(3, save, gap), /POTION_CONFLICT/);
  assert.throws(() => day(2, skip, day(1, save)), /POTION_CONFLICT/);
  assert.throws(() => day(2, '- 你此前的记录：第2夜你选择不使用毒药。', day(1, poison)), /POTION_CONFLICT/);
  assert.deepEqual(day(3, save.replace('第1夜', '第2夜'), gap).privateInfo.potions,
    [{ day: 2, kind: 'save', seat: 2 }]);
});

test('询毒窗口能排除同夜救人，但不能补写跳过动作或推断实际用药', () => {
  const first = read(askPoison.replace(skip + '\n', ''));
  assert.throws(() => words(save, first), /POTION_CONFLICT/);
  assert.equal(first.privateInfo.potions, undefined);
  assert.equal(first.privateInfo.potionProof.skips, undefined);
  assert.equal(words(poison, first).privateInfo.potions[0].kind, 'poison');
  const second = read(turn(witch, '第2夜女巫行动', { WITCH_POISON: [3], WITCH_SKIP_POISON: [] }));
  assert.throws(() => day(2, poison, second), /POTION_CONFLICT/);
  assert.equal(day(2, save, second).privateInfo.potions[0].day, 1);
  const self = read(turn(witch, '第2夜女巫行动', { WITCH_SKIP_SAVE: [] },
    { hidden: knife.replace('2号', '11号') }));
  assert.throws(() => day(2, spentSave, self), /POTION_CONFLICT/);
  assert.equal(day(2, available, self).privateInfo.potions, undefined);
});

test('已用只能补记此前可能的夜次，可用不能补记已过夜次，同夜行动前可用允许当夜使用', () => {
  const first = day(1, available);
  assert.throws(() => day(2, save, first), /POTION_CONFLICT/);
  assert.throws(() => day(2, poison, first), /POTION_CONFLICT/);
  const used = day(2, spentSave, first);
  assert.throws(() => day(3, save.replace('第1夜', '第3夜'), used), /POTION_CONFLICT/);
  assert.deepEqual(day(3, save.replace('第1夜', '第2夜'), used).privateInfo.potions,
    [{ day: 2, kind: 'save', seat: 2 }]);
  assert.throws(() => day(1, spentSave, read(askPoison)), /POTION_CONFLICT/);
  assert.throws(() => day(2, spentSave + '\n- 你此前的记录：第2夜你选择不使用解药。', first), /POTION_CONFLICT/);
  assert.throws(() => day(1, '- 你当前的药瓶状态：解药已用；毒药已用。'), /POTION_CONFLICT/);
  const second = read(askSave.replaceAll('第1夜', '第2夜'), first);
  assert.throws(() => day(2, save, second), /POTION_CONFLICT/);
  assert.deepEqual(day(2, save.replace('第1夜', '第2夜'), second).privateInfo.potions,
    [{ day: 2, kind: 'save', seat: 2 }]);
});

test('公开询枪的十二人局双夜死至少用了一瓶毒，核对解药、毒药、目标和跨日余量', () => {
  const confirmed = { ...brief, publicHunter: true };
  const history = '### 公开死亡与放逐时间线\n- 第2天公布死亡：2号、3号';
  const request = hidden => turn(witch, '第2天白天发言', { DAY_SPEAK: [] }, { hidden, history, dead: [2, 3] });
  const report = hidden => parseTask(request(hidden), confirmed).view;
  const second = poison.replace('第1夜', '第2夜');
  for (const hidden of [save.replace('第1夜', '第2夜'), poison, available, spentSave,
    second.replace('毒了3号', '毒了4号'), '- 你此前的记录：第2夜你选择不使用毒药。']) {
    assert.throws(() => report(hidden), /POTION_CONFLICT/);
  }
  assert.equal(report(second).privateInfo.potions[0].seat, 3);
  const unknown = report('');
  assert.equal(unknown.privateInfo.potions, undefined);
  assert.equal(unknown.privateInfo.spentPotions, undefined);
  const later = turn(witch, '第3夜女巫行动', { WITCH_POISON: [1], WITCH_SKIP_POISON: [] }, { dead: [2, 3] });
  assert.throws(() => parseTask(later, confirmed, unknown), /POTION_CONFLICT/);
  // 无明确开局规则时保留旧制夜间猎枪的解释。未获明示时不能增加用药事实。
  assert.equal(read(request(poison)).privateInfo.potions[0].day, 1);
});

test('公开询枪时区分同守同救、公开枪杀和双夜死，不能把枪口计作第二名夜死', () => {
  const confirmed = { ...brief, publicHunter: true };
  const history = '### 公开死亡与放逐时间线\n- 第1天公布死亡：2号';
  const report = (extra, dead) => parseTask(turn(witch, '第1天白天发言', { DAY_SPEAK: [] }, {
    hidden: save, history: history + extra, dead,
  }), confirmed).view;
  assert.equal(report('', [2]).privateInfo.potions[0].kind, 'save');
  const shot = report('\n- 2号猎人开枪带走3号\n### 公开事件时间线\n- 第1天2号公开身份为猎人', [2, 3]);
  assert.equal(shot.privateInfo.potions[0].kind, 'save');
  assert.equal(shot.events.filter(e => e.type === 'death' && e.cause === 'night').length, 1);
});

test('公开询枪下双夜死须包含已知刀口，另一个死者才可能是毒口', () => {
  const confirmed = { ...brief, publicHunter: true };
  const previous = parseTask(askPoison, confirmed).view;
  const report = (hidden, dead = [2, 3]) => parseTask(turn(witch, '第1天白天发言', { DAY_SPEAK: [] }, {
    hidden, history: '### 公开死亡与放逐时间线\n- 第1天公布死亡：' + dead.map(n => n + '号').join('、'), dead,
  }), confirmed, previous).view;
  assert.equal(report(poison).privateInfo.potions[0].seat, 3);
  assert.throws(() => report(poison.replace('毒了3号', '毒了2号')), /POTION_CONFLICT/);
  assert.throws(() => report('', [3, 4]), /POTION_CONFLICT/);
  assert.equal(report(poison.replace('毒了3号', '毒了2号'), [2]).privateInfo.potions[0].seat, 2);
});
