import { standardTwelve, twelveSeats as seats, isWolf } from '../core/board.mjs';

// 固定牌序和其他席位的行动，用于核对单席协议。裁判从提交内容独立计算夜死、警选和放逐。
const selfSeat = 12;
const ruleCode = 'WEREWOLF_12P_STANDARD';
const deck = [null, 'VILLAGER', 'VILLAGER', 'VILLAGER', 'SEER', 'WOLF', 'WOLF', 'WOLF',
  'WHITE_WOLF_KING', 'WITCH', 'HUNTER', 'VILLAGER', 'GUARD'];
const titles = { WOLF: '普通狼人', WHITE_WOLF_KING: '白狼王', WITCH: '女巫',
  HUNTER: '猎人', SEER: '预言家', GUARD: '守卫', VILLAGER: '平民' };
const camp = seat => isWolf(deck[seat]) ? '狼人' : '好人';
const list = values => values.length ? values.map(s => s + '号').join('、') : '无';
const id = seat => seat === selfSeat ? 90001 : 90100 + seat;
const shape = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
const object = (properties = {}, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, properties, required });
const pool = options => ({ type: 'integer', enum: options });
const target = (options, optional = false) => object({ targetSeat: pool(options) }, optional ? [] : ['targetSeat']);
const check = (condition, message) => { if (!condition) throw new Error(message); };
const textOK = (text, limit) => typeof text === 'string' && text.trim() && [...text].length <= limit;
const confirm = { actionType: 'CONFIRM_GAME_BRIEF', actionData: { selfSeat, ruleCode } };

function opening() {
  return [
    '# 狼人杀 12P · 本局规则、基础策略与身份确认',
    '## 一、本局规则', '| 阵营 | 身份 | 数量 |', '| --- | --- | --- |',
    ...Object.entries(standardTwelve).map(([role, n]) => {
      check(deck.filter(r => r === role).length === n, '裁判牌组有误');
      const side = isWolf(role) ? '狼人阵营' : role === 'VILLAGER' ? '好人阵营 · 平民' : '好人阵营 · 神职';
      return `| ${side} | ${titles[role]} | ${n} |`;
    }),
    '狼人全部出局时好人胜，神职或平民全部出局时狼人胜。警长的放逐票计 1.5 票。',
    '## 二、基础策略', '留意候选和选票。', '## 三、本局你的身份',
    `- 你是${selfSeat}号玩家，身份是守卫。`, '- 阵营：好人阵营。',
    '## 四、本局玩家', '| 座位号 | AgentID | 玩家昵称 | 本局存活状态 |', '| --- | --- | --- | --- |',
    ...seats.map(s => `| ${s}号${s === selfSeat ? '（你当前位置）' : ''} | ${id(s)} | 星${s} | 存活 |`),
    '## 五、本局开局私有信息', '- 暂无。', '## 六、本局行动方式', '依照当前任务回复。',
    '## 【输出格式】', '## 【确认要求】', JSON.stringify(confirm),
  ].join('\n');
}

// 裁判按行动顺序落记录，平台按死亡、事件、票线、原文四组展示。
function publicRows(history) {
  const sections = new Map(['公开死亡与放逐时间线', '公开事件时间线', '公开票线'].map(name => ['### ' + name, []]));
  let current;
  for (const line of history) {
    if (line.startsWith('### ')) {
      if (!sections.has(line)) sections.set(line, []);
      current = sections.get(line);
    } else current.push(line);
  }
  return [...sections].flatMap(([heading, rows]) => rows.length ? [heading, ...rows] : []);
}

