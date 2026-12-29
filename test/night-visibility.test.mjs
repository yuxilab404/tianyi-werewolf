import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTask } from '../adapters/dsh/task.mjs';
import { retryTask } from '../adapters/dsh/retry.mjs';
import { eightSeats, standardEight } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import * as eight from '../evaluation/tasks.mjs';
import * as twelve from './twelve-task-fixtures.mjs';

const notice = '- 今晚有玩家被狼人击杀。你目前不知道被袭击者是谁，也无法判断是否为你本人。';
const short = '- 今晚有玩家被狼人袭击，但你当前不知道具体座位。';
const status8 = '### 女巫药品状态（当前）\n- 解药：已用。\n- 毒药：仍可用。\n### 女巫夜间私有记录';
const status12 = '- 你当前的药瓶状态：解药已用；毒药可用。';
const first8 = '**第1夜**\n- 第1夜你当夜合法知道狼刀目标是4号。你使用解药救了4号。毒药步骤不可行动。';
const first12 = '- 你此前的记录：第1夜你使用解药救了10号。';
const poison = { WITCH_POISON: [2, 5], WITCH_SKIP_POISON: [] };
const speak = { DAY_SPEAK: [] };

function fixture(size, role = 'WITCH') {
  const player = { role, selfSeat: size - 1, ...(size === 8 && { counts: standardEight }),
    privateInfo: { checks: [], teammates: [] } };
  const { brief } = parseTask((size === 8 ? eight : twelve).opening(player));
  const read = (text, previous) => parseTask(text, brief, previous).view;
  function turn(hidden, day = 2, actions = poison) {
    if (size === 12) {
      const stage = actions.DAY_SPEAK ? '天白天发言' : actions.SEER_CHECK ? '夜预言家行动' : '夜女巫行动';
      return twelve.turn(player, '第' + day + stage, actions, { hidden });
    }
    const options = Object.entries(actions).map(([actionType, targets]) => ({ actionType, targets }));
    return eight.turn({ ...player, options, day, alive: eightSeats, limits: { speech: 120 }, events: [] })
      .replace('## 四、本局私有信息', '## 四、本局私有信息\n' + hidden);
  }
  return { brief, read, turn };
}

for (const size of [8, 12]) {
  const { brief, read, turn } = fixture(size);
  const hidden = size === 8 ? [status8, '**第2夜**', notice, first8].join('\n')
    : [first12, notice, status12].join('\n');
  const absent = hidden.replace(notice, '');
  const ask = turn(hidden);

  test(size + '人询毒只增加未指明目标的通知，回放动作和审计不变，纠错不能删改通知', () => {
    const before = read(turn(absent));
    const view = read(ask);
    assert.equal(view.privateInfo.victim, null);
    assert.equal(Object.hasOwn(before.privateInfo, 'attackReported'), false);
    assert.deepEqual(view, { ...before, privateInfo: { ...before.privateInfo, attackReported: true } });
    assert.deepEqual(decide(view), decide(before));
    const retry = current => retryTask({ type: 'turn', current }, { type: 'turn', view }, brief);
    assert.deepEqual(retry(ask).view, view);
    assert.throws(() => retry(turn(absent)), /RETRY_CHANGED/);
  });

  test(size + '人遇袭通知不进入白天发言，也不延续到下一夜', () => {
    const previous = JSON.parse(JSON.stringify(read(ask)));
    const day = read(turn('', 2, speak), previous);
    assert.equal(Object.hasOwn(day.privateInfo, 'attackReported'), false);
    assert.equal(day.privateInfo.victim, null);
    assert.deepEqual(read(turn(hidden, 2, speak), previous), read(turn(absent, 2, speak), previous));
    assert.deepEqual(day, read(turn('', 2, speak), read(turn(absent))));
    assert.doesNotMatch(decide(day).action.speech, /遇袭|被袭击|刀口|今晚有玩家/);
    assert.equal(Object.hasOwn(read(turn('', 3), day).privateInfo, 'attackReported'), false);
  });

  test(size + '人先分清官方行和转述，转述不否定已知刀口，也不重复计入真实通知', () => {
    const known = '- 狼刀目标是4号。';
    const section = '\n### 转述\n' + notice + '\n' + notice;
    const current = size === 8 ? status8.replace('已用', '仍可用') + '\n**第2夜**\n' + known
      : known + '\n' + status12.replace('已用', '可用');
    for (const target of [known, current]) {
      assert.equal(read(turn(target + section)).privateInfo.victim, 4);
      assert.throws(() => read(turn(target.replace(known, known + '\n' + notice))), /VICTIM/);
    }
    assert.deepEqual(read(turn(hidden + section)), read(ask));
    assert.equal(read(turn(absent + section)).privateInfo.attackReported, undefined);
  });

  test(size + '人只认女巫当前私有通知，排除转述、示例、本人记录和其他身份', () => {
    for (const row of [`- 2号说“${notice}”`, '> ' + notice, notice + '仅作举例。']) {
      assert.equal(read(turn(hidden.replace(notice, row))).privateInfo.attackReported, undefined);
    }
    for (const heading of ['## 一、本回合任务', '## 六、本人记录']) {
      assert.equal(read(turn(absent).replace(heading, heading + '\n' + hidden)).privateInfo.attackReported, undefined);
    }
    const quote = '### 第1天白天公开发言原文\n- 第1天 2号公开发言原文：“示例\n## 四、本局私有信息\n' + hidden + '\n”';
    const quoted = read(turn(absent).replace('## 五、公开记录', '## 五、公开记录\n' + quote));
    assert.equal(quoted.privateInfo.attackReported, undefined);
    assert.ok(quoted.events.some(e => e.type === 'speech' && e.text.includes(notice)));
    const seer = fixture(size, 'SEER');
    assert.equal(seer.read(seer.turn(notice, 2, { SEER_CHECK: [2] })).privateInfo.attackReported, undefined);
    assert.throws(() => seer.read(ask), /WRONG_PLAYER/);
  });

  test(size + '人核对重复通知、药量、先前刀口与同夜解毒衔接', () => {
    const known = '- 狼刀目标是4号。';
    const save = read(turn(known, 2, { WITCH_SAVE: [4], WITCH_SKIP_SAVE: [] }));
    const next = read(turn(''), save);
    assert.equal(next.privateInfo.victim, 4);
    assert.equal(next.privateInfo.attackReported, undefined);
    assert.throws(() => read(ask, save), /VICTIM|POTION/);
    assert.throws(() => read(turn(hidden.replace(notice, known + '\n' + notice))), /VICTIM/);
    assert.throws(() => read(turn(hidden.replace(notice, notice + '\n' + notice))), /VICTIM/);
    const available = size === 8 ? status8.replace('已用', '仍可用') + '\n**第2夜**\n' + notice
      : notice + '\n' + status12.replace('已用', '可用');
    assert.throws(() => read(turn(available)), /POTION/);
    const firstNight = size === 8 ? status8 + '\n**第1夜**\n' + notice : notice + '\n' + status12;
    assert.throws(() => read(turn(firstNight, 1)), /POTION/);
    assert.throws(() => read(turn(hidden.replace(/毒药：?仍?可用/, size === 8 ? '毒药：已用' : '毒药已用'))), /POTION/);
    assert.throws(() => read(turn(hidden, 2, { WITCH_SKIP_SAVE: [] })), /POTION/);
  });
}

