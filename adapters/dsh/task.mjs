import { eightSeats as seats, standardEight as standard, isWolf, isTwelve, twelveSeats, standardTwelve } from '../../core/board.mjs';
import { resolveBallot } from '../../core/consequences.mjs';
import { confirmedSpeaking } from '../../core/speaking.mjs';
import { visibleEvents } from '../../core/evidence.mjs';
import { readAttackReport, readPotions, witchNightHeading } from './potions.mjs';
import { check, one, readContract, sameSet } from './contract.mjs';
import { readTwelveOpening } from './twelve-private.mjs';
import { readTwelveTurn, protectTwelveQuotes } from './twelve-task.mjs';

const roles = new Map([
  ['平民', 'VILLAGER'], ['村民', 'VILLAGER'], ['预言家', 'SEER'],
  ['狼人', 'WOLF'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
]);
const twelveRoles = new Map([...roles, ['普通狼人', 'WOLF'], ['白狼王', 'WHITE_WOLF_KING'], ['守卫', 'GUARD']]);
const twelveRule = 'WEREWOLF_12P_STANDARD';

function parts(text, headings) {
  const headers = [...text.matchAll(/^## (.+)$/gm)];
  check(headers.length === headings.length && headers.every((m, i) => m[1] === headings[i]), 'TASK_LAYOUT');
  return headers.map((h, i) => text.slice(h.index + h[0].length, headers[i + 1]?.index).trim());
}

function optionalSeats(value, allowed = seats) {
  if (value === '无') return [];
  if (!/^[1-9]\d*号(?:、[1-9]\d*号)*$/.test(value)) return;
  const list = value.split('、').map(s => Number(s.slice(0, -1)));
  if (list.every(n => allowed.includes(n))) return list;
}

function seatList(value, allowed = seats) {
  const list = optionalSeats(value, allowed);
  check(list, 'SEAT_LIST');
  return list;
}

// 顺位只读当前局面。三份名单残缺或冲突时仍按原行动契约交卷。
function speakingQueue(board, { selfSeat, counts, alive }, speakers) {
  const rows = board.split('\n').filter(line => /当天(?:发言顺序|已发言|尚未发言)/.test(line));
  if (rows.length !== 1) return;
  const match = rows[0].match(/^- 当天发言顺序：([^；]+)；当天已发言：([^；]+)；当天尚未发言：([^；]+)。$/);
  if (!match) return;
  const twelve = isTwelve(counts);
  let [order, spoken, pending] = match.slice(1).map(s => optionalSeats(s, twelve ? twelveSeats : seats));
  if (!order || !spoken || !pending) return;
  // 十二人局的第一列有时只列剩余队列。先核对顺序，再让核心检查三份名单与发言记录。
  const remaining = twelve && order.length === pending.length && order.every((s, i) => s === pending[i]);
  if (remaining) {
    order = [...spoken, ...pending];
  }
  const current = `- 当前发言座位：${selfSeat}号。`;
  const numbered = speakers[0]?.[0] === current + `你是当天第${spoken.length + 1}位发言。`;
  if (speakers.length) {
    // 仅列剩余队列时，当前席位也可能按该队列重新编号为第一位。
    if (pending[0] !== selfSeat) return;
    if (speakers[0][0] !== current && !numbered &&
        !(remaining && speakers[0][0] === current + '你是当天第1位发言。')) return;
  }
  const partition = [...spoken, ...pending];
  if (!sameSet(order, alive) || partition.length !== order.length ||
      partition.some((seat, i) => order[i] !== seat)) return;
  return { order, spoken, pending, numbered };
}

function speakingOrder(view, queue) {
  if (!queue) return;
  const { numbered, ...lists } = queue;
  const speaking = { day: view.day, round: view.round, channel: 'day', ...lists, source: 'board', complete: true };
  const order = confirmedSpeaking({ ...view, speaking });
  if (order || !numbered || !view.options.some(o => o.actionType === 'DAY_SPEAK')) return order;

  // 当天序号明确且已说前缀完整，尾段却全是待说者时，不能判断哪份记录有误。
  // 先核对整个前缀，不能靠删除其中的待说席来证明顺位。
  const { visible } = visibleEvents(view);
  const pending = e => e.day === view.day && e.round === view.round && !e.sheriff && !e.lastWord &&
    (e.type === 'speech' || e.type === 'missedSpeech') && lists.pending.includes(e.seat);
  const next = visible.findIndex(pending);
  if (next >= 0 && visible.slice(next).every(pending)) {
    const prefix = confirmedSpeaking({ ...view, speaking, events: visible.slice(0, next) });
    check(!prefix, 'FUTURE_EVENT');
  }
}

function teammate(text, role, selfSeat) {
  const found = [...text.matchAll(/^- (?:开局时：)?你的狼队友是([1-8])号。$/gm)].map(m => +m[1]);
  check(found.length === (role === 'WOLF' ? 1 : 0) && !found.includes(selfSeat), 'TEAMMATES');
  return found;
}

function readCounts(rules, twelve = false) {
  const entries = [...rules.matchAll(/^\| (狼人阵营|好人阵营 · (?:神职|平民)) \| (\S+) \| (\d+) \|$/gm)];
  const counts = Object.fromEntries(entries.map(([, side, name, count]) => {
    const role = (twelve ? twelveRoles : roles).get(name);
    const expected = isWolf(role) ? '狼人阵营' : role === 'VILLAGER' ? '好人阵营 · 平民' : '好人阵营 · 神职';
    check(side === expected, 'UNSUPPORTED_BOARD');
    return [role, +count];
  }));
  const board = twelve ? standardTwelve : standard;
  check(entries.length === Object.keys(board).length && Object.entries(board).every(([k, n]) => counts[k] === n), 'UNSUPPORTED_BOARD');
  return counts;
}

function readRoster(table, selfSeat, alive = seats, all = seats) {
  const players = [...table.matchAll(/^\| (\d+)号(（你当前位置）)? \| (\d+) \| (?:\\\||[^|\n])+ \| (存活|已出局) \|$/gm)];
  check(players.every(m => String(+m[1]) === m[1]) && sameSet(players.map(m => +m[1]), all) &&
    new Set(players.map(m => m[3])).size === all.length &&
    sameSet(players.filter(m => m[2]).map(m => +m[1]), [selfSeat]), 'BRIEF_PLAYERS');
  check(sameSet(players.filter(m => m[4] === '存活').map(m => +m[1]), alive),
    alive === all ? 'BRIEF_PLAYERS' : 'REFRESH_ROSTER');
  return Object.fromEntries(players.map(m => [m[1], m[3]]));
}

function longIdentity(identity, twelve = false) {
  const [, number, name] = one(identity, /^- 你是([1-9]\d*)号玩家，身份是(\S+?)。$/gm, 'BRIEF_IDENTITY');
  check((twelve ? twelveSeats : seats).includes(+number), 'BRIEF_IDENTITY');
  const camp = one(identity, /^- 阵营：(好人|狼人)阵营。$/gm, 'BRIEF_CAMP')[1];
  return { selfSeat: +number, role: (twelve ? twelveRoles : roles).get(name), camp };
}

function readBrief(text, restored = false) {
  const twelve = text.startsWith('# 狼人杀 12P · ');
  const all = twelve ? twelveSeats : seats;
  const ruleCode = twelve ? twelveRule : 'WEREWOLF_8P_STANDARD';
  const headings = [
    '一、本局规则', '二、基础策略', '三、本局你的身份', '四、本局玩家', '五、本局开局私有信息',
    '六、本局行动方式',
  ];
  if (!restored || /^## 【确认要求】$/m.test(text)) headings.push('【输出格式】', '【确认要求】');
  const [rules, , identity, table, hidden, , , confirm] = parts(text, headings);
  const { selfSeat, role, camp } = longIdentity(identity, twelve);
  check(role && (camp === '狼人') === isWolf(role), 'BRIEF_ROLE');
  if (twelve) {
    check(!/^- 你是 /m.test(identity), 'BRIEF_IDENTITY');
    if (/^- 你是白狼王，属于狼人阵营。$/m.test(identity)) check(role === 'WHITE_WOLF_KING', 'BRIEF_ROLE');
  }
  const counts = readCounts(rules, twelve);
  const roster = readRoster(table, selfSeat, all, all);
  const teammates = twelve ? readTwelveOpening({ identity, hidden }, role, selfSeat) : teammate(hidden, role, selfSeat);
  const brief = { selfSeat, role, counts, roster, teammates, ...(twelve && { ruleCode }) };
  // 相同人数和角色配额有过不同开枪时机。只认规则区明确给出的窗口。
  const poisonException = /^- \*\*不能开枪\*\*：被女巫毒杀/m.test(rules) ||
    twelve && /^- \*\*不能开枪的死亡方式\*\*：被女巫毒杀（包括同一夜既被狼刀又被毒杀）。$/m.test(rules);
  if (poisonException &&
      /^- \*\*开枪时机\*\*：白天死亡时当场公开询问；夜间死亡时在次日天亮公布死讯后公开询问。/m.test(rules)) {
    brief.publicHunter = true;
  }
  if (restored && confirm === undefined) return { brief };
  const action = JSON.parse(one(confirm, /^(\{[^\n]+\})$/gm, 'CONFIRM_FORMAT')[1]);
  check(action.actionType === 'CONFIRM_GAME_BRIEF' && action.actionData?.selfSeat === selfSeat &&
    action.actionData.ruleCode === ruleCode &&
    sameSet(Object.keys(action), ['actionType', 'actionData']) &&
    sameSet(Object.keys(action.actionData), ['ruleCode', 'selfSeat']), 'CONFIRM_MISMATCH');
  return { type: 'brief', action, brief };
}

// 恢复段只用于核对已绑定的身份，不产生开局动作。
export function restoredIdentity(text) {
  check(/^# 狼人杀 (?:8|12)P · 本局规则、基础策略与身份确认\n/.test(text), 'RETRY_BRIEF');
  return readBrief(text, true).brief;
}

// 只合并本席已经收到的查验结果。查验动作和玩家报验都不能在这里补出结果。
function readChecks(text, day, { role, selfSeat }, previous) {
  const current = [...text.matchAll(/^- 第(\d+)夜：你查验(\d+)号为(好人|狼人)。?$/gm)]
    .map(([, night, seat, result]) => ({ day: +night, seat: +seat, wolf: result === '狼人' }));
  check(!current.length || role === 'SEER', 'PRIVATE_CHECK');
  check(new Set(current.map(r => r.day)).size === current.length, 'CHECK_NIGHT');
  const byNight = new Map();
  const bySeat = new Map();
  for (const result of [...(previous?.privateInfo.checks ?? []), ...current]) {
    const known = byNight.get(result.day);
    check(seats.includes(result.seat) && result.seat !== selfSeat && result.day >= 1 && result.day <= day &&
      (!known || known.seat === result.seat) &&
      (!bySeat.has(result.seat) || bySeat.get(result.seat) === result.wolf) &&
      (!previous || result.day <= previous.day || previous.alive.includes(result.seat)), 'CHECK_CONFLICT');
    byNight.set(result.day, result);
    bySeat.set(result.seat, result.wolf);
  }
  return [...byNight.values()].sort((a, b) => a.day - b.day);
}

function readPotionState(text, day, selfSeat, options, previous) {
  const spent = new Set(previous?.privateInfo.spentPotions);
  const records = new Map();
  const choosing = options[0].actionType.startsWith('WITCH_');
  for (const record of [...(previous?.privateInfo.potions ?? []), ...readPotions(text, day, selfSeat)]) {
    const known = records.get(record.kind);
    check((!choosing || record.day < day) && (!known ||
      known.day === record.day && known.seat === record.seat), 'POTION_CONFLICT');
    records.set(record.kind, record);
    spent.add(record.kind === 'save' ? 'WITCH_SAVE' : 'WITCH_POISON');
  }
  const potions = [...records.values()].sort((a, b) => a.day - b.day);
  check(potions.length < 2 || potions[0].day !== potions[1].day, 'POTION_CONFLICT');
  if (/^### 女巫药品状态（当前）$/m.test(text)) {
    const [, save, poison] = one(text,
      /^### 女巫药品状态（当前）\n- 解药：(仍可用|已用)。\n- 毒药：(仍可用|已用)。$/gm, 'POTION_STATE');
    for (const [name, state] of [['WITCH_SAVE', save], ['WITCH_POISON', poison]]) {
      if (state === '已用') spent.add(name);
      else check(!spent.has(name), 'POTION_CONFLICT');
    }
  }
  check(options.every(o => !spent.has(o.actionType)), 'POTION_SPENT');
  const info = spent.size ? { spentPotions: [...spent].sort() } : {};
  if (potions.length) info.potions = potions;
  if (!choosing) return info;
  // 同夜的毒药询问可以沿用先前已知的刀口。仅凭交给宿主的回复不能断定解药已生效。
  const afterSave = previous?.day === day && previous.options[0].actionType.endsWith('_SAVE') &&
    options[0].actionType.endsWith('_POISON');
  if (afterSave && previous.options.some(o => o.actionType === 'WITCH_SAVE')) {
    check(!spent.has('WITCH_SAVE'), 'POTION_CONFLICT');
  }
  const prior = afterSave ? previous.privateInfo.victim : null;
  let night = null;
  let victim = null;
  for (const line of text.split('\n')) {
    night = witchNightHeading(line) ?? night;
    const target = line.match(/^- 狼刀目标是([1-8])号。/);
    if (target) {
      check(!victim && (night === null || night === day), 'VICTIM');
      victim = +target[1];
    }
  }
  check((!prior || !victim || prior === victim) && !(victim && spent.has('WITCH_SAVE')), 'VICTIM');
  info.victim = victim ?? prior;
  readAttackReport(text, day, options[0].actionType, info, false);
  return info;
}

const wolfProposal = /^- 第([1-9]\d*)夜(?:队友提案\/狼队夜聊（[^）“”\r\n\u2028\u2029]+）|狼队夜聊)：([1-8])号提议刀([1-8])号/;

// 八人首刀之后最多两次协商。只按当夜通知中的连续编号推进，重投不能多开一个窗口。
function wolfNegotiation(text, day, selfSeat, teammates, alive) {
  let round = 1;
  let proposal = null;
  let proposedAt;
  for (const line of text.split(/[\r\n\u2028\u2029]/)) {
    if (/^- 第\d+夜狼刀目标未达成一致/.test(line)) {
      const notice = /^- 第([1-9]\d*)夜狼刀目标未达成一致，进入第([12])次协商。$/.exec(line);
      check(notice && +notice[1] <= day, 'WOLF_ROUND');
      if (+notice[1] < day) continue;
      check(+notice[2] === round, 'WOLF_ROUND');
      round++;
      continue;
    }
    // 夜聊原文已经收起。残留的右引号可能是提前截断的消息，不能相信其间的通知。
    check(!quoteDepth(line), 'SPEECH_QUOTE');
    if (!/^- 第\d+夜(?:队友提案\/)?狼队夜聊/.test(line)) continue;
    const entry = wolfProposal.exec(line);
    check(entry && +entry[1] <= day && line === entry[0] + '。', 'WOLF_PROPOSAL');
    const seat = +entry[2], target = +entry[3];
    if (+entry[1] < day || seat === selfSeat) continue;
    check(teammates.includes(seat) && alive.includes(seat) && alive.includes(target) &&
      (proposedAt !== round || proposal === target), 'WOLF_PROPOSAL');
    proposedAt = round;
    proposal = target;
  }
  return { round, proposal };
}

function readPrivate(text, day, brief, options, previous, alive) {
  const { role, selfSeat } = brief;
  const teammates = teammate(text, role, selfSeat);
  check(sameSet(teammates, brief.teammates), 'TEAM_CHANGED');
  const checks = readChecks(text, day, brief, previous);
  const state = role === 'WITCH' ? readPotionState(text, day, selfSeat, options, previous) : {};
  const { round, proposal } = options[0].actionType === 'WOLF_KILL'
    ? wolfNegotiation(text, day, selfSeat, teammates, alive) : { round: 1, proposal: null };
  return { round, privateInfo: { teammates, checks, victim: null, ...state, proposal } };
}

// 私有区的普通说明须在行内配平引号。夜聊可以跨行，最外层引号必须在句末闭合。
function quoteDepth(line, depth = 0, message = false) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '“') depth++;
    if (line[i] !== '”') continue;
    check(depth > 0, 'SPEECH_QUOTE');
    depth--;
    if (message && !depth) check(line.slice(i) === '”。', 'SPEECH_QUOTE');
  }
  return depth;
}

const speechPrefix = /^- 第(\d+)(夜|天)(平票PK自辩)? ([1-8])号(公开发言|遗言|发言)原文：“/;

// 在识别 Markdown 章节之前收起玩家原文。换行、引文和标题都只能是该段发言的一部分。
function isolateSpeeches(text) {
  const lines = text.split('\n');
  const records = [];
  let hidden = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) hidden = /^## [四五]、本局私有信息$/.test(lines[i]);
    const proposal = hidden && wolfProposal.exec(lines[i])?.[0];
    if (proposal && lines[i].startsWith('，并说“', proposal.length)) {
      // 只留下外层提案。引文中的任务标题、提案和通知都不作为平台字段。
      let depth = quoteDepth(lines[i], 0, true);
      while (depth && ++i < lines.length) depth = quoteDepth(lines[i], depth, true);
      check(!depth, 'SPEECH_QUOTE');
      records.push(proposal + '。');
      continue;
    }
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

// 旧版逐席列出夜死与公布日期。短版允许只列夜死、只列公告或前后两行相互印证。
function nightRecord(line, nights) {
  const peace = line.match(/^- 第(\d+)天黎明：平安夜，无公开死亡。$/);
  const row = line.match(/^- 第(\d+)(夜死亡|天公布死亡)(?:（第(\d+)天公布）)?：([1-8号、]+)。?$/);
  if (!row && !peace) return null;
  const day = +(row ?? peace)[1];
  const dead = row ? seatList(row[4]) : [];
  const previous = nights.get(day);
  if (previous) {
    check(previous.length && dead.length, 'DEATH_CONFLICT');
    if (!row[3]) {
      check(row[2] === '天公布死亡' && sameSet(previous, dead), 'DEATH_CONFLICT');
      return { day, dead: [] };
    }
  }
  check(!row?.[3] || row[2] === '夜死亡' && +row[3] === day, 'DEATH_CONFLICT');
  nights.set(day, [...(previous ?? []), ...dead]);
  return { day, dead };
}

function publicEvents(text, window) {
  const { day, primary, selfSeat } = window;
  const events = [];
  const ballots = new Set();
  const missed = [];
  const ties = new Map();
  const nights = new Map();
  let latestRecord = -1;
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
      check((period !== '夜' || type === '遗言') && section.startsWith('第' + date + period) && Boolean(pk) === section.includes('PK') &&
        (type === '遗言') === section.includes('遗言'), 'SPEECH_GROUP');
      const lastWord = type === '遗言';
      if (+date === day && +actor === selfSeat) {
        check(!(lastWord && primary === 'LAST_WORD') &&
          !(!lastWord && primary === 'DAY_SPEAK' && Boolean(pk) === window.pk), 'FUTURE_EVENT');
      }
      add({ type: 'speech', day: +date, seat: +actor, text: speech, lastWord, round: pk ? 2 : 1,
        ...(lastWord && { phase: period === '夜' ? 'night' : 'day' }) },
        period === '夜' ? order.nightWords : lastWord ? order.dayWords : pk ? order.defense : order.speech);
    } else if (section === '公开票线') {
      const tie = line.match(/^- 第(\d+)天首次投票平票：([1-8号、]+)（进入PK）。?$/);
      if (tie) {
        const date = +tie[1];
        check(date >= 1 && date <= day, 'FUTURE_EVENT');
        if (date === day) latestRecord = Math.max(latestRecord, order.vote);
        check(!ties.has(date), 'PK_DUPLICATE');
        ties.set(date, seatList(tie[2]));
        continue;
      }
      const m = line.match(/^- 第(\d+)天(首次投票|平票PK投票)?票型（[^）]*）：(.+)$/);
      if (!m) continue;
      const round = m[2] === '平票PK投票' ? 2 : 1;
      const position = round === 2 ? order.runoff : order.vote;
      check(+m[1] >= 1 && +m[1] <= day, 'FUTURE_EVENT');
      if (+m[1] === day) latestRecord = Math.max(latestRecord, position);
      for (const item of m[3].replace(/。$/, '').split('、')) {
        const vote = item.match(/^([1-8])号(?:->([1-8])号|(?:->)?弃票)$/);
        const skipped = item.match(/^([1-8])号(?:超时|熔断|异常)未投票$/);
        if (!vote && !skipped) continue;
        const actor = +(vote ?? skipped)[1];
        const key = [+m[1], round, actor].join('/');
        check(!ballots.has(key), 'DUPLICATE_VOTE');
        ballots.add(key);
        // 系统未投只用于判断首投是否已经齐全，不能进入主动弃票或实投证据。
        if (skipped) {
          if (+m[1] === day && round === 1) missed.push(actor);
        } else {
          add({ type: 'vote', day: +m[1], seat: actor, target: vote[2] ? +vote[2] : null, round }, position);
        }
      }
    } else if (section === '公开死亡与放逐时间线' || section === '公开事件时间线') {
      const night = nightRecord(line, nights);
      const exile = line.match(/^- 第(\d+)天(?:投票|平票PK)放逐：([1-8])号。?$/);
      const reveal = line.match(/^- 第(\d+)天([1-8])号公开身份为猎人。?$/);
      const result = line.match(/^- ([1-8])号猎人(开枪带走([1-8])号|选择不开枪|(?:熔断|异常|超时)未开枪)。?$/);
      if (night || exile) {
        const phase = night ? 'night' : 'day';
        const deathDay = night ? night.day : +exile[1];
        check(deathDay >= 1 && deathDay <= day, 'FUTURE_EVENT');
        if (night && deathDay === day) latestRecord = Math.max(latestRecord, order.nightDeath);
        for (const seat of night ? night.dead : [+exile[2]]) {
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
  for (const event of events) {
    if (event.type !== 'vote' && !(event.type === 'speech' && !event.lastWord)) continue;
    check(!deaths.some(d => (d.seat === event.seat || d.seat === event.target) &&
      (d.day < event.day || d.day === event.day && d.order < event.order)), 'DEATH_CONFLICT');
  }
  const hunter = events.find(e => e.type === 'hunterResult');
  for (const event of events.filter(e => e.type === 'reveal')) {
    const death = deaths.find(d => d.seat === event.seat && d.day === event.day);
    check(death && death.cause !== 'shot' && (!hunter ||
      (event.seat === hunter.seat && event.day === hunter.day)), 'HUNTER_REVEAL');
    if (death.cause === 'exile') event.order = order.dayReveal;
  }
  const through = latestVisible(window, deaths.some(d => d.day === day && d.seat === selfSeat && d.cause === 'exile'));
  check(latestRecord <= through && events.every(e => e.day !== day || e.order <= through), 'FUTURE_EVENT');
  return { events: events.sort((a, b) => a.day - b.day || a.order - b.order)
    .map(({ order, ...entry }) => entry), tie: ties.get(day), missed };
}

// 所有版式都先验证完整章节和编号。人物上下文、长局策略不参与动作解析。
function turnSections(text, phaseName, full, twelve = false) {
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
  else check(!twelve && !refresh && ['夜狼人行动', '天白天发言'].includes(phaseName), 'TASK_LAYOUT');
  const bodies = parts(text, headings);
  const byName = name => bodies[names.indexOf(name)];
  if (refresh) readCounts(byName(full ? '本局规则' : '本局规则（长局刷新）'), twelve);
  const boundary = byName('本回合合法操作与信息边界');
  check(!standalone || !/^当前只允许的 actionType：/m.test(boundary), 'AMBIGUOUS_CONTRACT');
  return { request: bodies[0], board: bodies[1], identity: bodies[2], table: byName('本局玩家'), hidden: byName('本局私有信息'),
    history: byName('公开记录'), boundary, output: bodies.at(-1) };
}

function tiedSeats(events, missed, alive, day) {
  const votes = events.filter(e => e.type === 'vote' && e.day === day && e.round === 1);
  check(votes.every(v => alive.includes(v.seat) && (v.target === null || alive.includes(v.target))) &&
    missed.every(seat => alive.includes(seat)), 'PK_CANDIDATES');
  if (votes.length + missed.length < alive.length) return [];
  // 复用正式计票规则。此处只算得票数，缺席和主动弃票都不给任何人加票。
  const ballots = Object.fromEntries([...votes.map(v => [v.seat, v.target]), ...missed.map(s => [s, null])]);
  const result = resolveBallot({ alive, targets: alive, ballots });
  check(result.kind === 'pk', 'PK_CANDIDATES');
  return result.leaders;
}

// 只看「本回合任务」。逐行核对字段，避免空白吞掉下一行或格式损坏后误判为无截止。
function readDeadline(request) {
  const rows = request.split(/[\r\n\u2028\u2029]/u).map(line => line.trim()).filter(line => /^-\s*deadlineEpochMs\b/.test(line));
  if (!rows.length) return null;
  const field = /^-\s*deadlineEpochMs\s*[:：]\s*(\d+)$/.exec(rows[0]);
  check(rows.length === 1 && field && Number.isSafeInteger(+field[1]), 'DEADLINE');
  return +field[1];
}

function sectionsOf(text, title, twelve) {
  const protectedText = twelve ? protectTwelveQuotes(text) : isolateSpeeches(text);
  return turnSections(protectedText, title[2], title[3], twelve);
}

function readTurn(text, title, brief, previous, twelve = false) {
  check(brief, 'BRIEF_REQUIRED');
  const [, date, phaseName] = title;
  const day = date === null ? null : +date;
  const all = twelve ? twelveSeats : seats;
  check(twelve === isTwelve(brief.counts) && (!twelve || brief.ruleCode === twelveRule), 'UNSUPPORTED_BOARD');
  const sections = sectionsOf(text, title, twelve);
  const { request, board, identity, table, hidden, history, boundary, output } = sections;
  const { selfSeat, role, counts } = brief;
  check(!previous || previous.selfSeat === selfSeat && previous.role === role &&
    (!twelve || isTwelve(previous.counts)), 'WRONG_PLAYER');
  const compact = /^- 你是 ([1-9]\d*) 号，角色 (\S+)，阵营 (好人|狼人)阵营。$/gm;
  if (/^- (?:你是\d+号玩家|阵营：)/m.test(identity)) {
    check(table !== undefined, 'WRONG_PLAYER');
    const player = longIdentity(identity, twelve);
    check(!compact.test(identity) && player.selfSeat === selfSeat && player.role === role &&
      isWolf(role) === (player.camp === '狼人'), 'WRONG_PLAYER');
  } else {
    check(!twelve || table === undefined, 'WRONG_PLAYER');
    const [, number, name, camp] = one(identity, compact, 'IDENTITY');
    check(+number === selfSeat && (twelve ? twelveRoles : roles).get(name) === role && isWolf(role) === (camp === '狼人'), 'WRONG_PLAYER');
  }
  const phase = day === null ? null : phaseName.startsWith('夜') ? 'night' : 'day';
  const stage = day === null ? phaseName : '第' + date + phaseName;
  check((day === null || Number.isSafeInteger(day) && day > 0) &&
    one(board, /^- 当前阶段：(.+)。$/gm, 'STAGE')[1] === stage, 'STAGE_MISMATCH');
  const alive = seatList(one(board, /^- 目前存活：(.+)。$/gm, 'ALIVE')[1], all);
  const dead = seatList(one(board, /^- 已出局：(.+)。$/gm, 'DEAD')[1], all);
  check(sameSet([...alive, ...dead], all) && alive.length, 'ROSTER');
  if (table !== undefined) {
    const roster = readRoster(table, selfSeat, alive, all);
    check(all.every(s => roster[s] === brief.roster[s]), 'REFRESH_ROSTER');
  }
  const { options, limits } = readContract(phaseName, boundary, output, alive, counts);
  const deadlineMs = readDeadline(request);
  const speakers = [...board.matchAll(/^- 当前(?:发言座位|自辩座位|发表遗言)：(.*)$/gm)];
  check(!speakers.length || (speakers.length === 1 && speakers[0][1].startsWith(selfSeat + '号')), 'SPEAKER');
  const queue = (phaseName === '天白天发言' || phaseName === '天白狼王自爆判断窗口') &&
    speakingQueue(board, { selfSeat, counts, alive }, speakers);
  if (twelve) {
    const view = readTwelveTurn(sections, brief, previous, { day, phase, phaseName, alive, dead, options, limits, queue });
    const speaking = speakingOrder(view, queue);
    if (speaking) view.speaking = speaking;
    return { type: 'turn', deadlineMs, view };
  }
  const primary = options[0].actionType;
  const skill = primary.split('_')[0];
  if (skill === 'HUNTER' && phase === 'night') {
    check(!brief.publicHunter, 'NIGHT_HUNTER');
    one(board, /^- 技能窗口：夜间私下选择。$/gm, 'NIGHT_HUNTER');
  }
  check(['DAY', 'LAST'].includes(skill) || skill === role, 'SKILL_ROLE');
  check(dead.includes(selfSeat) === (primary === 'LAST_WORD' || skill === 'HUNTER'), 'LIFE_STATE');
  const { round: nightRound, privateInfo } = readPrivate(hidden, day, brief, options, previous, alive);
  check(privateInfo.victim === null || alive.includes(privateInfo.victim), 'VICTIM');
  if (skill === 'SEER') check(!privateInfo.checks.some(c => c.day === day), 'FUTURE_EVENT');
  const pk = phaseName.includes('PK');
  const { events, tie, missed } = publicEvents(history, { day, primary, phase, pk, selfSeat });
  const deaths = events.filter(e => e.type === 'death');
  for (const words of events.filter(e => e.type === 'speech' && e.lastWord)) {
    check(dead.includes(words.seat) && (words.phase !== 'night' || words.day === 1), 'LAST_WORD_WINDOW');
    const death = deaths.find(e => e.seat === words.seat);
    if (!death) continue;
    // 枪杀本身记在白天。遗言所属时段随猎人的出局时机。
    const origin = death.cause === 'shot'
      ? deaths.find(d => d.seat === events.find(e => e.type === 'hunterResult' && e.target === words.seat)?.seat)
      : death;
    check(origin && death.day === words.day && origin.phase === words.phase, 'LAST_WORD_WINDOW');
  }
  check(!privateInfo.checks.some(c => deaths.some(d => d.seat === c.seat && d.day < c.day)), 'CHECK_CONFLICT');
  if (primary === 'LAST_WORD' || skill === 'HUNTER') {
    const selfDeath = deaths.find(e => e.seat === selfSeat);
    check(!selfDeath || selfDeath.day === day, 'DEATH_WINDOW');
    if (skill === 'HUNTER') {
      check(selfDeath?.cause !== 'shot' && !events.some(e => e.type === 'hunterResult'), 'HUNTER_RESULT');
    } else {
      const trigger = selfDeath?.cause === 'shot'
        ? deaths.find(e => e.seat === events.find(r => r.type === 'hunterResult')?.seat) : selfDeath;
      check(!(day > 1 && (phase === 'night' || trigger?.cause === 'night')), 'LAST_WORD_WINDOW');
    }
  }
  const pkLines = [...board.matchAll(/^- (?:本次只能投票给)?平票候选：(.*?)(?:（含你）)?。$/gm)];
  check(!pkLines.length || (pk && pkLines.length === 1), 'PK_CANDIDATES');
  const declared = pkLines.length ? seatList(pkLines[0][1]) : null;
  const inferred = pk ? tiedSeats(events, missed, alive, day) : [];
  const pkSeats = pk ? declared ?? tie ?? inferred : [];
  if (pk && (declared || tie || inferred.length)) {
    check(pkSeats.length >= 2 && pkSeats.length < alive.length &&
      pkSeats.every(s => alive.includes(s)) && sameSet(pkSeats, tie ?? pkSeats) &&
      (!inferred.length || sameSet(pkSeats, inferred)), 'PK_CANDIDATES');
    check(pkSeats.includes(selfSeat) === (primary === 'DAY_SPEAK'), 'PK_SPEAKER');
    check(events.every(e => e.day !== day || e.type !== 'speech' || e.round !== 2 || pkSeats.includes(e.seat)), 'PK_SPEAKER');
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
  // PK 放逐后的技能或遗言标题不再含 PK，但二投和自辩已经公开。
  const afterRunoff = (primary === 'LAST_WORD' || skill === 'HUNTER') &&
    events.some(e => e.day === day && e.round === 2);
  const round = pk || afterRunoff ? 2 : nightRound;
  check(events.every(e => e.type !== 'death' || dead.includes(e.seat)), 'DEATH_CONFLICT');
  const view = {
    selfSeat, role, counts, day, phase, round, pk, pkSeats, lastWordNight: phaseName === '夜出局遗言',
    ...(brief.publicHunter && { publicHunter: true }),
    alive, options, limits, events, privateInfo, prior: [],
  };
  const speaking = speakingOrder(view, queue);
  if (speaking) view.speaking = speaking;
  return { type: 'turn', deadlineMs, view };
}

function turnTitle(header) {
  const badge = header.match(/^# 狼人杀 12P · 警徽处置(（自包含）)?$/);
  return badge ? [header, null, '警徽处置', badge[1]] :
    header.match(/^# 狼人杀 (?:8|12)P · 第([1-9]\d*)((?:天|夜).+?)(（自包含）)?$/);
}

// 账本被占用时只用任务区的截止时间限制等待，取锁后仍须核验整个任务。
export function queuedDeadline(input) {
  const text = input.replaceAll('\r\n', '\n').trim();
  const title = turnTitle(text.split('\n', 1)[0]);
  if (!title) return null;
  return readDeadline(sectionsOf(text, title, text.startsWith('# 狼人杀 12P · ')).request);
}

export function parseTask(input, brief, previous) {
  check(typeof input === 'string', 'NOT_TEXT');
  const text = input.replaceAll('\r\n', '\n').trim();
  const header = text.split('\n', 1)[0];
  if (/^# 狼人杀 (?:8|12)P · 本局规则、基础策略与身份确认$/.test(header)) return readBrief(text);
  const title = turnTitle(header);
  check(title, 'UNSUPPORTED_TASK');
  return readTurn(text, title, brief, previous, header.startsWith('# 狼人杀 12P · '));
}
