import { isWolf, twelveSeats, standardTwelve } from '../../core/board.mjs';
import { check, quoteDepth, sameSet } from './contract.mjs';
import { readAttackReport } from './potions.mjs';

export function listOfSeats(value) {
  if (value === '无') return [];
  return value.split('、').map(item => {
    const seat = Number(/^([1-9]\d*)号$/.exec(item)?.[1]);
    check(twelveSeats.includes(seat), 'SEAT_LIST');
    return seat;
  });
}

// 开局与回合都先核对本席专属的系统行。不能凭夜聊、人物说明或引文中的角色名推断身份。
const roleMarkers = [
  ['SEER', /^- 你本人就是预言家/m],
  ['WITCH', /^(?:### 女巫药品状态（当前）|### 女巫夜间私有记录|- (?:你当前的药瓶状态：|狼刀目标是|解药：|毒药：|开局时：解药))/m],
  ['GUARD', /^- (?:开局时：上晚守人：|上一夜(?:守护|你守护|空守|你选择空守))/m],
  ['WHITE_WOLF_KING', /^- 你是白狼王，属于狼人阵营。$/m],
];

function checkPrivateRole({ identity, hidden }, role) {
  for (const [owner, pattern] of roleMarkers) {
    if (pattern.test(identity) || pattern.test(hidden)) check(role === owner, 'PRIVATE_ROLE');
  }
  check(!/^- (?:你是 ?\d+ ?号|阵营：)/m.test(hidden), 'PRIVATE_ROLE');
}

export function readTwelveOpening(sections, role, selfSeat) {
  checkPrivateRole(sections, role);
  check(!/^- 你此前的记录：/m.test(sections.hidden), 'PRIVATE_RECORD');
  return twelveTeam(sections.hidden, role, selfSeat);
}

function twelveTeam(text, role, selfSeat, expected) {
  const lines = text.split('\n').filter(l => /^- (?:开局时：)?你的狼队友/.test(l));
  if (!isWolf(role)) {
    check(!lines.length, 'TEAMMATES');
    return [];
  }
  // 夜里只列在场同伴。最后一狼也可能不再收到同伴行。
  if (!lines.length && expected?.length === 0) return [];
  check(lines.length === 1, 'TEAMMATES');
  const row = /^- (?:开局时：)?你的狼队友是(.+)。$/.exec(lines[0]);
  check(row, 'TEAMMATES');
  const players = listOfSeats(row[1]);
  check(!players.includes(selfSeat) && new Set(players).size === players.length, 'TEAMMATES');
  if (expected) check(sameSet(players, expected), 'TEAM_CHANGED');
  else check(players.length === standardTwelve.WOLF + standardTwelve.WHITE_WOLF_KING - 1, 'TEAMMATES');
  return players;
}

// 只读当前协商单列的提案。历史中的夜聊、本人台词与白狼王私有回复都没有投票权。
function wolfRound(text, { alive, board, primary, selfSeat }, teammates) {
  const proposals = [];
  let selfProposal;
  const rounds = [...board.matchAll(/^- 当前是第(.+)轮协商。$/gm)];
  const round = rounds.length ? +rounds[0][1] : 1;
  check(rounds.length <= 1 && (!rounds.length || primary === 'WOLF_STRIKE' &&
    /^[12]$/.test(rounds[0][1])), 'WOLF_ROUND');
  if (round === 2) {
    // 引文已由 protectTwelveQuotes 合并。只读取队友行之后独立列出的本轮提案。
    const lines = text.split('\n');
    const teamEnd = lines.findIndex(line => line.startsWith('- 你的狼队友是'));
    const seen = new Set();
    for (const row of teamEnd < 0 ? [] : lines.slice(teamEnd + 1)) {
      // 余下行的孤立引号可能来自被提前截断的夜聊，其间的提案不可信。
      check(!quoteDepth(row), 'SPEECH_QUOTE');
      const entry = /^- ([1-9]\d*)号提议刀([1-9]\d*)号(?:，并说“.*”)?。$/.exec(row);
      if (!entry) continue;
      const seat = +entry[1], target = +entry[2];
      check((seat === selfSeat || teammates.includes(seat)) && alive.includes(seat) && alive.includes(target) &&
        !seen.has(seat), 'WOLF_PROPOSAL');
      seen.add(seat);
      if (seat === selfSeat) selfProposal = target;
      else proposals.push({ seat, target });
    }
  }
  return { round, proposals, selfProposal };
}

function records(text, role, { day, primary, selfSeat, events }, skips) {
  const rows = text.split('\n').filter(line => line.startsWith('- 你此前的记录：'));
  if (role === 'GUARD' && day !== null) {
    const single = [...text.matchAll(/^- 上一夜(守护目标：|你守护了)([1-9]\d*)号。$/gm)];
    if (single.length) {
      const acting = primary.startsWith('GUARD_');
      const night = acting ? day - 1 : day;
      const seat = +single[0][2];
      check(!rows.length && single.length === 1 && night >= 1 && twelveSeats.includes(seat) &&
        (single[0][1] === '守护目标：') === acting, 'GUARD_CONFLICT');
      return [{ day: night, seat }];
    }
  }
  if (!rows.length) return [];
  check(rows.length === 1 && rows[0].endsWith('。'), 'PRIVATE_RECORD');
  // 警徽任务本身没有日期。明示的本人出局日只用于排除出局后不可能发生的技能。
  const through = day ?? events.find(e => e.type === 'death' && e.seat === selfSeat)?.day;
  const entries = [];
  const attempts = new Set();
  for (const item of rows[0].slice('- 你此前的记录：'.length, -1).split('；')) {
    const split = /^第([1-9]\d*)夜(.+)$/.exec(item);
    check(split && Number.isSafeInteger(+split[1]) && +split[1] <= through, 'PRIVATE_NIGHT');
    const night = +split[1], body = split[2];
    const scan = /^查验([1-9]\d*)号为(好人|狼人)$/.exec(body);
    const guard = /^你(?:守护了([1-9]\d*)号|选择空守)$/.exec(body);
    const potion = /^你使用(解药救|毒药毒)了([1-9]\d*)号$/.exec(body);
    const skip = /^你选择不使用(解药|毒药)$/.exec(body);
    if (skip || potion) {
      const kind = (skip ?? potion)[1].slice(0, 2);
      const key = night + kind;
      check(!attempts.has(key) && !attempts.has(night + '已救') &&
        (!(potion && kind === '解药') || !attempts.has(night + '毒药')), 'POTION_CONFLICT');
      attempts.add(key);
      if (potion && kind === '解药') attempts.add(night + '已救');
    }
    if (skip && role === 'WITCH') {
      check(night !== day || !primary.startsWith('WITCH_') ||
        skip[1] === '解药' && primary.endsWith('_POISON'), 'POTION_CONFLICT');
      skips.push({ day: night, kind: skip[1] === '解药' ? 'save' : 'poison' });
      continue;
    }
    const result = role === 'SEER' && scan
      ? { seat: +scan[1], wolf: scan[2] === '狼人' }
      : role === 'GUARD' && guard ? { seat: guard[1] ? +guard[1] : null }
      : role === 'WITCH' && potion ? { seat: +potion[2], kind: potion[1] === '解药救' ? 'save' : 'poison' }
      : null;
    check(result && (result.seat === null || twelveSeats.includes(result.seat)) &&
      !entries.some(r => r.day === night), 'PRIVATE_RECORD');
    check(night !== day || !/^(SEER|GUARD|WITCH)_/.test(primary), 'FUTURE_EVENT');
    if (result.seat === selfSeat) check(role !== 'SEER' && (result.kind !== 'save' || night === 1), 'INVALID_SELF');
    entries.push({ day: night, ...result });
  }
  return entries;
}

// 仅平台明示的已结算事实可以跨轮保留，不能以本地准备提交的动作补全结果。
function mergeRecords(prior, current) {
  const nights = new Map();
  for (const entry of [...(prior ?? []), ...current]) {
    const known = nights.get(entry.day);
    check(!known || known.seat === entry.seat && known.wolf === entry.wolf &&
      known.kind === entry.kind, 'PRIVATE_CONFLICT');
    nights.set(entry.day, entry);
  }
  return [...nights.values()].sort((a, b) => a.day - b.day);
}

// 仅对明确的毒口核对该席的出局时间。缺公报时，药量和名单不能合成平安夜。
// 警上和夜间行动的名单尚未扣除当夜死者。无日期的交徽只核至本人出局日。
function checkPoisonDeath({ events, alive, day, primary, selfSeat }, poison) {
  const death = events.find(e => e.type === 'death' && e.seat === poison.seat);
  if (death) return check(death.cause === 'night' && death.day === poison.day, 'POTION_CONFLICT');
  let seen = events.find(e => e.type === 'rosterExit' && e.seat === poison.seat)?.lastAlive;
  if (alive.includes(poison.seat)) {
    const date = day ?? events.find(e => e.type === 'death' && e.seat === selfSeat)?.day;
    const afterDawn = primary.startsWith('DAY_') || ['LAST_WORD', 'SHERIFF_ORDER', 'SHERIFF_BADGE'].includes(primary);
    if (date != null) seen = { day: date, afterDawn };
  }
  check(!seen || poison.day > seen.day || poison.day === seen.day && !seen.afterDawn, 'POTION_CONFLICT');
}

// 从已公布的夜死移除可能的毒口，剩下至多一席须能由狼刀解释。
// 未知守护可守可不守。已守的刀口只有同守同救才会因刀死亡。
function nightOptions(dead, knife, guard, hunter, poison, cannotSaveSelf) {
  function byKnife(seats, saving) {
    if (!seats.length) return true;
    const [seat] = seats;
    return seats.length === 1 && (!knife || knife === seat) && !(saving && seat === cannotSaveSelf) &&
      (guard === undefined || (guard === seat) === saving);
  }
  return {
    none: byKnife(dead, false),
    save: byKnife(dead, true),
    poison: dead.some(seat => seat !== hunter && (!poison || poison === seat) &&
      byKnife(dead.filter(s => s !== seat), false)),
  };
}

// 每瓶药至多使用一次。优先保留必须用药的夜次，其他位置只需两个不同日期即可错开。
// 日期可能很大，只跳过实际排除的夜次。没有已用证据时还可以始终不用。
function choices({ first, last }, excluded, required) {
  const days = new Set(required.filter(d => d >= first && d <= last && !excluded.has(d)));
  if (last === Infinity) days.add(null);
  else {
    for (let day = first; day <= last && days.size < 2; day++) {
      if (!excluded.has(day)) days.add(day);
    }
  }
  return [...days];
}

function checkPotions({ potionProof = {}, potions: facts = [], guards = [] }, context, publicHunter) {
  const { skips = [], victims = [], states = {}, noSave = [] } = potionProof;
  function range(kind) {
    const used = facts.find(f => f.kind === kind);
    let available = states[kind]?.availableThrough ?? 0;
    const spent = states[kind]?.spentBy ?? Infinity;
    for (const skip of skips) if (skip.kind === kind) available = Math.max(available, skip.day);
    if (kind === 'save') {
      for (const victim of victims) {
        // 能看到当夜刀口，说明此前尚未用掉解药。
        available = Math.max(available, victim.day - 1);
        if (victim.day === used?.day) check(victim.seat === used.seat, 'VICTIM');
      }
    }
    check(available < spent && (!used || used.day > available && used.day <= spent), 'POTION_CONFLICT');
    return { first: used?.day ?? available + 1, last: used?.day ?? spent };
  }
  const save = range('save'), poison = range('poison');
  const noRescue = new Set([...noSave, ...skips.filter(s => s.kind === 'poison').map(s => s.day)]);
  const noPoison = new Set();
  const required = [];
  const { events, role, selfSeat } = context;
  const code = role === 'GUARD' ? 'GUARD_CONFLICT' : 'POTION_CONFLICT';
  if (publicHunter) {
    // 仅在开局明确公开询枪时排除夜间私枪。未见公报不能当作平安夜。
    const nights = new Map();
    for (const event of events) {
      if (event.type === 'peacefulNight') nights.set(event.day, []);
      if (event.type !== 'death' || event.cause !== 'night') continue;
      if (!nights.has(event.day)) nights.set(event.day, []);
      nights.get(event.day).push(event.seat);
    }
    const poisoned = facts.find(f => f.kind === 'poison');
    const saved = facts.find(f => f.kind === 'save');
    const hunter = events.find(e => e.type === 'reveal' && e.role === 'HUNTER')?.seat;
    if (poisoned) checkPoisonDeath(context, poisoned);
    for (const [day, dead] of nights) {
      const knife = saved?.day === day ? saved.seat : victims.find(v => v.day === day)?.seat;
      const guard = guards.find(g => g.day === day)?.seat;
      const noSelfSave = role === 'WITCH' && day > 1 ? selfSeat : null;
      const options = nightOptions(dead, knife, guard, hunter, poisoned?.seat, noSelfSave);
      if (!options.none) required.push(day);
      if (!options.save) noRescue.add(day);
      if (!options.poison) noPoison.add(day);
    }
  }
  check(required.length <= 2, code);
  const saves = choices(save, noRescue, required);
  const poisons = choices(poison, noPoison, required);
  check(saves.some(s => poisons.some(p => (s === null || s !== p) && required.every(d => d === s || d === p))), code);
}

function potions(text, current, skips, { options, day, primary, alive, selfSeat, events }, previous) {
  const facts = mergeRecords(previous?.privateInfo.potions, current);
  const spent = new Set(previous?.privateInfo.spentPotions);
  check(new Set(facts.map(r => r.kind)).size === facts.length, 'POTION_CONFLICT');
  // 同夜刀毒叠加也不会公开询枪。只核对本席已确认的毒药目标，不用刀口或拟交动作代替。
  const poison = facts.find(r => r.kind === 'poison');
  if (poison) check(!events.some(e => e.day === poison.day && e.seat === poison.seat &&
    e.type === 'reveal' && e.role === 'HUNTER'), 'POTION_CONFLICT');
  for (const { kind } of facts) spent.add(kind === 'save' ? 'WITCH_SAVE' : 'WITCH_POISON');
  const proof = structuredClone(previous?.privateInfo.potionProof ?? {});
  for (const skip of skips) {
    proof.skips ??= [];
    if (!proof.skips.some(s => s.day === skip.day && s.kind === skip.kind)) proof.skips.push(skip);
  }
  const acting = primary.startsWith('WITCH_');
  const states = text.split('\n').filter(l => l.startsWith('- 你当前的药瓶状态：'));
  if (states.length) {
    const match = /^- 你当前的药瓶状态：解药(可用|已用)；毒药(可用|已用)。$/.exec(states[0]);
    check(states.length === 1 && match, 'POTION_STATE');
    // 询问技能时当夜尚未结算，遗言和警选时已过当夜。无日期的警徽处置只能追溯本人出局日。
    const through = acting ? day - 1 : day ?? events.find(e => e.type === 'death' && e.seat === selfSeat)?.day;
    for (const [kind, status] of [['save', match[1]], ['poison', match[2]]]) {
      const name = kind === 'save' ? 'WITCH_SAVE' : 'WITCH_POISON';
      if (status === '已用') spent.add(name);
      else check(!spent.has(name), 'POTION_CONFLICT');
      if (through == null) continue;
      proof.states ??= {};
      const state = proof.states[kind] ??= {};
      if (status === '已用') state.spentBy = Math.min(state.spentBy ?? through, through);
      else state.availableThrough = Math.max(state.availableThrough ?? 0, through);
    }
  }
  check(options.every(o => !spent.has(o.actionType.replace('WITCH_SKIP_', 'WITCH_'))), 'POTION_SPENT');
  const info = {};
  if (facts.length) info.potions = facts;
  if (spent.size) info.spentPotions = [...spent].sort();
  if (acting) {
    const afterSave = previous?.day === day && previous.options[0].actionType.endsWith('_SAVE') &&
      primary.endsWith('_POISON');
    const prior = afterSave ? previous.privateInfo.victim : null;
    const victims = text.split('\n').filter(line => line.startsWith('- 狼刀目标是'));
    const victim = victims.length ? Number(/^- 狼刀目标是([1-9]\d*)号。$/.exec(victims[0])?.[1]) : prior;
    check(victims.length <= 1 && (!prior || prior === victim) &&
      (victim === null || alive.includes(victim) && !spent.has('WITCH_SAVE')), 'VICTIM');
    const save = options.find(o => o.actionType === 'WITCH_SAVE');
    if (save) check(sameSet(save.targets, [victim]) && (day === 1 || victim !== selfSeat), 'VICTIM');
    // 询毒说明当夜没有救人，但解药可能早已用完。只有当轮实有用药选项才证明此前可用。
    if (!save) {
      proof.noSave ??= [];
      if (!proof.noSave.includes(day)) proof.noSave.push(day);
    }
    for (const [action, kind] of [['WITCH_SAVE', 'save'], ['WITCH_POISON', 'poison']]) {
      if (!options.some(o => o.actionType === action)) continue;
      proof.states ??= {};
      const state = proof.states[kind] ??= {};
      state.availableThrough = Math.max(state.availableThrough ?? 0, day - 1);
    }
    if (victim !== null) proof.victims = mergeRecords(proof.victims, [{ day, seat: victim }]);
    info.victim = victim;
    readAttackReport(text, day, primary, info, true);
  }
  if (Object.keys(proof).length) info.potionProof = proof;
  return info;
}

export function readTwelvePrivate(sections, brief, previous, context) {
  const text = sections.hidden;
  const { role, selfSeat, teammates } = brief;
  const { primary, alive } = context;
  checkPrivateRole(sections, role);
  const visible = primary === 'WOLF_STRIKE' ? teammates.filter(s => alive.includes(s)) : teammates;
  twelveTeam(text, role, selfSeat, visible);
  const info = { teammates, checks: [], victim: null, proposal: null };
  if (isWolf(role)) {
    const history = text.split('\n').filter(l => l.startsWith('- 你此前的记录：'));
    check(history.length <= 1, 'PRIVATE_RECORD');
    if (history.length) {
      check(/^- 你此前的记录：第[1-9]\d*夜狼队/.test(history[0]) ||
        role === 'WHITE_WOLF_KING' && history[0].startsWith('- 你此前的记录：WOLF_KING_PRIVATE_REPLY:'), 'PRIVATE_ROLE');
    }
    const { round, proposals, selfProposal } = wolfRound(text, context, teammates);
    if (primary === 'WOLF_STRIKE') {
      if (selfProposal !== undefined) info.selfProposal = selfProposal;
      info.proposals = proposals;
      info.proposal = proposals.at(-1)?.target ?? null;
    }
    return { privateInfo: info, round };
  }
  const skips = [];
  const current = records(text, role, context, skips);
  if (role === 'SEER') {
    info.checks = mergeRecords(previous?.privateInfo.checks, current);
    const camps = new Map();
    for (const { wolf, seat } of info.checks) {
      check(!camps.has(seat) || camps.get(seat) === wolf, 'CHECK_CONFLICT');
      camps.set(seat, wolf);
    }
    check(context.options.every(o => o.actionType !== 'SEER_CHECK' || !o.targets.includes(selfSeat)), 'INVALID_SELF');
  } else if (role === 'GUARD') {
    info.guards = mergeRecords(previous?.privateInfo.guards, current);
    for (const [i, record] of info.guards.entries()) {
      const before = info.guards[i - 1];
      if (record.seat !== null && before?.day === record.day - 1) {
        check(record.seat !== before.seat, 'GUARD_CONFLICT');
      }
    }
    const last = info.guards.find(g => g.day === context.day - 1);
    if (last?.seat) {
      check(context.options.every(o => o.actionType !== 'GUARD_ACT' || !o.targets.includes(last.seat)), 'GUARD_CONFLICT');
    }
  } else if (role === 'WITCH') {
    Object.assign(info, potions(text, current, skips, context, previous));
  }
  // 后续节选可能补齐早先的死讯。复核所有已确认的技能目标，同夜结算出局仍可被选中。
  for (const { day, seat } of [...info.checks, ...(info.guards ?? []), ...(info.potions ?? [])]) {
    if (seat === null) continue;
    const before = previous && (previous.day < day || previous.day === day &&
      previous.phase === 'night' && /^(GUARD|SEER|WITCH)_/.test(previous.options[0].actionType));
    if (before) check(previous.alive.includes(seat), 'PRIVATE_CONFLICT');
    check(!context.events.some(e => e.seat === seat && (e.type === 'death' || e.type === 'rosterExit') &&
      (e.day < day || e.day === day && e.type === 'rosterExit' && e.beforeNight === true)), 'DEATH_CONFLICT');
  }
  if (role === 'WITCH' || role === 'GUARD' && brief.publicHunter) checkPotions(info, context, brief.publicHunter);
  return { privateInfo: info, round: 1 };
}