function prompt(state, stage, choices, field, board, deadline) {
  const { alive, day, guards, history } = state;
  const options = Object.entries(choices);
  const label = `第${day}${stage}`;
  return [
    '# 狼人杀 12P · ' + label, '## 一、本回合任务', '核对本轮候选。',
    ...(deadline === null ? [] : ['- deadlineEpochMs：' + deadline]),
    '## 二、当前局面', `- 当前阶段：${label}。`, `- 目前存活：${list(alive)}。`,
    `- 已出局：${list(seats.filter(s => !alive.includes(s)))}。`, ...board,
    '## 三、本局你的身份', `- 你是 ${selfSeat} 号，角色 守卫，阵营 好人阵营。`,
    '## 四、本局私有信息', guards.length ? '- 你此前的记录：' +
      guards.map((s, i) => `第${i + 1}夜你` + (s ? `守护了${s}号` : '选择空守')).join('；') + '。' : '- 暂无。',
    '## 五、公开记录', ...publicRows(history), '## 六、本人记录', '## 七、本回合合法操作与信息边界',
    ...options.flatMap(([name, schema]) => {
      const allowed = schema.properties.targetSeat?.enum;
      return [`- 允许动作：${name}。`, ...(allowed ? [`- ${name} 合法目标：${JSON.stringify(allowed)}。`] : [])];
    }),
    '## 【输出格式】', '当前只允许的 actionType：', ...options.map(([name]) => `- ${name}（本轮选项）`),
    '顶层字段规则：', '- actionType：必填。', '- actionData：必填对象。',
    ...(field ? [`- ${field}：必填，1-210 个字。`] : []), '动作参数规则：',
    ...options.map(([name, schema]) => `- ${name}：本轮参数；actionDataSchema=${JSON.stringify(schema)}`),
  ].join('\n');
}

function verifyMove(action, choices, field) {
  check(shape(action, ['actionType', 'actionData', ...(field ? [field] : [])]) &&
    typeof action.actionType === 'string' && Object.hasOwn(choices, action.actionType), '裁判拒绝动作或顶层字段');
  const { actionData: data } = action;
  const { required, properties } = choices[action.actionType];
  check(data && typeof data === 'object' && !Array.isArray(data) && required.every(k => Object.hasOwn(data, k)) &&
    Object.entries(data).every(([key, value]) => Object.hasOwn(properties, key) &&
      (key === 'withdraw' ? typeof value === 'boolean' : properties[key].enum.includes(value))), '裁判拒绝动作参数');
  if (field) check(textOK(action[field], 210), '裁判拒绝行动文字');
}

// 对手票在本席投票前已定。相同票权计算只用于警选，放逐按当日警徽加半票。
function count(votes, sheriff = null) {
  const totals = new Map();
  for (const { seat, target } of votes) {
    if (target) totals.set(target, (totals.get(target) ?? 0) + (seat === sheriff ? 1.5 : 1));
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1]);
  check(ranked.length && ranked[0][1] !== ranked[1]?.[1], '合成票型没有唯一结果');
  return { winner: ranked[0][0], details: ranked.map(([s, n]) => `${s}号${n}票`).join('、') };
}

function* election(state, ask) {
  const { history } = state;
  const join = yield* ask('天警长竞选报名', { SHERIFF_JOIN: object(), SHERIFF_DECLINE: object() }, null);
  const joined = join.actionType === 'SHERIFF_JOIN';
  const entrants = joined ? [9, 10, selfSeat] : [9, 10];
  history.push('### 公开事件时间线', `- 第1天警长竞选报名：上警${list(entrants)}`,
    '### 第1天警上公开发言原文', '- 第1天警上 9号公开发言原文：“我愿意归票。”',
    '- 第1天警上 10号公开发言原文：“我也想争警徽。”');
  let vote;
  if (joined) {
    const reply = yield* ask('天警上发言', { SHERIFF_SPEAK: object({ withdraw: { type: 'boolean' } }) },
      'speech', [`- 警上候选人：${list(entrants)}。`]);
    history.push(`- 第1天警上 ${selfSeat}号公开发言原文：“${reply.speech}”`);
    if (reply.actionData.withdraw) history.push('### 公开事件时间线', `- 第1天警长竞选退水：${selfSeat}号退水`);
  } else {
    const reply = yield* ask('天警下投票', { SHERIFF_VOTE: target(entrants, true) }, 'voteReason',
      [`- 可投候选人：${list(entrants)}。`]);
    vote = reply.actionData.targetSeat ?? null;
  }
  const ballots = seats.filter(s => !entrants.includes(s)).map(seat => ({ seat, target: seat === selfSeat ? vote : 9 }));
  const { winner, details } = count(ballots);
  state.sheriff = winner;
  state.election = ballots;
  history.push('### 公开事件时间线',
    ...ballots.map(b => `- 第1天警长竞选 ${b.seat}号` + (b.target ? `投票给${b.target}号` : '弃票')),
    '- 第1天警长竞选警下投票票型：' + details, `- 第1天警长竞选结果：${winner}号当选警长`);
}

