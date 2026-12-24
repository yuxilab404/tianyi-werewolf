import test from 'node:test';
import assert from 'node:assert/strict';
import { readContract, validateAction } from '../adapters/dsh/contract.mjs';
import { standardEight, standardTwelve, twelveSeats } from '../core/board.mjs';

const flag = { type: 'boolean' };
const reason = { type: 'string', maxLength: 3 };
const targetSeat = { type: 'integer', enum: [10, 12] };
const direction = { type: 'string', enum: ['RIGHT', 'LEFT'] };
const schema = (properties = {}, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, properties, required });
const target = schema({ targetSeat });
const plain = schema();
const speech = { speech: '一二三🌙' };
const vote = { voteReason: '我投十号' };
const to = { targetSeat: 10 };

// 用短上限和虚构目标构造任务。示例故意填入正文没有声明的动作。
function task(phase, choices, text = speech) {
  const names = Object.keys(choices);
  const boundary = names.flatMap(name => {
    const seats = choices[name].properties.targetSeat?.enum;
    return ['- 允许动作：' + name + '。', ...(seats ? ['- ' + name + ' 合法目标：[' + seats.join(', ') + ']。'] : [])];
  }).join('\n');
  const output = [
    '当前只允许的 actionType：', ...names.map(name => '- ' + name + '（测试）'),
    '顶层字段规则：', '- actionType：必填。', '- actionData：必填对象。',
    ...Object.keys(text).map(key => '- ' + key + '：必填，1-4 个字。'),
    '动作参数规则：',
    ...names.map(name => '- ' + name + '：按测试参数；actionDataSchema=' + JSON.stringify(choices[name])),
    '正确示例：', '{"actionType":"EXAMPLE_ONLY","actionData":{"targetSeat":7}}',
  ].join('\n');
  return [phase, boundary, output, twelveSeats, standardTwelve];
}

function actions(args, context = {}) {
  const contract = readContract(...args);
  return (actionType, actionData, text = speech) =>
    validateAction({ ...contract, ...context }, { actionType, actionData, ...text });
}

test('夜间技能只用本轮枚举，单独跳过也能处理，女巫不能混合询问', () => {
  for (const [phase, role, name, pass] of [
    ['夜守卫行动', 'GUARD', 'GUARD_ACT', 'GUARD_PASS'],
    ['夜女巫行动', 'WITCH', 'WITCH_SAVE', 'WITCH_SKIP_SAVE'],
    ['夜女巫行动', 'WITCH', 'WITCH_POISON', 'WITCH_SKIP_POISON'],
    ['夜预言家行动', 'SEER', 'SEER_CHECK', 'SEER_SKIP_CHECK'],
  ]) {
    const args = task(phase, { [name]: target, [pass]: plain });
    const submit = actions(args, { role });
    submit(name, to);
    submit(pass, {});
    assert.throws(() => submit(name, {}), /PARAMETERS/);
    assert.throws(() => submit(name, { targetSeat: 9 }), /PARAMETERS/);
    assert.throws(() => submit(pass, to), /PARAMETERS/);
    assert.throws(() => submit(name, to, {}), /ACTION_FIELDS/);
    assert.throws(() => actions(args, { role: 'VILLAGER' })(name, to), /SKILL_ROLE/);
    const skip = actions(task(phase, { [pass]: plain }));
    skip(pass, {});
    assert.throws(() => skip(name, to), /ILLEGAL_ACTION/);
  }
  assert.throws(() => actions(task('夜女巫行动', { WITCH_SAVE: target, WITCH_SKIP_POISON: plain })), /WITCH_STEP/);
  const strike = task('夜狼人行动', { WOLF_STRIKE: target });
  for (const role of ['WOLF', 'WHITE_WOLF_KING']) actions(strike, { role })('WOLF_STRIKE', to);
  assert.throws(() => actions(strike, { role: 'SEER' })('WOLF_STRIKE', to), /SKILL_ROLE/);
  assert.throws(() => actions(task('夜狼人行动', { WOLF_KILL: target })), /ACTION_SET/);
});

test('警上报名、首轮退水、PK 禁退和定向分别校验', () => {
  const signup = actions(task('天警长竞选报名', { SHERIFF_JOIN: plain, SHERIFF_DECLINE: plain }, {}));
  signup('SHERIFF_JOIN', {}, {});
  signup('SHERIFF_DECLINE', {}, {});
  assert.throws(() => signup('SHERIFF_JOIN', {}), /ACTION_FIELDS/);
  const normal = { SHERIFF_SPEAK: schema({ withdraw: flag }) };
  const talk = actions(task('天警上发言', normal));
  for (const withdraw of [true, false]) talk('SHERIFF_SPEAK', { withdraw });
  for (const data of [{}, { withdraw: 'true' }]) assert.throws(() => talk('SHERIFF_SPEAK', data), /PARAMETERS/);
  assert.throws(() => actions(task('天警长竞选平票PK发言', normal)), /PARAMETER_SCHEMA/);
  assert.throws(() => actions(task('天警上发言', { SHERIFF_SPEAK: plain })), /PARAMETER_SCHEMA/);
  const order = actions(task('天警长归票定向', { SHERIFF_ORDER: schema({ direction }) }, {}));
  for (const value of direction.enum) order('SHERIFF_ORDER', { direction: value }, {});
  for (const data of [{}, { direction: 'right' }, { direction: 'LEFT', reason: '测试' }]) {
    assert.throws(() => order('SHERIFF_ORDER', data, {}), /PARAMETERS/);
  }
});

