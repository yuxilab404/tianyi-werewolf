import { twelveSeats } from '../../core/board.mjs';
import { check, one, sameSet } from './contract.mjs';
import { twelveActor } from './twelve-contract.mjs';
import { readTwelvePrivate, listOfSeats } from './twelve-private.mjs';
import { readTwelvePublic } from './twelve-public.mjs';

// 先封装玩家原文，随后才识别标题和事实行。公开记录模块在取出发言后还原换行。
export function protectTwelveQuotes(text) {
  check(!text.includes('\uE000'), 'TASK_LAYOUT');
  const lines = text.split(/[\n\r\u2028\u2029]/);
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    const speech = /^- 第\d+天(?:警上)? \d+号(?:公开发言|遗言)原文：“/.test(row);
    const message = /^- \d+号提议刀\d+号，并说“/.test(row);
    if (!speech && !message) {
      result.push(row);
      continue;
    }
    const start = i;
    const suffix = speech ? '”' : '”。';
    let depth = 0;
    let end = -1;
    for (; i < lines.length; i++) {
      // 不能把本人记录或私聊并入另一栏。缺失闭合符时拒绝，保留玩家自己的半个引号。
      if (/^## [五六七]、(?:公开记录|本人记录)$/.test(lines[i])) break;
      if (end >= start && /^(?:### |- 第\d+天|- \d+号提议刀)/.test(lines[i])) break;
      for (const c of lines[i]) {
        if (c === '“') depth++;
        else if (c === '”' && depth) depth--;
      }
      if (lines[i].endsWith(suffix)) {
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

function checkIdentity(identity, { primary, role, selfSeat }, publicState) {
  const badges = identity.split('\n').filter(l => l === '- 你是当前警长。');
  const kings = identity.split('\n').filter(l => l === '- 你是白狼王，属于狼人阵营。');
  check(kings.length === Number(role === 'WHITE_WOLF_KING'), 'WRONG_PLAYER');
  check(badges.length <= 1, 'SHERIFF_IDENTITY');
  if (badges.length) {
    check(publicState.sheriffSeat === undefined || publicState.sheriffSeat === selfSeat, 'SHERIFF_IDENTITY');
    publicState.sheriffSeat = selfSeat;
  }
  if (['SHERIFF_ORDER', 'SHERIFF_BADGE'].includes(primary)) {
    check(publicState.sheriffSeat === selfSeat, 'SHERIFF_IDENTITY');
  }
}

function checkCandidates(context, publicState) {
  const { board, primary, selfSeat, day, alive, pk, sheriffPk, options } = context;
  const targets = name => options.find(o => o.actionType === name)?.targets;
  const { sheriffEntrants, sheriffCandidates } = publicState;
  for (const [key, action] of [['可带走目标', 'WOLF_KING_EXPLODE'], ['可开枪目标', 'HUNTER_SHOOT'],
    ['可传徽候选', 'SHERIFF_BADGE'], ['可投候选人', 'SHERIFF_VOTE']]) {
    const seats = rosterField(board, key);
    if (seats) check(sameSet(seats, targets(action)), 'TARGET_MISMATCH');
  }
  if (primary.startsWith('SHERIFF_') && !['SHERIFF_ORDER', 'SHERIFF_BADGE'].includes(primary)) {
    check(day === 1 && sameSet(alive, twelveSeats), 'SHERIFF_WINDOW');
    if (primary === 'SHERIFF_SPEAK') {
      const seats = rosterField(board, sheriffPk ? 'PK 台候选' : '警上候选人');
      const known = sheriffPk ? sheriffCandidates : sheriffEntrants;
      check((seats || known)?.includes(selfSeat) && (!seats || !known || sameSet(seats, known)) &&
        (!sheriffCandidates || sheriffCandidates.includes(selfSeat)) &&
        !rosterField(board, '已退水')?.includes(selfSeat), 'SHERIFF_CANDIDATES');
    }
    if (primary === 'SHERIFF_VOTE') {
      check(!sheriffEntrants?.includes(selfSeat) && !targets(primary).includes(selfSeat) &&
        (!sheriffCandidates || sameSet(sheriffCandidates, targets(primary))), 'SHERIFF_CANDIDATES');
    }
  }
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
  const swallowed = events.some(e => e.type === 'sheriffResult' && e.day === day && e.reason === 'EXPLODE_SWALLOWED');
  if (swallowed) check(hunter, words ? 'LAST_WORD_WINDOW' : 'DAY_WINDOW');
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

export function readTwelveTurn({ identity, board, hidden, history }, brief, previous, turn) {
  const { selfSeat, role, counts } = brief;
  const { options, day, phaseName, phase, limits } = turn;
  const primary = options[0].actionType;
  check(options.every(o => twelveActor(o.actionType, role, selfSeat, o.targets)), 'SKILL_ROLE');
  const window = kingStage(board, primary);
  const sheriffPk = phaseName.startsWith('天警长竞选') && phaseName.includes('PK') || window === '警上PK发言';
  const pk = phaseName.startsWith('天平票 PK ') || window === '放逐PK发言';
  const context = { ...turn, selfSeat, role, counts, board, primary, sheriffPk, pk };
  const publicState = readTwelvePublic(history, { ...context, previous });
  const { events } = publicState;
  checkIdentity(identity, context, publicState);
  const live = checkLife(context, events);
  const pkSeats = checkCandidates(context, publicState);
  const facts = readTwelvePrivate({ identity, hidden }, brief, previous, { ...context, events });
  // 放逐 PK 自辩时自爆可能提前触发猎人，尚无二投也要保留已发生的自辩。警选另计。
  const afterRunoff = (primary === 'LAST_WORD' || primary.startsWith('HUNTER_')) &&
    events.some(e => e.day === day && !e.sheriff && !e.lastWord && e.round === 2 &&
      ['speech', 'missedSpeech', 'vote', 'missedVote'].includes(e.type));
  const round = pk || sheriffPk || afterRunoff ? 2 : facts.round;
  const view = {
    ...publicState, selfSeat, role, counts, day, phase, phaseName, round, pk, pkSeats, sheriffPk,
    lastWordNight: phaseName === '夜出局遗言', ...(brief.publicHunter && { publicHunter: true }),
    ...live, options, limits, privateInfo: facts.privateInfo, prior: [],
  };
  if (window) {
    const sheriff = window.startsWith('警上');
    if (sheriff) check(day === 1 && sameSet(live.alive, twelveSeats), 'SHERIFF_WINDOW');
    const spoken = events.filter(e => ['speech', 'missedSpeech'].includes(e.type) && !e.lastWord &&
      e.day === day && e.sheriff === sheriff && e.round === round);
    view.windowKey = (sheriff ? 'sheriff-' : 'day-') + spoken.length;
  }
  return view;
}