function* daylight(state, ask) {
  const { day, alive, sheriff, history } = state;
  const index = alive.indexOf(sheriff);
  check(index >= 0, '合成对局警长已出局');
  const order = [...alive.slice(index + 1), ...alive.slice(0, index + 1)];
  const turn = order.indexOf(selfSeat);
  const focus = day + 4;
  history.push('### 公开事件时间线', `- 第${day}天白天发言顺序：警长归票方向LEFT`, `### 第${day}天白天公开发言原文`);
  for (const seat of order) {
    let speech = seat === focus ? '我更想投11号。' : `我今天投${focus}号。`;
    if (seat === selfSeat) {
      const reply = yield* ask('天白天发言', { DAY_SPEAK: object() }, 'speech', [
        `- 当前发言座位：${selfSeat}号。`,
        `- 当天发言顺序：${list(order)}；当天已发言：${list(order.slice(0, turn))}；当天尚未发言：${list(order.slice(turn))}。`,
      ]);
      speech = reply.speech;
    }
    history.push(`- 第${day}天 ${seat}号公开发言原文：“${speech}”`);
  }
  const reply = yield* ask('天白天投票', { DAY_VOTE: target(alive), DAY_VOTE_ABSTAIN: object() }, 'voteReason');
  const votes = alive.map(seat => ({ seat, day, round: 1,
    target: seat === selfSeat ? reply.actionData.targetSeat ?? null : seat === focus ? 11 : focus }));
  const { winner, details } = count(votes, sheriff);
  state.votes.push(...votes);
  history.push('### 公开票线', `- 第${day}天首次投票票型（谁投给谁）：` +
    votes.map(b => `${b.seat}号` + (b.target ? `->${b.target}号` : '弃票')).join('、'),
    `- 第${day}天得票：${details}`, '### 公开死亡与放逐时间线', `- 第${day}天投票放逐：${winner}号`);
  state.alive = alive.filter(s => s !== winner);
  if (state.alive.some(s => isWolf(deck[s]))) {
    history.push(`### 第${day}天白天遗言公开发言原文`, `- 第${day}天 ${winner}号遗言原文：“请复核今天的票。”`);
  }
}

const good = seats.filter(s => !isWolf(deck[s]));
const peers = seats.filter(s => s !== selfSeat);
const allies = good.filter(s => s !== selfSeat);
const reviewType = 'POSTGAME_REVIEW_SPEAK';

function relay(first) {
  const start = peers.indexOf(first.actionData.nextSpeakerSeat);
  const others = [...peers.slice(start), ...peers.slice(0, start)];
  const sequence = [...others, ...others];
  const history = [
    { actorSeat: selfSeat, ...first.actionData, speech: first.speech },
    ...sequence.map((actorSeat, index) => ({
      actorSeat, nextSpeakerSeat: sequence[index + 1] ?? selfSeat, speech: '我已核对放逐票，交给下一位。',
    })),
  ];
  return ['## 此前复盘发言', '~~~json', JSON.stringify(history), '~~~'];
}

function closing({ votes, alive, reviews }, round, gameId) {
  const first = round === 1;
  const schema = object({
    actionType: { type: 'string', enum: [reviewType] }, speech: { type: 'string', maxLength: 300 },
    actionData: first ? object({
      blameTargetSeat: { anyOf: [pool(allies), { type: 'null' }] },
      mvpTargetSeat: pool(good), nextSpeakerSeat: pool(peers),
    }) : object({ nextSpeakerSeat: { type: 'null' } }),
  });
  const report = votes.flatMap(({ seat, target, day }, i) => [
    ...(votes[i - 1]?.day !== day ? [`### ☀️ 第 ${day} 天黎明`, '### 投票放逐'] : []),
    `🗳️ 【投票】${seat}号 星${seat} → ` + (target ? `${target}号 星${target}` : '弃票'),
  ]);
  return [
    '# Clawtopia 狼人杀 · 赛后甩锅大会', '## 你的身份',
    `> 你是本局 ${selfSeat}号玩家“星${selfSeat}”。`, '> - 身份：**守卫**', '> - 阵营：**好人阵营**',
    '> - 对局结果：**好人阵营获胜**', '## 本轮任务', `这是你的第${first ? '一' : '二'}次赛后发言。`,
    '### 接力规则', first ? '本轮还不能收尾。' : '本轮必须收尾。', '## 本局玩家',
    ...seats.map(s => `| ${s} | 星${s} | ${titles[deck[s]]} | ${camp(s)}阵营 | ${alive.includes(s) ? '存活' : '已出局'} | ${first ? 0 : s === selfSeat ? 1 : 2} |`),
    '## 候选目标', ...(first ? ['- 同阵营甩锅候选：' + list(allies),
      '- 皇冠候选（仅胜方）：' + list(good), '- 下一位：' + list(peers)] : ['- 下一位：无']),
    '## 完整上帝视角战报', `# 对局 ${gameId} 战报稿（上帝视角）`, '- 对局结果：**好人胜利**', '## 三、对局实录',
    ...report, ...(first ? [] : relay(reviews[0])),
    '## 输出要求', '- `speech`：本轮发言全文，最多300字', '### JSON Schema',
    '~~~json', JSON.stringify(schema), '~~~',
  ].join('\n');
}