test('白狼王在本人发言窗口可以选择自爆，只有独立窗口允许 PASS', () => {
  const king = { role: 'WHITE_WOLF_KING', selfSeat: 11 };
  for (const [phase, name, data] of [
    ['天警上发言', 'SHERIFF_SPEAK', { withdraw: false }],
    ['天警长竞选平票PK发言', 'SHERIFF_SPEAK', {}],
    ['天白天发言', 'DAY_SPEAK', {}],
    ['天平票 PK 自辩', 'DAY_SPEAK', {}],
    ['天白狼王自爆判断窗口', 'WOLF_KING_PASS', {}],
  ]) {
    const args = task(phase, { WOLF_KING_EXPLODE: target, [name]: data.withdraw === false ? schema({ withdraw: flag }) : plain });
    const submit = actions(args, king);
    assert.equal(readContract(...args).options[0].actionType, name);
    submit(name, data);
    submit('WOLF_KING_EXPLODE', to);
    assert.throws(() => submit('WOLF_KING_EXPLODE', to, {}), /ACTION_FIELDS/);
    assert.throws(() => submit(name, data, { speech: '一二三四五' }), /ILLEGAL_TEXT/);
    if (name !== 'WOLF_KING_PASS') assert.throws(() => submit('WOLF_KING_PASS', {}), /ILLEGAL_ACTION/);
    if (!('withdraw' in data)) assert.throws(() => submit(name, { withdraw: false }), /PARAMETERS/);
    for (const ctx of [{ role: 'WOLF' }, { ...king, selfSeat: 10 }]) {
      assert.throws(() => actions(args, ctx)('WOLF_KING_EXPLODE', to), /SKILL_ROLE/);
    }
  }
  const ordinary = actions(task('天白天发言', { DAY_SPEAK: plain }), king);
  assert.throws(() => ordinary('WOLF_KING_EXPLODE', to), /ILLEGAL_ACTION/);
  assert.throws(() => actions(task('天白天发言', { WOLF_KING_EXPLODE: target })), /ACTION_SET/);
  for (const phase of ['天白天出局遗言', '夜出局遗言']) {
    actions(task(phase, { LAST_WORD: plain }))('LAST_WORD', {});
    assert.throws(() => actions(task(phase, { LAST_WORD: plain, WOLF_KING_EXPLODE: target })), /ACTION_SET/);
  }
});

test('警下和放逐的两轮投票各自保留弃票格式、票池和私有理由', () => {
  for (const phase of ['天警下投票', '天警长竞选PK重投', '天白天投票', '天平票 PK 二次投票']) {
    const sheriff = phase.includes('警');
    const name = sheriff ? 'SHERIFF_VOTE' : 'DAY_VOTE';
    const choices = sheriff ? { SHERIFF_VOTE: schema({ targetSeat }, []) }
      : { DAY_VOTE: target, DAY_VOTE_ABSTAIN: plain };
    const submit = actions(task(phase, choices, vote), { selfSeat: 10, role: 'VILLAGER' });
    submit(name, to, vote);
    submit(sheriff ? name : 'DAY_VOTE_ABSTAIN', {}, vote);
    assert.throws(() => submit(name, { targetSeat: 11 }, vote), /PARAMETERS/);
    assert.throws(() => submit(name, { targetSeat: null }, vote), /PARAMETERS/);
    assert.throws(() => submit(name, to, speech), /ACTION_FIELDS/);
    assert.throws(() => submit(name, to, { voteReason: ' ' }), /ILLEGAL_TEXT/);
    if (sheriff) assert.throws(() => submit('DAY_VOTE_ABSTAIN', {}, vote), /ILLEGAL_ACTION/);
    else assert.throws(() => submit(name, {}, vote), /PARAMETERS/);
  }
});

