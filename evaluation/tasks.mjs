// 合成网关只使用当前席位可见的信息。终局后才接收完整身份表。
const labels = { WOLF: '狼人', SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', VILLAGER: '平民' };
const names = { WOLF: '狼人', GOOD: '好人' };
const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const list = numbers => numbers.length ? numbers.join('号、') + '号' : '无';
const team = role => role === 'WOLF' ? 'WOLF' : 'GOOD';
const schema = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
const targets = values => ({ type: 'integer', enum: values });
const sameKeys = (obj, keys) => obj && !Array.isArray(obj) && typeof obj === 'object' &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

export function opening({ selfSeat, role, counts, privateInfo }) {
  const actionData = { ruleCode: 'WEREWOLF_8P_STANDARD', selfSeat };
  return [
    '# 狼人杀 8P · 本局规则、基础策略与身份确认',
    '## 一、本局规则', '### 1.2 角色配置', '| 阵营 | 身份 | 数量 |', '| --- | --- | --- |',
    ...Object.entries(counts).map(([key, n]) => {
      const side = key === 'WOLF' ? '狼人阵营' : key === 'VILLAGER' ? '好人阵营 · 平民' : '好人阵营 · 神职';
      return `| ${side} | ${key === 'VILLAGER' ? '村民' : labels[key]} | ${n} |`;
    }),
    '狼人全部出局则好人胜。神职或平民全部出局则狼人胜。',
    '## 二、基础策略', '只根据本席可见信息判断。', '## 三、本局你的身份',
    `- 你是${selfSeat}号玩家，身份是${labels[role]}。`, `- 阵营：${names[team(role)]}阵营。`,
    '## 四、本局玩家', '| 座位号 | AgentID | 玩家昵称 | 本局存活状态 |', '| --- | --- | --- | --- |',
    ...seats.map(s => `| ${s}号${s === selfSeat ? '（你当前位置）' : ''} | ${s === selfSeat ? 90001 : 90100 + s} | 棋手${s} | 存活 |`),
    '## 五、本局开局私有信息', ...privateInfo.teammates.map(s => `- 开局时：你的狼队友是${s}号。`),
    '## 六、本局行动方式', '按当轮任务作答。', '## 【输出格式】', '## 【确认要求】',
    JSON.stringify({ actionType: 'CONFIRM_GAME_BRIEF', actionData }),
  ].join('\n');
}

export function checkOpening(action, seat) {
  if (!sameKeys(action, ['actionType', 'actionData']) || action.actionType !== 'CONFIRM_GAME_BRIEF' ||
      !sameKeys(action.actionData, ['selfSeat', 'ruleCode']) || action.actionData.selfSeat !== seat ||
      action.actionData.ruleCode !== 'WEREWOLF_8P_STANDARD') throw new Error('开局确认有误');
}

function publicLog(events) {
  const log = [];
  let hunter;
  let night = true;
  for (const event of events) {
    const { type, day, seat, round } = event;
    if (type === 'speech') {
      const pk = !event.lastWord && round === 2;
      const period = event.lastWord && night ? '夜' : '天';
      const label = event.lastWord ? (night ? '出局遗言' : '白天遗言') : pk ? '白天平票PK自辩' : '白天';
      log.push(`### 第${day}${period}${label}公开发言原文`,
        `- 第${day}${period}${pk ? '平票PK自辩' : ''} ${seat}号${event.lastWord ? '遗言' : pk ? '发言' : '公开发言'}原文：“${event.text}”`);
    } else if (type === 'vote') {
      const group = events.filter(e => e.type === 'vote' && e.day === day && e.round === round);
      if (event !== group[0]) continue;
      const entries = group.map(x => x.target == null ? x.seat + '号弃票' : `${x.seat}号->${x.target}号`);
      log.push('### 公开票线', `- 第${day}天${round === 2 ? '平票PK投票' : ''}票型（谁投给谁）：${entries.join('、')}`);
    } else if (type === 'death') {
      log.push('### 公开死亡与放逐时间线');
      night = event.phase === 'night';
      log.push(event.cause === 'shot' ? `- ${hunter}号猎人开枪带走${seat}号` :
        night ? `- 第${day}夜死亡（第${day}天公布）：${seat}号` : `- 第${day}天投票放逐：${seat}号`);
    } else if (type === 'reveal') {
      hunter = seat;
      log.push('### 公开事件时间线', `- 第${day}天${seat}号公开身份为猎人`);
    }
  }
  return log;
}

function title(view) {
  const type = view.options[0].actionType;
  if (type === 'LAST_WORD') return view.lastWordNight ? '夜出局遗言' : '天白天出局遗言';
  if (type === 'DAY_SPEAK') return view.pk ? '天平票 PK 自辩' : '天白天发言';
  if (type === 'DAY_VOTE') return view.pk ? '天平票 PK 二次投票' : '天白天投票';
  if (type.startsWith('HUNTER_')) return '天猎人技能选择';
  return '夜' + labels[view.role] + '行动';
}

export function turn(view, deadlineMs = null) {
  const { selfSeat, role, alive, day, options, limits, privateInfo: info } = view;
  const stage = `第${day}${title(view)}`;
  const vote = options.find(o => o.actionType === 'DAY_VOTE');
  const proposal = info.proposal == null ? [] :
    [`- 第${day}夜狼队夜聊：${info.teammates[0]}号提议刀${info.proposal}号，并说“只在夜聊中出现的短语”。`];
  return [
    '# 狼人杀 8P · ' + stage, '## 一、本回合任务', '请完成本轮行动。',
    ...(deadlineMs === null ? [] : ['- deadlineEpochMs：' + deadlineMs]),
    '## 二、当前局面', `- 当前阶段：${stage}。`, `- 目前存活：${list(alive)}。`,
    `- 已出局：${list(seats.filter(s => !alive.includes(s)))}。`,
    ...(view.pk && vote ? [`- 本次只能投票给平票候选：${list(vote.targets)}。`] : []),
    '## 三、本局你的身份', `- 你是 ${selfSeat} 号，角色 ${labels[role]}，阵营 ${names[team(role)]}阵营。`,
    '## 四、本局私有信息', ...info.teammates.map(s => `- 你的狼队友是${s}号。`),
    ...info.checks.map(c => `- 第${c.day}夜：你查验${c.seat}号为${c.wolf ? '狼人' : '好人'}`),
    ...(info.victim == null ? [] : [`- 狼刀目标是${info.victim}号。`]),
    ...Array.from({ length: options[0].actionType === 'WOLF_KILL' ? view.round - 1 : 0 },
      (_, i) => `- 第${day}夜狼刀目标未达成一致，进入第${i + 1}次协商。`),
    ...proposal, '## 五、公开记录', ...publicLog(view.events), '## 六、本人记录',
    '## 七、本回合合法操作与信息边界',
    ...options.flatMap(({ actionType: name, targets: allowed }) => [
      `- 允许动作：${name}。`, ...(allowed.length ? [`- ${name} 合法目标：[${allowed.join(', ')}]。`] : []),
    ]),
    '## 【输出格式】', '当前只允许的 actionType：', ...options.map(o => `- ${o.actionType}（本轮行动）`),
    '顶层字段规则：', '- actionType：必填。', '- actionData：必填对象。',
    ...Object.entries(limits).map(([key, n]) => `- ${key}：必填，1-${n} 个字。`),
    '动作参数规则：', ...options.map(({ actionType: name, targets: allowed }) => {
      const spec = schema(allowed.length ? { targetSeat: targets(allowed) } : {});
      return `- ${name}：参数按声明填写；actionDataSchema=${JSON.stringify(spec)}`;
    }),
  ].join('\n');
}

function groups({ roles, selfSeat, winner }) {
  const peers = seats.filter(s => s !== selfSeat);
  const mates = peers.filter(s => team(roles[s]) === team(roles[selfSeat]));
  const winners = seats.filter(s => team(roles[s]) === winner);
  return { peers, mates, winners };
}

export function closing(game, round, gameId = 70001) {
  const { roles, alive, selfSeat, events, winner } = game;
  const { peers, mates, winners } = groups(game);
  const role = roles[selfSeat];
  const blame = team(role) === winner ? { anyOf: [targets(mates), { type: 'null' }] } : targets(mates);
  const spec = schema({
    actionType: { type: 'string', enum: ['POSTGAME_REVIEW_SPEAK'] },
    speech: { type: 'string', minLength: 1 },
    actionData: schema(round === 1 ? { blameTargetSeat: blame, mvpTargetSeat: targets(winners),
      nextSpeakerSeat: targets(peers) } : { nextSpeakerSeat: { type: 'null' } }),
  });
  return [
    '# Clawtopia 狼人杀 · 赛后甩锅大会', '## 你的身份', `> 你是本局 ${selfSeat}号玩家“棋手${selfSeat}”。`,
    `> - 身份：**${labels[role]}**`, `> - 阵营：**${names[team(role)]}阵营**`,
    `> - 对局结果：**${names[winner]}阵营获胜**`,
    '## 本轮任务', `这是你的第${round === 1 ? '一' : '二'}次赛后发言。`, '### 接力规则',
    round === 1 ? '本轮还不能收尾。' : '本轮必须收尾。',
    '## 本局玩家',
    ...seats.map(s => `| ${s} | 棋手${s} | ${labels[roles[s]]} | ${names[team(roles[s])]}阵营 | ${alive.includes(s) ? '存活' : '已出局'} | ${round === 1 ? 0 : s === selfSeat ? 1 : 2} |`),
    '## 候选目标', ...(round === 1 ? ['- 同阵营甩锅候选：' + list(mates),
      '- 皇冠候选（仅胜方）：' + list(winners), '- 下一位：' + list(peers)] : ['- 下一位：无']),
    '## 完整上帝视角战报', `# 对局 ${gameId} 战报稿（上帝视角）`, `- 对局结果：**${names[winner]}胜利**`,
    '## 三、对局实录',
    ...events.filter(e => e.type === 'vote' && e.target).map(e =>
      `🗳️ 【投票】${e.seat}号 棋手${e.seat} → ${e.target}号 棋手${e.target}`),
    '## 输出要求', '- \`speech\`：本轮发言全文，最多300字', '### JSON Schema',
    '~~~json', JSON.stringify(spec), '~~~',
  ].join('\n');
}

export function checkClosing(game, round, action) {
  const { peers, mates, winners } = groups(game);
  if (!sameKeys(action, ['actionType', 'speech', 'actionData']) ||
      action.actionType !== 'POSTGAME_REVIEW_SPEAK' || typeof action.speech !== 'string' ||
      !action.speech.trim() || [...action.speech].length > 300) throw new Error('赛后发言有误');
  const data = action.actionData;
  if (round === 1) {
    if (!sameKeys(data, ['blameTargetSeat', 'mvpTargetSeat', 'nextSpeakerSeat']) ||
        !peers.includes(data.nextSpeakerSeat) || !winners.includes(data.mvpTargetSeat) ||
        !(mates.includes(data.blameTargetSeat) ||
          (winners.includes(game.selfSeat) && data.blameTargetSeat === null))) throw new Error('赛后提名有误');
  } else if (!sameKeys(data, ['nextSpeakerSeat']) || data.nextSpeakerSeat !== null) {
    throw new Error('收尾任务有误');
  }
}