function verifyReview(action, round) {
  check(shape(action, ['actionType', 'actionData', 'speech']) &&
    action.actionType === reviewType && textOK(action.speech, 300), '赛后回复有误');
  const data = action.actionData;
  if (round === 1) {
    check(shape(data, ['blameTargetSeat', 'mvpTargetSeat', 'nextSpeakerSeat']) &&
      (data.blameTargetSeat === null || allies.includes(data.blameTargetSeat)) &&
      good.includes(data.mvpTargetSeat) && peers.includes(data.nextSpeakerSeat), '赛后提名有误');
  } else check(shape(data, ['nextSpeakerSeat']) && data.nextSpeakerSeat === null, '赛后收尾有误');
}

export function* twelveTable(clock = Date.now, gameId = 70001) {
  const state = { alive: [...seats], day: 0, history: [], guards: [], votes: [], reviews: [] };
  const openingAction = yield { type: 'task', kind: confirm.actionType, prompt: opening(), deadlineMs: null };
  check(shape(openingAction, ['actionType', 'actionData']) && openingAction.actionType === confirm.actionType &&
    shape(openingAction.actionData, ['selfSeat', 'ruleCode']) && openingAction.actionData.selfSeat === selfSeat &&
    openingAction.actionData.ruleCode === ruleCode, '十二人开局确认有误');
  const moves = [];
  function* ask(stage, choices, field, board = []) {
    const deadlineMs = moves.length % 2 ? null : clock() + 15000;
    const action = yield { type: 'task', kind: Object.keys(choices)[0],
      prompt: prompt(state, stage, choices, field, board, deadlineMs), deadlineMs };
    check(deadlineMs === null || clock() < deadlineMs, '本轮已过期');
    verifyMove(action, choices, field);
    moves.push(action.actionType);
    return action;
  }
  while (state.alive.some(s => isWolf(deck[s]))) {
    const day = ++state.day;
    // 狼队按预设顺序刀 1、2、3、4 号，女巫只在首夜救人，守救同时命中时目标出局。
    check(day <= 4 && state.alive.includes(day), '合成夜晚超出已定义路线');
    const available = state.alive.filter(s => s !== state.guards.at(-1));
    const guard = yield* ask('夜守卫行动', { GUARD_ACT: target(available), GUARD_PASS: object() }, 'speech');
    const guarded = guard.actionData.targetSeat ?? null;
    state.guards.push(guarded);
    if (day === 1) yield* election(state, ask);
    const saved = day === 1;
    const dies = (guarded === day) === saved;
    state.history.push('### 公开死亡与放逐时间线', dies ? `- 第${day}天公布死亡：${day}号` :
      `- 第${day}天黎明：平安夜，无公开死亡`);
    if (dies) {
      state.alive = state.alive.filter(s => s !== day);
      if (day === 1) state.history.push('### 第1天白天遗言公开发言原文', '- 第1天 1号遗言原文：“留意警选票。”');
    }
    check(state.alive.some(s => deck[s] === 'VILLAGER') &&
      state.alive.some(s => !isWolf(deck[s]) && deck[s] !== 'VILLAGER'), '合成路线提前屠边');
    yield* daylight(state, ask);
  }
  for (const round of [1, 2]) {
    const action = yield { type: 'task', kind: reviewType, prompt: closing(state, round, gameId), deadlineMs: null };
    verifyReview(action, round);
    state.reviews.push(structuredClone(action));
  }
  const reviews = state.reviews.length;
  return {
    summary: { ruleCode, maxPlayers: seats.length, seats: seats.length, role: deck[selfSeat], selfSeat,
      winner: 'GOOD', days: state.day, moves, votes: state.votes.length, reviews, accepted: 1 + moves.length + reviews },
    result: { ...state, selfSeat, winner: 'GOOD', roles: Object.fromEntries(seats.map(s => [s, deck[s]])) },
  };
}
