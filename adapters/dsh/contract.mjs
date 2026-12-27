import { eightSeats, isEight, isTwelve, standardEight } from '../../core/board.mjs';
import {
  twelveActions, twelveActor, twelveParameters, twelveParameterSpec, twelveTextField, twelveValues,
} from './twelve-contract.mjs';
// 只接受已经实现的参数形状。任务中的示例、玩家的引文都不能增添动作。
export function check(condition, code) {
  if (!condition) throw new Error(code);
}

// 仅在原文所属章节封装引文。合法引文内部的标题不参与章节切换。
export function quoteSection(heading) {
  if (/^## [四五]、本局私有信息$/.test(heading)) return 'private';
  if (/^## [五六]、公开记录$/.test(heading)) return 'public';
}

// 私有区的普通说明须在行内配平引号。夜聊可以跨行，最外层引号必须在句末闭合。
export function quoteDepth(line, depth = 0, message = false) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '“') depth++;
    if (line[i] !== '”') continue;
    check(depth > 0, 'SPEECH_QUOTE');
    depth--;
    if (message && !depth) check(line.slice(i) === '”。', 'SPEECH_QUOTE');
  }
  return depth;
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

function twelveSchema(phase, name, schema) {
  const { required, optional } = twelveParameters(phase, name);
  check(object(schema) && schema.type === 'object' && schema.additionalProperties === false &&
    sameSet(Object.keys(schema), ['type', 'required', 'properties', 'additionalProperties']) &&
    sameSet(schema.required, required) && object(schema.properties), 'PARAMETER_SCHEMA');
  const keys = Object.keys(schema.properties);
  const permitted = [...required, ...optional];
  check(keys.every(key => permitted.includes(key)) && required.every(key => keys.includes(key)) &&
    (!permitted.includes('targetSeat') || keys.includes('targetSeat')), 'PARAMETER_FIELDS');
  for (const key of keys) check(twelveParameterSpec(key, schema.properties[key]), 'PARAMETER_SPEC');
  return schema.properties.targetSeat?.enum ?? [];
}

function checkTopRules(fields, names, textField, options) {
  const rows = fields.trim().split('\n');
  const forbidden = ['speech', 'voteReason', 'reason', 'content'].filter(key => key !== textField);
  const exclude = '- 不要输出 ' + forbidden.join('、') + ' 或其他未列出的顶层字段。';
  const action = one(fields, /^- actionType：必填(.*)$/gm, 'ACTION_DECLARATION')[1];
  const data = one(fields, /^- actionData：必填对象(.*)$/gm, 'DATA_DECLARATION')[1];
  const restricted = action.match(/本阶段只能填 ([A-Z_、]+)(?: 之一)?。$/);
  if (restricted) {
    check(sameSet(names, restricted[1].split('、')) && rows.includes(exclude), 'ACTION_DECLARATION');
  } else {
    check(action === '。', 'ACTION_DECLARATION');
  }
  check(rows.length === 2 + Number(!!textField) + Number(rows.includes(exclude)), 'TOP_FIELDS');
  if (data === '。' || data === '，用于填写动作参数；没有动作参数的动作必须填 {}。') return;
  check(options.length === 1, 'DATA_DECLARATION');
  const [{ actionType, actionDataSchema: schema }] = options;
  if (schema.required.length) {
    const [key] = schema.required;
    check(data === '，必须包含 ' + key + '。' ||
      key === 'targetSeat' && data === '，必须包含 targetSeat；targetSeat 必须从合法目标中选择。', 'DATA_DECLARATION');
  } else if (Object.keys(schema.properties).length) {
    check(data.startsWith('；' + actionType + ' 没有必填参数，可选字段见下方 actionDataSchema'), 'DATA_DECLARATION');
  } else {
    check(data === '；' + actionType + ' 没有动作参数，必须填 {}。', 'DATA_DECLARATION');
  }
}

