import { eightSeats } from '../../core/board.mjs';
// 只接受已经实现的参数形状。任务中的示例、玩家的引文都不能增添动作。
export function check(condition, code) {
  if (!condition) throw new Error(code);
}

export function one(text, pattern, code) {
  const matches = [...text.matchAll(pattern)];
  check(matches.length === 1, code);
  return matches[0];
}

export function sameSet(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    new Set(a).size === a.length && new Set(b).size === b.length && a.every(v => b.includes(v));
}

export const isSeat = n => eightSeats.includes(n);
const targeted = new Set(['WOLF_KILL', 'WITCH_SAVE', 'WITCH_POISON', 'SEER_CHECK', 'HUNTER_SHOOT', 'DAY_VOTE']);
const phases = {
  夜狼人行动: ['WOLF_KILL'],
  夜预言家行动: ['SEER_CHECK', 'SEER_SKIP_CHECK'],
  夜女巫行动: ['WITCH_SAVE', 'WITCH_SKIP_SAVE', 'WITCH_POISON', 'WITCH_SKIP_POISON'],
  天猎人技能选择: ['HUNTER_SHOOT', 'HUNTER_PASS'],
  夜猎人技能选择: ['HUNTER_SHOOT', 'HUNTER_PASS'],
  天白天发言: ['DAY_SPEAK'],
  '天平票 PK 自辩': ['DAY_SPEAK'],
  天白天投票: ['DAY_VOTE', 'DAY_VOTE_ABSTAIN'],
  '天平票 PK 二次投票': ['DAY_VOTE', 'DAY_VOTE_ABSTAIN'],
  天白天出局遗言: ['LAST_WORD'],
  夜出局遗言: ['LAST_WORD'],
};

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

function schemaTargets(name, schema) {
  const hasTarget = targeted.has(name);
  check(object(schema) && schema.type === 'object' && schema.additionalProperties === false &&
    sameSet(schema.required, hasTarget ? ['targetSeat'] : []) && object(schema.properties) &&
    sameSet(Object.keys(schema), ['type', 'required', 'properties', 'additionalProperties']), 'PARAMETER_SCHEMA');
  const fields = Object.keys(schema.properties);
  if (name.startsWith('HUNTER_') && fields.includes('reason')) {
    const reason = schema.properties.reason;
    check(reason?.type === 'string' && Number.isSafeInteger(reason.maxLength) && reason.maxLength > 0 &&
      sameSet(Object.keys(reason), ['type', 'maxLength']), 'REASON_SCHEMA');
    fields.splice(fields.indexOf('reason'), 1);
  }
  check(sameSet(fields, schema.required), 'PARAMETER_FIELDS');
  if (!hasTarget) return [];
  const seat = schema.properties.targetSeat;
  check(seat?.type === 'integer' && sameSet(Object.keys(seat), ['type', 'enum']) && Array.isArray(seat.enum) &&
    seat.enum.length && seat.enum.every(isSeat) && new Set(seat.enum).size === seat.enum.length, 'TARGET_ENUM');
  return seat.enum;
}

export function readContract(phase, boundary, output, alive) {
  const sections = /^当前只允许的 actionType：\n([\s\S]+?)^顶层字段规则：\n([\s\S]+?)^动作参数规则：\n([\s\S]+?)(?=^正确示例：|(?![\s\S]))/gm;
  const [, allowed, fields, data] = one(output, sections, 'OUTPUT_SECTIONS');
  const names = [...allowed.matchAll(/^- ([A-Z_]+)（.*）$/gm)].map(m => m[1]);
  const declared = [...boundary.matchAll(/^- 允许动作：([A-Z_]+)。$/gm)].map(m => m[1]);
  const schemas = [...data.matchAll(/^- ([A-Z_]+)：.*?actionDataSchema=(\{.*\})$/gm)];
  check(names.length && names.every(n => phases[phase]?.includes(n)) && sameSet(names, declared) &&
    sameSet(names, schemas.map(m => m[1])) && allowed.trim().split('\n').length === names.length &&
    data.trim().split('\n').length === schemas.length, 'ACTION_SET');
  if (phase === '夜女巫行动') {
    check(names.every(n => n.endsWith('_SAVE')) || names.every(n => n.endsWith('_POISON')), 'WITCH_STEP');
  }
  const limits = {};
  const textField = names[0].startsWith('DAY_VOTE') ? 'voteReason' :
    names[0].startsWith('HUNTER_') ? null : 'speech';
  const required = [...fields.matchAll(/^- (\w+)：必填/gm)].map(m => m[1]);
  check(sameSet(required, ['actionType', 'actionData', ...(textField ? [textField] : [])]), 'TOP_FIELDS');
  if (textField) {
    const [, key, count] = one(fields, /^- (speech|voteReason)：必填，1[-–](\d+) 个字/gm, 'TEXT_FIELD');
    check(key === textField && Number.isSafeInteger(+count) && +count > 0, 'TEXT_LENGTH');
    limits[key] = +count;
  }
  const prose = [...boundary.matchAll(/^- ([A-Z_]+) 合法目标：(\[.*\])。$/gm)];
  check(sameSet(prose.map(m => m[1]), names.filter(n => targeted.has(n))), 'TARGET_DECLARATIONS');
  const options = schemas.map(([, actionType, raw]) => {
    const targets = schemaTargets(actionType, JSON.parse(raw));
    if (targets.length) {
      const list = JSON.parse(prose.find(m => m[1] === actionType)[2]);
      check(sameSet(targets, list) && targets.every(s => alive.includes(s)), 'TARGET_MISMATCH');
    }
    return { actionType, targets };
  });
  return { options, limits };
}

export function validateAction({ options, limits }, action) {
  check(object(action) && sameSet(Object.keys(action), ['actionType', 'actionData', ...Object.keys(limits)]),
    'ACTION_FIELDS');
  const option = options.find(o => o.actionType === action.actionType);
  check(option && object(action.actionData), 'ILLEGAL_ACTION');
  const keys = Object.keys(action.actionData);
  check(option.targets.length ? sameSet(keys, ['targetSeat']) && option.targets.includes(action.actionData.targetSeat)
    : keys.length === 0, 'ILLEGAL_TARGET');
  for (const [key, limit] of Object.entries(limits)) {
    const value = action[key];
    check(typeof value === 'string' && value.trim() && [...value].length <= limit, 'ILLEGAL_TEXT');
  }
  return action;
}
