// 按发言标注契约确定通道。可声明的内容不决定本局真实角色。
const base = Object.freeze(['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF']);
const extended = Object.freeze([...base, 'GUARD']);
export const claimRoles = size => size === 12 ? extended : base;
export const targets = Object.freeze(['good', 'wolf', 'save', 'poison', 'suspect', 'trust', 'vote',
  'lean', 'conditional', 'reported', 'denied', 'withdraw']);
export const voteFields = Object.freeze(targets.slice(targets.indexOf('vote')));

export function speechLayout(data, family) {
  const { boardSize, format, fields } = data ?? {};
  const v1 = format === family + '-v1';
  // v3 只有序列模型使用。通道随人数确定，网络尺寸另行声明。
  const v3 = family === 'seat-bilstm' && format === family + '-v3';
  if (![8, 12].includes(boardSize) || (!v1 && !v3 && (boardSize !== 12 || format !== family + '-v2'))) {
    throw new Error('INVALID_SEMANTIC_MODEL');
  }
  const roles = v1 || boardSize === 8 ? base : extended;
  const expected = [...roles, ...targets];
  if (family === 'seat-bilstm') expected.push('weak_vote');
  if (!Array.isArray(fields) || fields.length !== expected.length || !expected.every((k, i) => k === fields[i])) {
    throw new Error('INVALID_SEMANTIC_MODEL');
  }
  return { fields: expected, roleCount: roles.length };
}