export function readContract(phase, boundary, output, alive, counts = standardEight) {
  const twelve = isTwelve(counts);
  check(twelve || isEight(counts), 'UNSUPPORTED_BOARD');
  if (twelve) {
    for (const heading of ['当前只允许的 actionType：', '顶层字段规则：', '动作参数规则：']) {
      check(!boundary.includes(heading) && output.split(heading).length === 2, 'OUTPUT_SECTIONS');
    }
  }
  const sections = /^当前只允许的 actionType：\n([\s\S]+?)^顶层字段规则：\n([\s\S]+?)^动作参数规则：\n([\s\S]+?)(?=^正确示例：|(?![\s\S]))/gm;
  const [, allowed, fields, data] = one(output, sections, 'OUTPUT_SECTIONS');
  const names = [...allowed.matchAll(/^- ([A-Z_]+)（.*）$/gm)].map(m => m[1]);
  const declared = [...boundary.matchAll(/^- 允许动作：([A-Z_]+)。$/gm)].map(m => m[1]);
  const schemas = [...data.matchAll(/^- ([A-Z_]+)：.*?actionDataSchema=(\{.*\})$/gm)];
  check(names.length && (twelve ? twelveActions(phase, names) : names.every(n => phases[phase]?.includes(n))) &&
    sameSet(names, declared) &&
    sameSet(names, schemas.map(m => m[1])) && allowed.trim().split('\n').length === names.length &&
    data.trim().split('\n').length === schemas.length, 'ACTION_SET');
  if (phase === '夜女巫行动') {
    check(names.every(n => n.endsWith('_SAVE')) || names.every(n => n.endsWith('_POISON')), 'WITCH_STEP');
  }
  const limits = {};
  const textField = twelve ? twelveTextField(names[0]) : names[0].startsWith('DAY_VOTE') ? 'voteReason' :
    names[0].startsWith('HUNTER_') ? null : 'speech';
  const required = [...fields.matchAll(/^- (\w+)：必填/gm)].map(m => m[1]);
  check(sameSet(required, ['actionType', 'actionData', ...(textField ? [textField] : [])]), 'TOP_FIELDS');
  if (textField) {
    const [, key, count] = one(fields, /^- (speech|voteReason)：必填，1[-–](\d+) 个字/gm, 'TEXT_FIELD');
    check(key === textField && Number.isSafeInteger(+count) && +count > 0, 'TEXT_LENGTH');
    limits[key] = +count;
  }
  const prose = [...boundary.matchAll(/^- ([A-Z_]+) 合法目标：(\[.*\])。$/gm)];
  if (twelve) {
    check([...boundary.matchAll(/^- 允许动作[：:]/gm)].length === declared.length &&
      [...boundary.matchAll(/^- \S+ 合法目标[：:]/gm)].length === prose.length, 'BOUNDARY_DECLARATIONS');
  }
  const options = schemas.map(([, actionType, raw]) => {
    const schema = JSON.parse(raw);
    const targets = twelve ? twelveSchema(phase, actionType, schema) : schemaTargets(actionType, schema);
    return { actionType, targets, ...(twelve && { actionDataSchema: schema }) };
  });
  check(sameSet(prose.map(m => m[1]), options.filter(o => o.targets.length).map(o => o.actionType)),
    'TARGET_DECLARATIONS');
  for (const [, name, raw] of prose) {
    const { targets } = options.find(o => o.actionType === name);
    check(sameSet(targets, JSON.parse(raw)) && targets.every(s => alive.includes(s)), 'TARGET_MISMATCH');
  }
  if (twelve) {
    checkTopRules(fields, names, textField, options);
    // 下游以首项区分普通发言、独立判断和技能窗口。可选自爆不改变本轮归属。
    options.sort((a, b) => Number(a.actionType === 'WOLF_KING_EXPLODE') - Number(b.actionType === 'WOLF_KING_EXPLODE'));
  }
  return { options, limits };
}

export function validateAction({ options, limits, counts, selfSeat, role, alive }, action) {
  check(object(action) && sameSet(Object.keys(action), ['actionType', 'actionData', ...Object.keys(limits)]),
    'ACTION_FIELDS');
  const option = options.find(o => o.actionType === action.actionType);
  check(option && object(action.actionData), 'ILLEGAL_ACTION');
  const twelve = counts === undefined ? !!option.actionDataSchema : isTwelve(counts);
  if (twelve) {
    check(option.actionDataSchema && twelveValues(option.actionDataSchema, action.actionData), 'ILLEGAL_PARAMETERS');
    if (Object.hasOwn(action.actionData, 'targetSeat')) {
      // 枚举保留平台原文。出局触发技能时还要核对本轮公开死亡修正后的座位表。
      const { targetSeat } = action.actionData;
      check(option.targets.includes(targetSeat) && (alive === undefined || alive.includes(targetSeat)), 'ILLEGAL_TARGET');
    }
    if (role !== undefined) check(twelveActor(option.actionType, role, selfSeat, option.targets), 'SKILL_ROLE');
  } else {
    check(counts === undefined || isEight(counts), 'UNSUPPORTED_BOARD');
    const keys = Object.keys(action.actionData);
    check(option.targets.length ? sameSet(keys, ['targetSeat']) && option.targets.includes(action.actionData.targetSeat)
      : keys.length === 0, 'ILLEGAL_TARGET');
  }
  for (const [key, limit] of Object.entries(limits)) {
    const value = action[key];
    check(typeof value === 'string' && value.trim() && [...value].length <= limit, 'ILLEGAL_TEXT');
  }
  return action;
}
