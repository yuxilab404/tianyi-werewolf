import { isDeepStrictEqual } from 'node:util';
import { twelveSeats } from '../../core/board.mjs';
import { isPublic } from '../../core/visibility.mjs';
import { check, one, quoteDepth, quoteSection, sameSet } from './contract.mjs';
import { twelveActor } from './twelve-contract.mjs';
import { readTwelvePrivate, listOfSeats } from './twelve-private.mjs';
import { readTwelvePublic } from './twelve-public.mjs';

// 先封装玩家原文，随后才识别标题和事实行。公开记录模块在取出发言后还原换行。
export function protectTwelveQuotes(text) {
  check(!text.includes('\uE000'), 'TASK_LAYOUT');
  const lines = text.split(/[\n\r\u2028\u2029]/);
  const result = [];
  let section;
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (row.startsWith('## ')) section = quoteSection(row);
    const hidden = section === 'private';
    const speech = section === 'public' && /^- 第\d+天(?:警上)? \d+号(?:公开发言|遗言)原文：“/.test(row);
    const message = hidden && /^- \d+号提议刀\d+号，并说“/.test(row);
    const history = hidden && /^- 你此前的记录：(?:第[1-9]\d*夜狼队|WOLF_KING_PRIVATE_REPLY:)/.test(row);
    if (!speech && !message && !history) {
      result.push(row);
      continue;
    }
    const start = i;
    let depth = 0;
    let end = -1;
    for (; i < lines.length; i++) {
      // 不能把本人记录或私聊并入另一栏。只对公开发言保留玩家自己的半个引号。
      if (/^## [五六七]、(?:公开记录|本人记录)$/.test(lines[i])) break;
      if (end >= start && /^(?:### |- 第\d+天|- \d+号提议刀)/.test(lines[i])) break;
      // 历史行可在引文后续写结算结果，当前提案的外层引号须在句末闭合。
      if (!speech) {
        depth = quoteDepth(lines[i], depth, message);
        if (depth) continue;
        end = i;
        break;
      }
      for (const c of lines[i]) {
        if (c === '“') depth++;
        else if (c === '”' && depth) depth--;
      }
      if (lines[i].endsWith('”')) {
        end = i;
        if (depth === 0) break;
      }
    }
    check(end >= start, 'SPEECH_QUOTE');
    i = end;
    result.push(lines.slice(start, i + 1).join('\uE000'));
  }
  return result.join('\n');
}

function rosterField(board, key) {
  const prefix = '- ' + key + '：';
  const values = board.split('\n').filter(l => l.startsWith(prefix));
  if (!values.length) return;
  check(values.length === 1 && values[0].endsWith('。'), 'SEAT_LIST');
  const seats = listOfSeats(values[0].slice(prefix.length, -1).replace(/（含你）$/, ''));
  check(new Set(seats).size === seats.length, 'SEAT_LIST');
  return seats;
}

function checkIdentity(identity, { primary, role, selfSeat }, publicState, fullIdentity) {
  const badges = identity.split('\n').filter(l => l === '- 你是当前警长。');
  const kings = identity.split('\n').filter(l => l === '- 你是白狼王，属于狼人阵营。');
  // 随座位表下发的完整身份已经在 readTurn 核对过角色和阵营，短版另有标记。
  check(role === 'WHITE_WOLF_KING' ? kings.length === 1 || fullIdentity && !kings.length
    : !kings.length, 'WRONG_PLAYER');
  check(badges.length <= 1, 'SHERIFF_IDENTITY');
  if (badges.length) {
    check(publicState.sheriffSeat === undefined || publicState.sheriffSeat === selfSeat, 'SHERIFF_IDENTITY');
    publicState.sheriffSeat = selfSeat;
  }
  if (['SHERIFF_ORDER', 'SHERIFF_BADGE'].includes(primary)) {
    check(publicState.sheriffSeat === selfSeat, 'SHERIFF_IDENTITY');
  }
}

function checkElection(context, publicState) {
  const { board, primary, selfSeat, day, alive, sheriffPk, options, window } = context;
  const { sheriffEntrants, sheriffCandidates, sheriffSeat, events } = publicState;
  const signing = ['SHERIFF_JOIN', 'SHERIFF_DECLINE'].includes(primary);
  const voting = primary === 'SHERIFF_VOTE';
  const speaking = primary === 'SHERIFF_SPEAK';
  if (!signing && !voting && !speaking && !window?.startsWith('警上')) return;
  check(day === 1 && sameSet(alive, twelveSeats) && sheriffSeat === undefined, 'SHERIFF_WINDOW');
  const { panel, priorElection } = context;
  const withdrawn = events.filter(e => e.type === 'sheriffWithdraw').map(e => e.seat);
  const entrants = sheriffEntrants ?? panel;
  if (signing) return check(!entrants, 'SHERIFF_WINDOW');
  check(!panel || sameSet(panel, entrants), 'SHERIFF_CANDIDATES');
  check(!entrants || entrants.length >= 2 && entrants.length < alive.length, 'SHERIFF_WINDOW');
  check(!entrants || withdrawn.every(s => entrants.includes(s)), 'SHERIFF_CANDIDATES');
  const active = (sheriffCandidates ?? entrants)?.filter(s => !withdrawn.includes(s));
  // 退水不改变最初的发言队列和警下名单。只剩一人时走完首轮发言，随后直接当选。
  if (!sheriffPk && !voting) {
    if (speaking) check(active?.includes(selfSeat), 'SHERIFF_CANDIDATES');
    return;
  }
  const declared = sheriffPk ? rosterField(board, 'PK 台候选') : undefined;
  const voted = events.some(e => e.type === 'sheriffVote' || e.type === 'missedVote' && e.sheriff);
  const knownPk = priorElection?.pk ? priorElection.candidates : undefined;
  const choices = voting ? options[0].targets : declared ?? knownPk ?? (voted ? active : undefined);
  // 退水者不能投票。缺报名表时，只用已知参选人数的下限排除不可能的平票。
  const first = events.find(e => e.type === 'sheriffChoices')?.seats;
  const minimum = entrants?.length ?? withdrawn.length + (first?.length ?? choices?.length ?? 2);
  const maxVoters = alive.length - minimum;
  check(maxVoters >= (sheriffPk ? Math.max(2, choices?.length ?? 0) : 1) &&
    (!sheriffPk || !active || active.length >= 2), 'SHERIFF_CANDIDATES');
  if (priorElection?.candidates && choices) {
    check(priorElection.pk ? sheriffPk && sameSet(choices, priorElection.candidates) :
      choices.every(s => priorElection.candidates.includes(s)), 'SHERIFF_CANDIDATES');
  }
  if (voting) check(!entrants?.includes(selfSeat) && !withdrawn.includes(selfSeat) &&
    !choices.includes(selfSeat), 'SHERIFF_CANDIDATES');
  if (speaking) check((choices ?? active)?.includes(selfSeat), 'SHERIFF_CANDIDATES');
  if (!choices) {
    // 缺首投又没有给 PK 名单时，仍在竞选的人并不一定都上了 PK 台。
    delete publicState.sheriffCandidates;
    return;
  }
  check(choices.length >= 2 && choices.length < alive.length && !choices.some(s => withdrawn.includes(s)) &&
    (!declared || sameSet(declared, choices)), 'SHERIFF_CANDIDATES');
  // 首投缺失时只核对 PK 名单是否仍有资格。实票已公开时必须恰好是并列最高者。
  if (active) check(sheriffPk && !voted ? choices.every(s => active.includes(s)) : sameSet(choices, active),
    'SHERIFF_CANDIDATES');
  publicState.sheriffCandidates = choices;
}

function checkCandidates(context, publicState) {
  const { board, primary, selfSeat, alive, pk, options } = context;
  const targets = name => options.find(o => o.actionType === name)?.targets;
  for (const [key, action] of [['可带走目标', 'WOLF_KING_EXPLODE'], ['可开枪目标', 'HUNTER_SHOOT'],
    ['可传徽候选', 'SHERIFF_BADGE'], ['可投候选人', 'SHERIFF_VOTE']]) {
    const seats = rosterField(board, key);
    if (seats) check(sameSet(seats, targets(action)), 'TARGET_MISMATCH');
  }
  checkElection(context, publicState);
  const declarations = ['本次只能投票给平票候选', '平票候选', '放逐 PK 台候选']
    .map(key => rosterField(board, key)).filter(Boolean);
  if (!pk) {
    check(!declarations.length, 'PK_CANDIDATES');
    return [];
  }
  if (publicState.pkSeats?.length) declarations.push(publicState.pkSeats);
  if (targets('DAY_VOTE')) declarations.push(targets('DAY_VOTE'));
  const [seats] = declarations;
  check(seats?.length >= 2 && seats.length < alive.length && seats.every(s => alive.includes(s)) &&
    declarations.every(group => sameSet(group, seats)), 'PK_CANDIDATES');
  if (!primary.startsWith('WOLF_KING_')) check(seats.includes(selfSeat) === (primary === 'DAY_SPEAK'), 'PK_SPEAKER');
  return seats;
}

const hunterReasons = new Map([
  ['night', '你已在夜间出局。'], ['exile', '你被白天投票放逐。'], ['explode', '你被白狼王自爆带走。'],
]);

function checkLife({ primary, phase, day, selfSeat, board, alive, options }, events) {
  const deaths = events.filter(e => e.type === 'death');
  const own = deaths.find(e => e.seat === selfSeat);
  const hunter = primary.startsWith('HUNTER_');
  const words = primary === 'LAST_WORD';
  const badge = primary === 'SHERIFF_BADGE';
  const exploded = events.some(e => e.day === day && (e.type === 'death' && e.cause === 'selfDestruct' ||
    e.type === 'sheriffResult' && e.reason === 'EXPLODE_SWALLOWED'));
  if (exploded) check(hunter, words ? 'LAST_WORD_WINDOW' : 'DAY_WINDOW');
  const reasons = board.split('\n').filter(l => l.startsWith('- 触发原因：'));
  const matchesTrigger = reasons.length === 1 && reasons[0] === '- 触发原因：' + hunterReasons.get(own?.cause);
  const conflict = deaths.filter(d => alive.includes(d.seat));
  if (conflict.length) {
    // 自爆连带猎人时，面板可能还没扣除这两席。以同一任务的公开出局记录和触发原因共同核对。
    check(hunter && own?.cause === 'explode' && own.day === day && matchesTrigger &&
      conflict.every(d => d.day === day && ['selfDestruct', 'explode'].includes(d.cause)), 'DEATH_CONFLICT');
  }
  const live = alive.filter(s => !conflict.some(d => d.seat === s));
  check(!live.includes(selfSeat) === (hunter || words || badge), 'LIFE_STATE');
  if (hunter || words) check(!own || own.day === day, 'DEATH_WINDOW');
  if (hunter) {
    check(!options.some(o => o.targets.includes(selfSeat)), 'INVALID_SELF');
    const revealed = events.some(e => e.type === 'reveal' && e.role === 'HUNTER' && e.seat === selfSeat && e.day === day);
    check(phase === 'day' && revealed && hunterReasons.has(own?.cause) &&
      !events.some(e => e.type === 'hunterResult'), 'HUNTER_RESULT');
    check(!reasons.length || matchesTrigger, 'HUNTER_TRIGGER');
  }
  if (words) {
    const speaker = one(board, /^- 当前发表遗言：([1-9]\d*)号。.*$/gm, 'SPEAKER');
    const shooter = events.find(e => e.type === 'hunterResult' && e.target === selfSeat)?.seat;
    const origin = own?.cause === 'shot' ? deaths.find(e => e.seat === shooter) : own;
    check(+speaker[1] === selfSeat && !['selfDestruct', 'explode'].includes(origin?.cause), 'LAST_WORD_WINDOW');
    if (phase === 'night') {
      check(day === 1 && /^- 遗言阶段：首夜遗言。$/m.test(board) && origin?.cause !== 'exile', 'LAST_WORD_WINDOW');
    } else check(origin?.cause !== 'night', 'LAST_WORD_WINDOW');
  }
  return conflict.length ? { alive: live, reportedAlive: alive } : { alive };
}

function kingStage(board, primary) {
  if (!primary.startsWith('WOLF_KING_')) return;
  return one(board, /^- 此刻处于(警上发言|警上PK发言|普通白天发言|放逐PK发言)阶段，可以发动自爆。$/gm, 'KING_WINDOW')[1];
}

export function windowSpeeches(view, sheriff) {
  return view.events.filter(e => (e.type === 'speech' || e.type === 'missedSpeech') && isPublic(e) &&
    !e.lastWord && e.day === view.day && e.sheriff === sheriff && e.round === view.round);
}

export function advancesWindow(before, current) {
  return current.length > before.length && isDeepStrictEqual(before, current.slice(0, before.length));
}

// 同轮节选只能接在上次公报的末尾。没有重叠时，普通白天必须能用完整顺位逐席证明先后。
function restoreWindow(view, previous, sheriff, queue) {
  if (previous?.day !== view.day || previous.phase !== view.phase || previous.round !== view.round ||
      !sameSet(previous.alive, view.alive)) return;
  const speak = sheriff ? 'SHERIFF_SPEAK' : 'DAY_SPEAK';
  if (previous.options[0].actionType !== speak && !previous.windowKey?.startsWith(sheriff ? 'sheriff-' : 'day-')) return;
  const before = windowSpeeches(previous, sheriff);
  const current = windowSpeeches(view, sheriff);
  if (!before.length || !current.length) return;
  const start = before.findIndex(e => e.seat === current[0].seat);
  if (start === 0) return;
  const prefix = start < 0 ? before : before.slice(0, start);
  const merged = [...prefix, ...current];
  const seats = merged.map(e => e.seat);
  if (new Set(seats).size !== seats.length || !advancesWindow(before, merged)) return;
  const own = view.options[0].actionType === speak;
  const order = !sheriff && view.round === 1 && queue;
  if (start < 0 && !order) return;
  if (order && (!isDeepStrictEqual(order.spoken, seats) || own && order.pending[0] !== view.selfSeat)) return;
  check(!own || !seats.includes(view.selfSeat), 'FUTURE_EVENT');
  view.events.splice(view.events.indexOf(current[0]), 0, ...prefix);
}

export function readTwelveTurn({ identity, table, board, hidden, history }, brief, previous, turn) {
  const { selfSeat, role, counts } = brief;
  const { options, day, phaseName, phase, limits } = turn;
  const primary = options[0].actionType;
  check(options.every(o => twelveActor(o.actionType, role, selfSeat, o.targets)), 'SKILL_ROLE');
  const window = kingStage(board, primary);
  const sheriffPk = phaseName.startsWith('天警长竞选') && phaseName.includes('PK') || window === '警上PK发言';
  const pk = phaseName.startsWith('天平票 PK ') || window === '放逐PK发言';
  const panel = rosterField(board, '警上候选人');
  const panelWithdrawn = rosterField(board, '已退水');
  check(!panelWithdrawn?.length || day === 1, 'SHERIFF_WINDOW');
  const priorElection = previous && (previous.sheriffPk || previous.options[0].actionType === 'SHERIFF_VOTE')
    ? { pk: previous.sheriffPk, candidates: previous.sheriffCandidates } : undefined;
  const context = { ...turn, selfSeat, role, counts, board, primary, sheriffPk, pk, window,
    panel, panelWithdrawn, priorElection,
    holder: identity.split('\n').includes('- 你是当前警长。') &&
      (primary === 'SHERIFF_ORDER' || primary.startsWith('DAY_')) };
  const publicState = readTwelvePublic(history, { ...context, previous });
  const { events } = publicState;
  checkIdentity(identity, context, publicState, table !== undefined);
  const live = checkLife(context, events);
  const pkSeats = checkCandidates(context, publicState);
  const facts = readTwelvePrivate({ identity, hidden }, brief, previous, { ...context, events });
  // 放逐 PK 自辩时自爆可能提前触发猎人，尚无二投也要保留已发生的自辩。警选另计。
  const afterRunoff = (primary === 'LAST_WORD' || primary.startsWith('HUNTER_')) &&
    events.some(e => e.day === day && !e.sheriff && !e.lastWord &&
      (e.type === 'death' && e.cause === 'exile' && e.pk ||
        e.round === 2 && ['speech', 'missedSpeech', 'vote', 'missedVote'].includes(e.type)));
  const round = pk || sheriffPk || afterRunoff ? 2 : facts.round;
  const view = {
    ...publicState, selfSeat, role, counts, day, phase, phaseName, round, pk, pkSeats, sheriffPk,
    lastWordNight: phaseName === '夜出局遗言', ...(brief.publicHunter && { publicHunter: true }),
    ...live, options, limits, privateInfo: facts.privateInfo, prior: [],
  };
  if (role === 'WHITE_WOLF_KING' && (window || primary.endsWith('_SPEAK'))) {
    const sheriff = window ? window.startsWith('警上') : primary === 'SHERIFF_SPEAK';
    restoreWindow(view, previous, sheriff, turn.queue);
    if (window) {
      const spoken = windowSpeeches(view, sheriff);
      const last = spoken.at(-1);
      // 本人已经在末位合并窗口作过选择时，不再补问。仅看本轮已核实的完整名单和公开发言。
      const merged = previous?.day === day && previous.round === round &&
        previous.options.some(o => o.actionType === (sheriff ? 'SHERIFF_SPEAK' : 'DAY_SPEAK')) &&
        previous.options.some(o => o.actionType === 'WOLF_KING_EXPLODE');
      if (merged && last?.type === 'speech' && last.seat === selfSeat) {
        const pool = sheriff ? (sheriffPk ? view.sheriffCandidates : view.sheriffEntrants) :
          pk ? pkSeats : view.alive;
        check(!sameSet(pool, spoken.map(e => e.seat)), 'STALE_TASK');
      }
      view.windowKey = (sheriff ? 'sheriff-' : 'day-') + spoken.length;
    }
  }
  return view;
}
