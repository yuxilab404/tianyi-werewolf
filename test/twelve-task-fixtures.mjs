import { isWolf, standardTwelve, twelveSeats } from '../core/board.mjs';

const names = { WOLF: '狼人', WHITE_WOLF_KING: '白狼王', GUARD: '守卫',
  SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', VILLAGER: '平民' };
const side = role => isWolf(role) ? '狼人阵营' : '好人阵营';
const list = values => values.length ? values.map(n => n + '号').join('、') : '无';

export function opening({ selfSeat, role, teammates = [] }) {
  return [
    '# 狼人杀 12P · 本局规则、基础策略与身份确认',
    '## 一、本局规则', '| 阵营 | 身份 | 数量 |', '| --- | --- | --- |',
    ...Object.entries(standardTwelve).map(([key, count]) => {
      const label = key === 'WOLF' ? '普通狼人' : names[key];
      const camp = isWolf(key) ? side(key) : side(key) + ' · ' + (key === 'VILLAGER' ? '平民' : '神职');
      return `| ${camp} | ${label} | ${count} |`;
    }),
    '## 二、基础策略', '先核对存活名单。',
    '## 三、本局你的身份', `- 你是${selfSeat}号玩家，身份是${names[role]}。`, '- 阵营：' + side(role) + '。',
    '## 四、本局玩家', '| 座位号 | AgentID | 玩家昵称 | 本局存活状态 |', '| --- | --- | --- | --- |',
    ...twelveSeats.map(n => `| ${n}号${n === selfSeat ? '（你当前位置）' : ''} | ${4400 + n} | 棋子${n} | 存活 |`),
    '## 五、本局开局私有信息', teammates.length ? '- 开局时：你的狼队友是' + list(teammates) + '。' : '- 暂无。',
    '## 六、本局行动方式', '按当前合法选项回复。', '## 【输出格式】', '## 【确认要求】',
    JSON.stringify({ actionType: 'CONFIRM_GAME_BRIEF', actionData: { ruleCode: 'WEREWOLF_12P_STANDARD', selfSeat } }),
  ].join('\n');
}

export function turn({ selfSeat, role, teammates = [] }, stage, actions, {
  dead = [], board = '', hidden = '', history = '', personal = '', request = '',
} = {}) {
  const alive = twelveSeats.filter(n => !dead.includes(n));
  const team = stage.endsWith('夜狼人行动') ? teammates.filter(n => alive.includes(n)) : teammates;
  const rows = Object.entries(actions);
  const primary = rows[0][0];
  const field = /VOTE/.test(primary) ? 'voteReason' : /^(HUNTER_|SHERIFF_(?:JOIN|DECLINE|ORDER|BADGE))/.test(primary)
    ? null : 'speech';
  return [
    '# 狼人杀 12P · ' + stage, '## 一、本回合任务', request, '## 二、当前局面', '- 当前阶段：' + stage + '。',
    '- 目前存活：' + list(alive) + '。', '- 已出局：' + list(dead) + '。', board,
    '## 三、本局你的身份', `- 你是 ${selfSeat} 号，角色 ${names[role]}，阵营 ${side(role)}。`,
    ...(role === 'WHITE_WOLF_KING' ? ['- 你是白狼王，属于狼人阵营。'] : []),
    ...(/警长归票定向|警徽处置/.test(stage) ? ['- 你是当前警长。'] : []),
    '## 四、本局私有信息', ...(isWolf(role) ? ['- 你的狼队友是' + list(team) + '。'] : []), hidden,
    '## 五、公开记录', history, '## 六、本人记录', personal, '## 七、本回合合法操作与信息边界',
    ...rows.flatMap(([action, targets]) => [`- 允许动作：${action}。`, ...(targets.length
      ? [`- ${action} 合法目标：${JSON.stringify(targets)}。`] : [])]),
    '## 【输出格式】', '当前只允许的 actionType：', ...rows.map(([action]) => `- ${action}（当前选择）`),
    '顶层字段规则：', '- actionType：必填。', '- actionData：必填对象。',
    ...(field ? [`- ${field}：必填，1-120 个字。`] : []), '动作参数规则：',
    ...rows.map(([action, targets]) => {
      const properties = {};
      if (targets.length) properties.targetSeat = { type: 'integer', enum: targets };
      if (action === 'SHERIFF_ORDER') properties.direction = { type: 'string', enum: ['LEFT', 'RIGHT'] };
      if (action === 'SHERIFF_BADGE') properties.destroyBadge = { type: 'boolean' };
      if (action === 'SHERIFF_SPEAK' && stage.endsWith('天警上发言')) properties.withdraw = { type: 'boolean' };
      const required = ['SHERIFF_VOTE', 'SHERIFF_BADGE'].includes(action) ? [] : Object.keys(properties);
      const schema = { type: 'object', required, properties, additionalProperties: false };
      return `- ${action}：本轮参数；actionDataSchema=${JSON.stringify(schema)}`;
    }),
  ].join('\n');
}