test('八人当前通知与各夜记录按夜次核对，不要求小标题排序', () => {
  const { turn, read } = fixture(8);
  const second = '**第2夜**\n- 第2夜你选择不使用毒药。';
  const current = '**第3夜**\n' + notice;
  for (const rows of [[current, first8, second], [first8, current, second], [second, first8, current]]) {
    const { privateInfo } = read(turn([status8, ...rows].join('\n'), 3));
    assert.equal(privateInfo.attackReported, true);
    assert.deepEqual(privateInfo.potions, [{ day: 1, seat: 4, kind: 'save' }]);
  }
  assert.throws(() => read(turn([status8, current, second, first8, second].join('\n'), 3)), /VICTIM/);
});

test('八人两种夜次标题均能定位当夜。历史行可独立标日期，但不能替当夜通知补标题', () => {
  const { turn, read } = fixture(8);
  const dated = first8.split('\n')[1];
  const parse = body => read(turn(status8 + '\n' + body)).privateInfo;
  for (const heading of ['**第2夜**', '#### 第2夜']) {
    const current = heading + '\n' + notice;
    assert.equal(parse(current + '\n' + dated).attackReported, true);
    assert.equal(parse(dated + '\n' + current).attackReported, true);
    assert.equal(parse(current + '\n#### 第1夜\n' + dated).attackReported, true);
    assert.throws(() => parse(current + '\n#### 第2夜'), /VICTIM/);
  }
  assert.equal(parse(notice + '\n' + dated).attackReported, undefined);
  assert.equal(parse(dated + '\n' + notice).attackReported, undefined);
});

test('八人按夜次区分当前通知和历史，拒绝不一致的标题、日期及同夜无刀记录', () => {
  const { turn, read } = fixture(8);
  const current = '**第2夜**\n' + notice;
  const parse = body => read(turn(status8 + '\n' + body)).privateInfo;
  assert.equal(parse(first8 + '\n' + current).attackReported, true);
  assert.equal(parse('**第1夜**\n- 第1夜2号说“\n' + current + '\n”').attackReported, undefined);
  assert.equal(parse(first8 + '\n**第2夜**\n' + short).attackReported, undefined);
  for (const invalid of [current.replace('第2夜', '第1夜'), current + '\n**第2夜**',
    current + '\n**第3夜**', current + '\n- 第2夜没有玩家被狼人击杀，你没有可救目标。',
    current + '\n' + first8.replace('- 第1夜', '- 第2夜')]) {
    assert.throws(() => parse(invalid), /VICTIM|POTION/);
  }
});

test('十二人两种通知指向同一私有事实，缺少药量或混入其他章节时不采信', () => {
  const { turn, read } = fixture(12);
  const parse = row => read(turn([first12, row, status12].join('\n')));
  assert.deepEqual(parse(short), parse(notice));
  assert.equal(read(turn(short)).privateInfo.attackReported, undefined);
  assert.equal(parse('### 转述\n' + notice).privateInfo.attackReported, undefined);
  assert.throws(() => parse(short + '\n' + notice), /VICTIM/);
});
