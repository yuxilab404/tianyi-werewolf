import { eightSeats as seats, standardEight as standard } from '../../core/board.mjs';
import { readPotions } from './potions.mjs';
import { check, one, readContract, sameSet } from './contract.mjs';

const roles = new Map([
  ['平民', 'VILLAGER'], ['村民', 'VILLAGER'], ['预言家', 'SEER'],
  ['狼人', 'WOLF'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
]);

function parts(text, headings) {
  const headers = [...text.matchAll(/^## (.+)$/gm)];
  check(headers.length === headings.length && headers.every((m, i) => m[1] === headings[i]), 'TASK_LAYOUT');
  return headers.map((h, i) => text.slice(h.index + h[0].length, headers[i + 1]?.index).trim());
}

function seatList(value) {
  if (value === '无') return [];
  check(/^[1-8]号(?:、[1-8]号)*$/.test(value), 'SEAT_LIST');
  return value.split('、').map(s => Number(s.slice(0, -1)));
}

function teammate(text, role, selfSeat) {
  const found = [...text.matchAll(/^- (?:开局时：)?你的狼队友是([1-8])号。$/gm)].map(m => +m[1]);
  check(found.length === (role === 'WOLF' ? 1 : 0) && !found.includes(selfSeat), 'TEAMMATES');
  return found;
}

function readCounts(rules) {
  const entries = [...rules.matchAll(/^\| (?:狼人阵营|好人阵营 · (?:神职|平民)) \| (\S+) \| (\d+) \|$/gm)];
  const counts = Object.fromEntries(entries.map(m => [roles.get(m[1]), +m[2]]));
  check(entries.length === Object.keys(standard).length && Object.entries(standard).every(([k, n]) => counts[k] === n), 'UNSUPPORTED_BOARD');
  return counts;
}

function readRoster(table, selfSeat, alive = seats) {
  const players = [...table.matchAll(/^\| ([1-8])号(（你当前位置）)? \| (\d+) \| (?:\\\||[^|\n])+ \| (存活|已出局) \|$/gm)];
  check(sameSet(players.map(m => +m[1]), seats) && new Set(players.map(m => m[3])).size === seats.length &&
    sameSet(players.filter(m => m[2]).map(m => +m[1]), [selfSeat]), 'BRIEF_PLAYERS');
  check(sameSet(players.filter(m => m[4] === '存活').map(m => +m[1]), alive),
    alive === seats ? 'BRIEF_PLAYERS' : 'REFRESH_ROSTER');
  return Object.fromEntries(players.map(m => [m[1], m[3]]));
}

function longIdentity(identity) {
  const [, number, name] = one(identity, /^- 你是([1-8])号玩家，身份是(\S+?)。$/gm, 'BRIEF_IDENTITY');
  const camp = one(identity, /^- 阵营：(好人|狼人)阵营。$/gm, 'BRIEF_CAMP')[1];
  return { selfSeat: +number, role: roles.get(name), camp };
}

function readBrief(text, restored = false) {
  const headings = [
    '一、本局规则', '二、基础策略', '三、本局你的身份', '四、本局玩家', '五、本局开局私有信息',
    '六、本局行动方式',
  ];
  if (!restored || /^## 【确认要求】$/m.test(text)) headings.push('【输出格式】', '【确认要求】');
  const [rules, , identity, table, hidden, , , confirm] = parts(text, headings);
  const { selfSeat, role, camp } = longIdentity(identity);
  check(role && (camp === '狼人') === (role === 'WOLF'), 'BRIEF_ROLE');
  const counts = readCounts(rules);
  const roster = readRoster(table, selfSeat);
  const brief = { selfSeat, role, counts, roster, teammates: teammate(hidden, role, selfSeat) };
  if (restored && confirm === undefined) return { brief };
  const action = JSON.parse(one(confirm, /^(\{[^\n]+\})$/gm, 'CONFIRM_FORMAT')[1]);
  check(action.actionType === 'CONFIRM_GAME_BRIEF' && action.actionData?.selfSeat === selfSeat &&
    action.actionData.ruleCode === 'WEREWOLF_8P_STANDARD' &&
    sameSet(Object.keys(action), ['actionType', 'actionData']) &&
    sameSet(Object.keys(action.actionData), ['ruleCode', 'selfSeat']), 'CONFIRM_MISMATCH');
  return { type: 'brief', action, brief };
}

// 恢复段只用于核对已绑定的身份，不产生开局动作。
export function restoredIdentity(text) {
  check(text.startsWith('# 狼人杀 8P · 本局规则、基础策略与身份确认\n'), 'RETRY_BRIEF');
  return readBrief(text, true).brief;
}

function readPrivate(text, day, brief) {
  const { role, selfSeat } = brief;
  const teammates = teammate(text, role, selfSeat);
  check(sameSet(teammates, brief.teammates), 'TEAM_CHANGED');
  const checks = [...text.matchAll(/^- 第(\d+)夜：你查验([1-8])号为(好人|狼人)。?$/gm)]
    .map(([, night, seat, result]) => ({ day: +night, seat: +seat, wolf: result === '狼人' }));
  check(!checks.length || role === 'SEER', 'PRIVATE_CHECK');
  const seen = new Map();
  for (const result of checks) {
    check(result.seat !== selfSeat && result.day >= 1 && result.day <= day &&
      (!seen.has(result.seat) || seen.get(result.seat) === result.wolf), 'CHECK_CONFLICT');
    seen.set(result.seat, result.wolf);
  }
  check(new Set(checks.map(r => r.day)).size === checks.length, 'CHECK_NIGHT');
  const victim = role === 'WITCH' ? Number(text.match(/^- 狼刀目标是([1-8])号。/m)?.[1]) || null : null;
  const suggestions = [...text.matchAll(/^- 第(\d+)夜(?:队友提案\/狼队夜聊（[^）\n]+）|狼队夜聊)：([1-8])号提议刀([1-8])号/gm)];
  const last = suggestions.findLast(m => +m[1] === day && teammates.includes(+m[2]));
  const potions = role === 'WITCH' ? readPotions(text, day, selfSeat) : [];
  return { teammates, checks, victim, proposal: last ? +last[3] : null, ...(potions.length && { potions }) };
}

const speechPrefix = /^- 第(\d+)(夜|天)(平票PK自辩)? ([1-8])号(公开发言|遗言|发言)原文：“/;

// 在识别 Markdown 章节之前收起玩家原文。换行、引文和标题都只能是该段发言的一部分。
function isolateSpeeches(text) {
  const lines = text.split('\n');
  const records = [];
  for (let i = 0; i < lines.length; i++) {
    const prefix = speechPrefix.exec(lines[i])?.[0];
    if (!prefix) {
      records.push(lines[i]);
      continue;
    }
    const start = i;
    let depth = 0;
    let end = -1;
    for (; i < lines.length; i++) {
      // 玩家可能只写半个引号。保留下一段发言和本人记录的边界。
      if (end >= start && (speechPrefix.test(lines[i]) ||
        /^### 第\d+.*公开发言原文$|^## [一二三四五六七八九十]+、本人记录$/.test(lines[i]))) break;
      for (const c of lines[i]) {
        if (c === '“') depth++;
        if (c === '”' && depth > 0) depth--;
      }
      if (lines[i].endsWith('”')) {
        end = i;
        if (!depth) break;
      }
    }
    check(end >= start, 'SPEECH_QUOTE');
    i = end;
    const body = lines.slice(start, i + 1).join('\n').slice(prefix.length, -1);
    records.push(prefix + JSON.stringify(body) + '”');
  }
  return records.join('\n');
}

const hunterOutcomes = new Map([
  ['选择不开枪', 'pass'], ['熔断未开枪', 'circuit'], ['异常未开枪', 'error'], ['超时未开枪', 'timeout'],
]);

// 记录在正文中按类别分组，同一天内按实际发生的先后重排。
const order = {
  nightDeath: 0, dawnReveal: 1, dawnShot: 2, nightWords: 3, speech: 4, vote: 5,
  defense: 6, runoff: 7, exile: 8, dayReveal: 9, dayShot: 10, dayWords: 11,
};

function latestVisible({ primary, phase, pk }, exiled) {
  if (primary === 'LAST_WORD') return phase === 'night' ? order.nightWords : order.dayWords;
  if (primary.startsWith('HUNTER_')) return phase === 'day' && exiled ? order.dayReveal : order.dawnReveal;
  if (primary.startsWith('DAY_')) return pk ? order.defense : order.speech;
  return -1;
}

function publicEvents(text, window) {
  const { day, primary, selfSeat } = window;
  const events = [];
  const ballots = new Set();
  const ties = new Map();
  let lastBallot = -1;
  let section = '';
  const add = (event, order) => {
    check(event.day >= 1 && event.day <= day, 'FUTURE_EVENT');
    events.push({ ...event, order });
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('### ')) {
      section = line.slice(4);
      continue;
    }
    if (section.endsWith('公开发言原文')) {
      const m = speechPrefix.exec(line);
      if (!m) continue;
      const [, date, period, pk, actor, type] = m;
      const speech = JSON.parse(line.slice(m[0].length, -1));
      check(section.startsWith('第' + date + period) && Boolean(pk) === section.includes('PK') &&
        (type === '遗言') === section.includes('遗言'), 'SPEECH_GROUP');
      const lastWord = type === '遗言';
      if (+date === day && +actor === selfSeat) {
        check(!(lastWord && primary === 'LAST_WORD') &&
          !(!lastWord && primary === 'DAY_SPEAK' && Boolean(pk) === window.pk), 'FUTURE_EVENT');
      }
      add({ type: 'speech', day: +date, seat: +actor, text: speech, lastWord, round: pk ? 2 : 1 },
        period === '夜' ? order.nightWords : lastWord ? order.dayWords : pk ? order.defense : order.speech);
    } else if (section === '公开票线') {
      const tie = line.match(/^- 第(\d+)天首次投票平票：([1-8号、]+)（进入PK）。?$/);
      if (tie) {
        const date = +tie[1];
        check(date >= 1 && date <= day, 'FUTURE_EVENT');
        if (date === day) lastBallot = Math.max(lastBallot, order.vote);
        check(!ties.has(date), 'PK_DUPLICATE');
        ties.set(date, seatList(tie[2]));
        continue;
      }
      const m = line.match(/^- 第(\d+)天(首次投票|平票PK投票)?票型（[^）]*）：(.+)$/);
      if (!m) continue;
      const round = m[2] === '平票PK投票' ? 2 : 1;
      const position = round === 2 ? order.runoff : order.vote;
      check(+m[1] >= 1 && +m[1] <= day, 'FUTURE_EVENT');
      if (+m[1] === day) lastBallot = Math.max(lastBallot, position);
      for (const item of m[3].replace(/。$/, '').split('、')) {
        const vote = item.match(/^([1-8])号(?:->([1-8])号|(?:->)?弃票)$/);
        if (!vote) continue; // 超时或熔断没有主动弃票的含义。
        const key = [+m[1], round, vote[1]].join('/');
        check(!ballots.has(key), 'DUPLICATE_VOTE');
        ballots.add(key);
        add({ type: 'vote', day: +m[1], seat: +vote[1], target: vote[2] ? +vote[2] : null, round }, position);
      }
    } else if (section === '公开死亡与放逐时间线' || section === '公开事件时间线') {
      const night = line.match(/^- 第(\d+)夜死亡（第\1天公布）：([1-8号、]+)。?$/);
      const exile = line.match(/^- 第(\d+)天(?:投票|平票PK)放逐：([1-8])号。?$/);
      const reveal = line.match(/^- 第(\d+)天([1-8])号公开身份为猎人。?$/);
      const result = line.match(/^- ([1-8])号猎人(开枪带走([1-8])号|选择不开枪|(?:熔断|异常|超时)未开枪)。?$/);
      if (night || exile) {
        const phase = night ? 'night' : 'day';
        const deathDay = +(night ?? exile)[1];
        for (const seat of night ? seatList(night[2]) : [+exile[2]]) {
          add({ type: 'death', day: deathDay, phase, seat, cause: night ? 'night' : 'exile' },
            night ? order.nightDeath : order.exile);
        }
      } else if (reveal) {
        add({ type: 'reveal', day: +reveal[1], seat: +reveal[2], role: 'HUNTER' }, order.dawnReveal);
      } else if (result) {
        // 结果行不带日期，按猎人自己的出局记录定位，不能借用最近一次其他人的出局日期。
        const seat = +result[1];
        const death = events.find(e => e.type === 'death' && e.seat === seat);
        check(death && !events.some(e => e.type === 'hunterResult'), 'HUNTER_RESULT');
        const target = result[3] ? +result[3] : null;
        const outcome = target ? 'shot' : hunterOutcomes.get(result[2]);
        const position = death.phase === 'night' ? order.dawnShot : order.dayShot;
        add({ type: 'hunterResult', seat, day: death.day, outcome, target }, position);
        if (target) add({ type: 'death', day: death.day, phase: 'day', seat: target, cause: 'shot' }, position);
      }
    }
  }
  const deaths = events.filter(e => e.type === 'death');
  check(new Set(deaths.map(e => e.seat)).size === deaths.length, 'DEATH_CONFLICT');
  const hunter = events.find(e => e.type === 'hunterResult');
  for (const event of events.filter(e => e.type === 'reveal')) {
    const death = deaths.find(d => d.seat === event.seat && d.day === event.day);
    check(death && death.cause !== 'shot' && (!hunter ||
      (event.seat === hunter.seat && event.day === hunter.day)), 'HUNTER_REVEAL');
    if (death.cause === 'exile') event.order = order.dayReveal;
  }
  const through = latestVisible(window, deaths.some(d => d.day === day && d.seat === selfSeat && d.cause === 'exile'));
  check(lastBallot <= through && events.every(e => e.day !== day || e.order <= through), 'FUTURE_EVENT');
  return { events: events.sort((a, b) => a.day - b.day || a.order - b.order)
    .map(({ order, ...entry }) => entry), tie: ties.get(day) };
}

// 所有版式都先验证完整章节和编号。人物上下文、长局策略不参与动作解析。
function turnSections(text, phaseName, full) {
  const refresh = full || /^## 四、本局玩家$/m.test(text);
  const standalone = /^## 【输出格式】$/m.test(text);
  const names = ['本回合任务', '当前局面', '本局你的身份'];
  if (refresh) names.push('本局玩家');
  names.push('本局私有信息', '公开记录', '本人记录');
  if (/^## [七八]、人物上下文$/m.test(text)) names.push('人物上下文');
  if (refresh) names.push(...['本局规则', '基础策略'].map(s => full ? s : s + '（长局刷新）'));
  names.push('本回合合法操作与信息边界');
  const order = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一'];
  const headings = names.map((name, i) => order[i] + '、' + name);
  if (standalone) headings.push('【输出格式】');
  else check(!refresh && ['夜狼人行动', '天白天发言'].includes(phaseName), 'TASK_LAYOUT');
  const bodies = parts(text, headings);
  const byName = name => bodies[names.indexOf(name)];
  if (refresh) readCounts(byName(full ? '本局规则' : '本局规则（长局刷新）'));
  const boundary = byName('本回合合法操作与信息边界');
  check(!standalone || !/^当前只允许的 actionType：/m.test(boundary), 'AMBIGUOUS_CONTRACT');
  return { request: bodies[0], board: bodies[1], identity: bodies[2], table: byName('本局玩家'), hidden: byName('本局私有信息'),
    history: byName('公开记录'), boundary, output: bodies.at(-1) };
}

function tiedSeats(events, alive, day) {
  const votes = events.filter(e => e.type === 'vote' && e.day === day && e.round === 1);
  if (!sameSet(votes.map(e => e.seat), alive)) return [];
  const counts = alive.map(s => votes.filter(v => v.target === s).length);
  const top = Math.max(...counts);
  const tied = alive.filter((_, i) => counts[i] === top);
  return top && tied.length > 1 ? tied : [];
}

function readTurn(text, title, brief) {
  check(brief, 'BRIEF_REQUIRED');
  const [, date, phaseName, full] = title;
  const day = +date;
  const { request, board, identity, table, hidden, history, boundary, output } = turnSections(isolateSpeeches(text), phaseName, full);
  const { selfSeat, role, counts } = brief;
  const compact = /^- 你是 ([1-8]) 号，角色 (\S+)，阵营 (好人|狼人)阵营。$/gm;
  if (table !== undefined && /^- (?:你是[1-8]号玩家|阵营：)/m.test(identity)) {
    const player = longIdentity(identity);
    check(!compact.test(identity) && player.selfSeat === selfSeat && player.role === role &&
      (role === 'WOLF') === (player.camp === '狼人'), 'WRONG_PLAYER');
  } else {
    const [, number, name, camp] = one(identity, compact, 'IDENTITY');
    check(+number === selfSeat && roles.get(name) === role && (role === 'WOLF') === (camp === '狼人'), 'WRONG_PLAYER');
  }
  const phase = phaseName.startsWith('夜') ? 'night' : 'day';
  check(Number.isSafeInteger(day) && day > 0 && one(board, /^- 当前阶段：(.+)。$/gm, 'STAGE')[1] ===
    '第' + date + phaseName, 'STAGE_MISMATCH');
  const alive = seatList(one(board, /^- 目前存活：(.+)。$/gm, 'ALIVE')[1]);
  const dead = seatList(one(board, /^- 已出局：(.+)。$/gm, 'DEAD')[1]);
  check(sameSet([...alive, ...dead], seats) && alive.length, 'ROSTER');
  if (table !== undefined) {
    const roster = readRoster(table, selfSeat, alive);
    check(seats.every(s => roster[s] === brief.roster[s]), 'REFRESH_ROSTER');
  }
  const { options, limits } = readContract(phaseName, boundary, output, alive);
  const primary = options[0].actionType;
  const skill = primary.split('_')[0];
  if (skill === 'HUNTER' && phase === 'night') one(board, /^- 技能窗口：夜间私下选择。$/gm, 'NIGHT_HUNTER');
  check(['DAY', 'LAST'].includes(skill) || skill === role, 'SKILL_ROLE');
  check(dead.includes(selfSeat) === (primary === 'LAST_WORD' || skill === 'HUNTER'), 'LIFE_STATE');
  const speakers = [...board.matchAll(/^- 当前(?:发言座位|自辩座位|发表遗言)：(.*)$/gm)];
  check(!speakers.length || (speakers.length === 1 && speakers[0][1].startsWith(selfSeat + '号')), 'SPEAKER');
  const privateInfo = readPrivate(hidden, day, brief);
  if (skill === 'SEER') check(!privateInfo.checks.some(c => c.day === day), 'FUTURE_EVENT');
  const pk = phaseName.includes('PK');
  const { events, tie } = publicEvents(history, { day, primary, phase, pk, selfSeat });
  const pkLines = [...board.matchAll(/^- (?:本次只能投票给)?平票候选：(.*?)(?:（含你）)?。$/gm)];
  check(!pkLines.length || (pk && pkLines.length === 1), 'PK_CANDIDATES');
  const declared = pkLines.length ? seatList(pkLines[0][1]) : null;
  const inferred = pk ? tiedSeats(events, alive, day) : [];
  const pkSeats = pk ? declared ?? tie ?? inferred : [];
  if (pk && pkSeats.length) {
    check(pkSeats.length >= 2 && pkSeats.every(s => alive.includes(s)) && sameSet(pkSeats, tie ?? pkSeats) &&
      (!inferred.length || sameSet(pkSeats, inferred)), 'PK_CANDIDATES');
    check(pkSeats.includes(selfSeat) === (primary === 'DAY_SPEAK'), 'PK_SPEAKER');
  }
  for (const { actionType, targets } of options) {
    if (actionType === 'WITCH_SAVE') {
      check(sameSet(targets, [privateInfo.victim]) && (day === 1 || !targets.includes(selfSeat)), 'VICTIM');
    }
    if (['SEER_CHECK', 'WITCH_POISON'].includes(actionType)) check(!targets.includes(selfSeat), 'INVALID_SELF');
    if (pk && actionType === 'DAY_VOTE') {
      check(!pkSeats.includes(selfSeat) && sameSet(targets, pkSeats), 'PK_TARGETS');
    }
  }
  const negotiations = [...hidden.matchAll(/^- 第(\d+)夜狼刀目标未达成一致，进入第(\d+)次协商。$/gm)]
    .filter(m => +m[1] === day);
  // PK 放逐后的技能或遗言标题不再含 PK，但二投和自辩已经公开。
  const afterRunoff = (primary === 'LAST_WORD' || skill === 'HUNTER') &&
    events.some(e => e.day === day && e.round === 2);
  const round = pk || afterRunoff ? 2 : primary === 'WOLF_KILL' ? 1 + negotiations.length : 1;
  const deadlines = [...request.matchAll(/^- deadlineEpochMs：(\d+)$/gm)];
  const deadlineMs = deadlines.length ? +deadlines[0][1] : null;
  check(deadlines.length <= 1 && (deadlineMs === null || Number.isSafeInteger(deadlineMs)), 'DEADLINE');
  check(events.every(e => e.type !== 'death' || dead.includes(e.seat)), 'DEATH_CONFLICT');
  return { type: 'turn', deadlineMs, view: {
    selfSeat, role, counts, day, phase, round, pk, pkSeats, lastWordNight: phaseName === '夜出局遗言',
    alive, options, limits, events, privateInfo, prior: [],
  } };
}

export function parseTask(input, brief) {
  check(typeof input === 'string', 'NOT_TEXT');
  const text = input.replaceAll('\r\n', '\n').trim();
  const header = text.split('\n', 1)[0];
  if (header === '# 狼人杀 8P · 本局规则、基础策略与身份确认') return readBrief(text);
  const title = header.match(/^# 狼人杀 8P · 第([1-9]\d*)((?:天|夜).+?)(（自包含）)?$/);
  check(title, 'UNSUPPORTED_TASK');
  return readTurn(text, title, brief);
}
