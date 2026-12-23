import { check, one, readContract, sameSet } from './contract.mjs';

const roles = new Map([
  ['平民', 'VILLAGER'], ['村民', 'VILLAGER'], ['预言家', 'SEER'],
  ['狼人', 'WOLF'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
]);
const seats = [1, 2, 3, 4, 5, 6, 7, 8];
const standard = { WOLF: 2, SEER: 1, HUNTER: 1, WITCH: 1, VILLAGER: 3 };

function parts(text, headings) {
  const headers = [...text.matchAll(/^## (.+)$/gm)];
  check(headers.length === headings.length && headers.every((m, i) => m[1] === headings[i]), 'TASK_LAYOUT');
  return headers.map((h, i) => text.slice(h.index + h[0].length, headers[i + 1]?.index).trim());
}

function seatList(value) {
  if (value === '无') return [];
  check(/^[1-8]号(?:、[1-8]号)*$/.test(value), 'SEAT_LIST');
  return value.split('、').map(s => +s[0]);
}

function teammate(text, role, selfSeat) {
  const found = [...text.matchAll(/^- (?:开局时：)?你的狼队友是([1-8])号。$/gm)].map(m => +m[1]);
  check(found.length === (role === 'WOLF' ? 1 : 0) && !found.includes(selfSeat), 'TEAMMATES');
  return found;
}

function readBrief(text) {
  const [rules, , identity, table, hidden, , , confirm] = parts(text, [
    '一、本局规则', '二、基础策略', '三、本局你的身份', '四、本局玩家', '五、本局开局私有信息',
    '六、本局行动方式', '【输出格式】', '【确认要求】',
  ]);
  const [, number, name] = one(identity, /^- 你是([1-8])号玩家，身份是(\S+?)。$/gm, 'BRIEF_IDENTITY');
  const role = roles.get(name);
  const selfSeat = +number;
  const camp = one(identity, /^- 阵营：(好人|狼人)阵营。$/gm, 'BRIEF_CAMP')[1];
  check(role && (camp === '狼人') === (role === 'WOLF'), 'BRIEF_ROLE');
  const entries = [...rules.matchAll(/^\| (?:狼人阵营|好人阵营 · (?:神职|平民)) \| (\S+) \| (\d+) \|$/gm)];
  const counts = Object.fromEntries(entries.map(m => [roles.get(m[1]), +m[2]]));
  check(entries.length === 5 && Object.entries(standard).every(([k, n]) => counts[k] === n), 'UNSUPPORTED_BOARD');
  const players = [...table.matchAll(/^\| ([1-8])号(（你当前位置）)? \| (\d+) \| [^|\n]* \| 存活 \|$/gm)];
  check(sameSet(players.map(m => +m[1]), seats) && new Set(players.map(m => m[3])).size === 8 &&
    sameSet(players.filter(m => m[2]).map(m => +m[1]), [selfSeat]), 'BRIEF_PLAYERS');
  const roster = Object.fromEntries(players.map(m => [m[1], m[3]]));
  const action = JSON.parse(one(confirm, /^(\{[^\n]+\})$/gm, 'CONFIRM_FORMAT')[1]);
  check(action.actionType === 'CONFIRM_GAME_BRIEF' && action.actionData?.selfSeat === selfSeat &&
    action.actionData.ruleCode === 'WEREWOLF_8P_STANDARD' &&
    sameSet(Object.keys(action), ['actionType', 'actionData']) &&
    sameSet(Object.keys(action.actionData), ['ruleCode', 'selfSeat']), 'CONFIRM_MISMATCH');
  return { type: 'brief', action, brief: { selfSeat, role, counts, roster,
    teammates: teammate(hidden, role, selfSeat) } };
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
  return { teammates, checks, victim, proposal: last ? +last[3] : null };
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

function publicEvents(text, day) {
  const events = [];
  let section = '';
  let deathDay;
  let phase;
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
      add({ type: 'speech', day: +date, seat: +actor, text: speech, lastWord, round: pk ? 2 : 1 },
        period === '夜' ? 2 : lastWord ? 9 : pk ? 5 : 3);
    } else if (section === '公开票线') {
      const m = line.match(/^- 第(\d+)天(首次投票|平票PK投票)?票型（[^）]*）：(.+)$/);
      if (!m) continue;
      const round = m[2] === '平票PK投票' ? 2 : 1;
      const voters = new Set();
      for (const item of m[3].replace(/。$/, '').split('、')) {
        const vote = item.match(/^([1-8])号(?:->([1-8])号|(?:->)?弃票)$/);
        if (!vote) continue; // 超时或熔断没有主动弃票的含义。
        check(!voters.has(vote[1]), 'DUPLICATE_VOTE');
        voters.add(vote[1]);
        add({ type: 'vote', day: +m[1], seat: +vote[1], target: vote[2] ? +vote[2] : null, round },
          round === 2 ? 6 : 4);
      }
    } else if (section === '公开死亡与放逐时间线' || section === '公开事件时间线') {
      const night = line.match(/^- 第(\d+)夜死亡（第\1天公布）：([1-8号、]+)。?$/);
      const exile = line.match(/^- 第(\d+)天(?:投票|平票PK)放逐：([1-8])号。?$/);
      const reveal = line.match(/^- 第(\d+)天([1-8])号公开身份为猎人。?$/);
      const shot = line.match(/^- [1-8]号猎人开枪带走([1-8])号。?$/);
      if (night || exile) {
        phase = night ? 'night' : 'day';
        deathDay = +(night ?? exile)[1];
        for (const seat of night ? seatList(night[2]) : [+exile[2]]) {
          add({ type: 'death', day: deathDay, phase, seat, cause: night ? 'night' : 'exile' }, night ? 0 : 7);
        }
      } else if (reveal) {
        add({ type: 'reveal', day: +reveal[1], seat: +reveal[2], role: 'HUNTER' }, phase === 'day' ? 8 : 1);
      } else if (shot && deathDay) {
        add({ type: 'death', day: deathDay, phase: 'day', seat: +shot[1], cause: 'shot' }, phase === 'day' ? 8 : 1);
      }
    }
  }
  return events.sort((a, b) => a.day - b.day || a.order - b.order).map(({ order, ...entry }) => entry);
}

function readTurn(text, title, brief) {
  check(brief, 'BRIEF_REQUIRED');
  const [, date, phaseName] = title;
  const day = +date;
  const [request, board, identity, hidden, history, , boundary, output] = parts(isolateSpeeches(text), [
    '一、本回合任务', '二、当前局面', '三、本局你的身份', '四、本局私有信息', '五、公开记录',
    '六、本人记录', '七、本回合合法操作与信息边界', '【输出格式】',
  ]);
  const [, number, name, camp] = one(identity, /^- 你是 ([1-8]) 号，角色 (\S+)，阵营 (好人|狼人)阵营。$/gm, 'IDENTITY');
  const { selfSeat, role, counts } = brief;
  check(+number === selfSeat && roles.get(name) === role && (role === 'WOLF') === (camp === '狼人'), 'WRONG_PLAYER');
  const phase = phaseName.startsWith('夜') ? 'night' : 'day';
  check(Number.isSafeInteger(day) && day > 0 && one(board, /^- 当前阶段：(.+)。$/gm, 'STAGE')[1] ===
    '第' + date + phaseName, 'STAGE_MISMATCH');
  const alive = seatList(one(board, /^- 目前存活：(.+)。$/gm, 'ALIVE')[1]);
  const dead = seatList(one(board, /^- 已出局：(.+)。$/gm, 'DEAD')[1]);
  check(sameSet([...alive, ...dead], seats) && alive.length, 'ROSTER');
  const { options, limits } = readContract(phaseName, boundary, output, alive);
  const primary = options[0].actionType;
  const skill = primary.split('_')[0];
  check(['DAY', 'LAST'].includes(skill) || skill === role, 'SKILL_ROLE');
  check(dead.includes(selfSeat) === (primary === 'LAST_WORD' || skill === 'HUNTER'), 'LIFE_STATE');
  const speaker = board.match(/^- 当前(?:发言座位|发表遗言)：([1-8])号/m);
  if (speaker) check(+speaker[1] === selfSeat, 'SPEAKER');
  const privateInfo = readPrivate(hidden, day, brief);
  const pk = phaseName.includes('PK');
  const pkLine = board.match(/^- 本次只能投票给平票候选：(.+)。$/m);
  const pkSeats = pkLine ? seatList(pkLine[1]) : [];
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
  const round = pk ? 2 : primary === 'WOLF_KILL' ? 1 + negotiations.length : 1;
  const deadlines = [...request.matchAll(/^- deadlineEpochMs：(\d+)$/gm)];
  const deadlineMs = deadlines.length ? +deadlines[0][1] : null;
  check(deadlines.length <= 1 && (deadlineMs === null || Number.isSafeInteger(deadlineMs)), 'DEADLINE');
  const events = publicEvents(history, day);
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
  const title = header.match(/^# 狼人杀 8P · 第([1-9]\d*)((?:天|夜).+)$/);
  check(title, 'UNSUPPORTED_TASK');
  return readTurn(text, title, brief);
}
