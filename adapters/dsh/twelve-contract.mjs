import { isWolf, twelveSeats } from '../../core/board.mjs';

// 阶段限定可识别的动作。具体选项、目标和长度仍取本轮声明。
const phases = new Map([
  ['夜狼人行动', ['WOLF_STRIKE']],
  ['夜守卫行动', ['GUARD_ACT', 'GUARD_PASS']],
  ['夜预言家行动', ['SEER_CHECK', 'SEER_SKIP_CHECK']],
  ['夜女巫行动', ['WITCH_SAVE', 'WITCH_SKIP_SAVE', 'WITCH_POISON', 'WITCH_SKIP_POISON']],
  ['天猎人技能选择', ['HUNTER_SHOOT', 'HUNTER_PASS']],
  ['夜猎人技能选择', ['HUNTER_SHOOT', 'HUNTER_PASS']],
  ['天警长竞选报名', ['SHERIFF_JOIN', 'SHERIFF_DECLINE']],
  ['天警上发言', ['SHERIFF_SPEAK', 'WOLF_KING_EXPLODE']],
  ['天警长竞选平票PK发言', ['SHERIFF_SPEAK', 'WOLF_KING_EXPLODE']],
  ['天警下投票', ['SHERIFF_VOTE']],
  ['天警长竞选PK重投', ['SHERIFF_VOTE']],
  ['天警长归票定向', ['SHERIFF_ORDER']],
  ['警徽处置', ['SHERIFF_BADGE']],
  ['天白狼王自爆判断窗口', ['WOLF_KING_PASS', 'WOLF_KING_EXPLODE']],
  ['天白天发言', ['DAY_SPEAK', 'WOLF_KING_EXPLODE']],
  ['天平票 PK 自辩', ['DAY_SPEAK', 'WOLF_KING_EXPLODE']],
  ['天白天投票', ['DAY_VOTE', 'DAY_VOTE_ABSTAIN']],
  ['天平票 PK 二次投票', ['DAY_VOTE', 'DAY_VOTE_ABSTAIN']],
  ['天白天出局遗言', ['LAST_WORD']],
  ['夜出局遗言', ['LAST_WORD']],
]);

export function twelveActions(phase, names) {
  const allowed = phases.get(phase);
  return names.every(name => allowed?.includes(name)) &&
    (!allowed?.includes('WOLF_KING_EXPLODE') || names.includes(allowed[0]));
}

export function twelveTextField(name) {
  if (name.startsWith('DAY_VOTE') || name === 'SHERIFF_VOTE') return 'voteReason';
  if (name.startsWith('HUNTER_') ||
      ['SHERIFF_JOIN', 'SHERIFF_DECLINE', 'SHERIFF_BADGE', 'SHERIFF_ORDER'].includes(name)) return null;
  return 'speech';
}

// 警上两轮共用动作名。只有首轮提交退水决定。
const targeted = new Set(['WOLF_STRIKE', 'WITCH_SAVE', 'WITCH_POISON', 'GUARD_ACT', 'SEER_CHECK',
  'DAY_VOTE', 'HUNTER_SHOOT', 'WOLF_KING_EXPLODE']);
export function twelveParameters(phase, name) {
  if (name === 'SHERIFF_SPEAK' && phase === '天警上发言') return { required: ['withdraw'], optional: [] };
  if (name === 'SHERIFF_ORDER') return { required: ['direction'], optional: [] };
  if (name === 'SHERIFF_VOTE') return { required: [], optional: ['targetSeat'] };
  if (name === 'SHERIFF_BADGE') return { required: [], optional: ['targetSeat', 'destroyBadge', 'reason'] };
  return {
    required: targeted.has(name) ? ['targetSeat'] : [],
    optional: name.startsWith('HUNTER_') ? ['reason'] : [],
  };
}

export function twelveParameterSpec(key, spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  const size = Object.keys(spec).length;
  if (key === 'targetSeat') {
    return size === 2 && spec.type === 'integer' && Array.isArray(spec.enum) &&
      spec.enum.length > 0 && spec.enum.every(n => twelveSeats.includes(n)) && new Set(spec.enum).size === spec.enum.length;
  }
  if (key === 'reason') {
    return size === 2 && spec.type === 'string' && Number.isSafeInteger(spec.maxLength) && spec.maxLength > 0;
  }
  if (key === 'direction') {
    return size === 2 && spec.type === 'string' && Array.isArray(spec.enum) &&
      spec.enum.length === 2 && spec.enum.includes('LEFT') && spec.enum.includes('RIGHT');
  }
  return ['withdraw', 'destroyBadge'].includes(key) && size === 1 && spec.type === 'boolean';
}

export function twelveActor(name, role, selfSeat, targets) {
  if (name.startsWith('WOLF_KING_')) return role === 'WHITE_WOLF_KING' && !targets.includes(selfSeat);
  if (name === 'WOLF_STRIKE') return isWolf(role);
  const skill = name.split('_')[0];
  return ['DAY', 'LAST', 'SHERIFF'].includes(skill) || skill === role;
}

export function twelveValues({ required, properties }, data) {
  return required.every(key => Object.hasOwn(data, key)) && Object.entries(data).every(([key, value]) => {
    if (!Object.hasOwn(properties, key)) return false;
    const spec = properties[key];
    if (key === 'reason') return typeof value === 'string' && [...value].length <= spec.maxLength;
    if (key === 'direction' || key === 'targetSeat') return spec.enum.includes(value);
    return spec.type === 'boolean' && typeof value === 'boolean';
  });
}