test('传徽、撕徽和猎人参数按声明验证，可选 reason 有独立上限', () => {
  const badge = actions(task('警徽处置', { SHERIFF_BADGE: schema({ targetSeat, reason, destroyBadge: flag }, []) }, {}));
  for (const data of [{}, to, { destroyBadge: true }, { ...to, destroyBadge: false, reason: '给十号' }]) {
    badge('SHERIFF_BADGE', data, {});
  }
  for (const data of [{ destroyBadge: 1 }, { reason: '一二三四' }, { targetSeat: '10' }, { secret: '私有' }]) {
    assert.throws(() => badge('SHERIFF_BADGE', data, {}), /PARAMETERS/);
  }
  assert.throws(() => badge('SHERIFF_BADGE', to, { reason: '理由' }), /ACTION_FIELDS/);
  const hunter = actions(task('天猎人技能选择', {
    HUNTER_SHOOT: schema({ targetSeat, reason }, ['targetSeat']), HUNTER_PASS: plain,
  }, {}));
  hunter('HUNTER_SHOOT', { ...to, reason: '看票' }, {});
  hunter('HUNTER_PASS', {}, {});
  assert.throws(() => hunter('HUNTER_PASS', { reason: '理由' }, {}), /PARAMETERS/);
  assert.throws(() => hunter('HUNTER_SHOOT', { ...to, reason: '一二三四' }, {}), /PARAMETERS/);
});

test('拒绝跨板、非法目标、动作冲突、额外字段和未知约束，忽略示例', () => {
  const [phase, boundary, output] = task('夜守卫行动', { GUARD_ACT: target, GUARD_PASS: plain });
  const parse = (b = boundary, o = output, a = twelveSeats, c = standardTwelve) => readContract(phase, b, o, a, c);
  assert.throws(() => parse(boundary, output, twelveSeats, standardEight), /ACTION_SET/);
  assert.throws(() => parse(boundary, output, twelveSeats, { ...standardTwelve, GUARD: 0 }), /UNSUPPORTED_BOARD/);
  assert.throws(() => parse(boundary, output, [10]), /TARGET_MISMATCH/);
  assert.throws(() => parse(boundary.replace('10, 12', '10, 11')), /TARGET_MISMATCH/);
  assert.throws(() => parse(boundary.replace('GUARD_ACT', 'GUARD_PASS')), /ACTION_SET/);
  assert.throws(() => parse(boundary + '\n- GUARD_ACT 合法目标：未知。'), /BOUNDARY_DECLARATIONS/);
  const narrowed = parse();
  narrowed.options[0].targets = [12];
  assert.throws(() => validateAction(narrowed, { actionType: 'GUARD_ACT', actionData: to, ...speech }), /ILLEGAL_TARGET/);
  assert.throws(() => validateAction(parse(), { actionType: 'EXAMPLE_ONLY', actionData: {}, ...speech }), /ILLEGAL_ACTION/);
  for (const invalid of [
    output.replace('10,12', '10,10'), output.replace('10,12', '10,13'),
    output.replace('"additionalProperties":false', '"additionalProperties":true'),
    output.replace('"integer"', '"number"'), output.replace('"enum"', '"other"'),
    output.replace('1-4', '1-0'), output.replace('顶层字段规则：', '顶层字段规则：\n- other：选填。'),
    output.replace('必填对象。', '必填对象，必须包含 direction。'),
    output.replace('动作参数规则：', '动作参数规则：\n动作参数规则：'),
  ]) assert.throws(() => parse(boundary, invalid));
  const full = output.replace('actionType：必填。', 'actionType：必填，本阶段只能填 GUARD_ACT、GUARD_PASS 之一。')
    .replace('动作参数规则：', '- 不要输出 voteReason、reason、content 或其他未列出的顶层字段。\n动作参数规则：');
  assert.deepEqual(parse(boundary, full), parse());
  assert.throws(() => parse(boundary, full.replace('只能填 GUARD_ACT', '只能填 WOLF_STRIKE')), /ACTION_DECLARATION/);
});

test('八人局沿用原来的动作和目标结构，不能在八人局声明多位席号', () => {
  const kill = schema({ targetSeat: { type: 'integer', enum: [3, 8] } });
  const [phase, boundary, output] = task('夜狼人行动', { WOLF_KILL: kill });
  const alive = [3, 5, 8];
  const original = readContract(phase, boundary, output, alive);
  assert.deepEqual(original, {
    options: [{ actionType: 'WOLF_KILL', targets: [3, 8] }], limits: { speech: 4 },
  });
  assert.deepEqual(original, readContract(phase, boundary, output, alive, standardEight));
  const strike = { actionType: 'WOLF_KILL', actionData: { targetSeat: 3 }, ...speech };
  assert.equal(validateAction(original, strike), strike);
  assert.throws(() => validateAction(original, { ...strike, actionData: { targetSeat: 5 } }), /ILLEGAL_TARGET/);
  assert.throws(() => readContract(phase, boundary.replace('3, 8', '3, 10'),
    output.replace('3,8', '3,10'), [3, 5, 10]), /TARGET_ENUM/);
});
