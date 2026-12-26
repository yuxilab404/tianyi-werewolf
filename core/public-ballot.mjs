import { eightSeats, standardEight } from './board.mjs';
import { inWindow, readableSpeech, speechPlaceholder } from './visibility.mjs';

const isSeat = n => eightSeats.includes(n);
const isDay = n => Number.isSafeInteger(n) && n > 0;
const unavailable = reason => ({ vote: null, world: null, reasons: { vote: reason, world: reason } });

function windowError(view) {
  const { counts, day, phase, round, pk, pkSeats = [], alive, selfSeat, options } = view;
  if (!counts || Object.keys(counts).length !== Object.keys(standardEight).length ||
      !Object.entries(standardEight).every(([role, n]) => counts[role] === n)) return 'BOARD';
  if (view.role !== 'VILLAGER') return 'ROLE';
  if (!isDay(day) || phase !== 'day' || round !== 1 || pk !== false ||
      !Array.isArray(pkSeats) || pkSeats.length) return 'WINDOW';
  if (!Array.isArray(alive) || alive.length < 3 || alive.length > eightSeats.length ||
      !Array.from(alive).every(isSeat) || new Set(alive).size !== alive.length ||
      !alive.includes(selfSeat)) return 'ROSTER';

  // 只对全体存活席均可被投的普通首投估计。候选缩小或只允许弃票时交回原决策。
  if (!Array.isArray(options) || !options.length || options.length > 2) return 'CONTRACT';
  const types = new Set();
  for (const option of options) {
    if (!Array.isArray(option?.targets) || types.has(option.actionType)) return 'CONTRACT';
    const { actionType, targets } = option;
    types.add(actionType);
    if (actionType === 'DAY_VOTE') {
      if (targets.length !== alive.length || !alive.every(s => targets.includes(s))) return 'CONTRACT';
    } else if (actionType !== 'DAY_VOTE_ABSTAIN' || targets.length) return 'CONTRACT';
  }
  if (!types.has('DAY_VOTE')) return 'CONTRACT';
  if (!Array.isArray(view.events)) return 'EVENTS';
}

function row(day) {
  return { day, speeches: new Map(), votes: new Map() };
}

function addRecord(record, e) {
  if (e.round !== 1 || !isSeat(e.seat)) return 'EVENT_WINDOW';
  const { seat, type } = e;
  if (type === 'speech') {
    if (!readableSpeech(e.text)) return 'SPEECH_MISSING';
    if (speechPlaceholder(e.text)) return;
    const prior = record.speeches.get(seat);
    if (prior && prior.text !== e.text) return 'SPEECH_CONFLICT';
    if (!prior) record.speeches.set(seat, { type, day: e.day, round: 1, seat, text: e.text });
  } else {
    if (e.target !== null && !isSeat(e.target)) return 'VOTE_TARGET';
    if (record.votes.has(seat) && record.votes.get(seat) !== e.target) return 'VOTE_CONFLICT';
    record.votes.set(seat, e.target);
  }
}

// events 是适配器校验过的公开时间线。只取所需字段，保留公开发言原顺序。
function collect(view) {
  const rows = new Map([[view.day, row(view.day)]]);
  const timeline = [];
  let historyError;
  for (const e of view.events) {
    if (!e || !['speech', 'vote', 'death', 'hunterResult', 'reveal'].includes(e.type)) continue;
    if (!inWindow(view, e)) continue;
    if (!isDay(e.day)) return { error: 'UNDATED_EVENT' };
    const current = e.day === view.day;
    if (current && (e.type === 'vote' || e.afterVote || e.cause === 'exile')) continue;
    if (e.type === 'speech' || e.type === 'vote') {
      if (e.lastWord || e.round === 2 || e.afterVote) continue;
      if (!rows.has(e.day)) rows.set(e.day, row(e.day));
      const issue = addRecord(rows.get(e.day), e);
      if (issue && current) return { error: issue };
      historyError ??= issue;
    } else timeline.push(e);
  }
  return { rows, timeline, historyError };
}

// 对每个已知出局者，记录最后一个仍能参加首投的日期。射击窗口看猎人本人
// 的死因，不能用被带走者的 phase 判断。合成裁判用翻牌和枪杀记录关联两人。
function deathDates(view, timeline) {
  const deaths = new Map();
  const exiles = new Set();
  for (const e of timeline) {
    if (e.type !== 'death' || e.cause === 'shot') continue;
    if (!isSeat(e.seat)) return 'DEATH_CONFLICT';
    if (e.cause !== 'night' && e.cause !== 'exile') return 'DEATH_TIMING';
    const previous = deaths.get(e.seat);
    if (previous) {
      if (previous.day !== e.day || previous.cause !== e.cause) return 'DEATH_CONFLICT';
      continue;
    }
    if (e.cause === 'exile') {
      if (exiles.has(e.day)) return 'DEATH_CONFLICT';
      exiles.add(e.day);
    }
    if (view.alive.includes(e.seat)) return 'DEATH_CONFLICT';
    deaths.set(e.seat, e);
  }

  let hunter;
  let result;
  for (const e of timeline) {
    const source = deaths.get(e.seat);
    if (e.day === view.day && source?.day !== view.day) continue;
    if (e.type !== 'hunterResult' && !(e.type === 'reveal' && e.role === 'HUNTER')) continue;
    if (source?.day !== e.day || hunter && hunter !== source) return 'SHOT_TIMING';
    hunter = source;
    if (e.type === 'hunterResult') {
      if (result && (result.outcome !== e.outcome || result.target !== e.target)) return 'SHOT_CONFLICT';
      result = e;
    }
  }
  // 当天只能已知夜死猎人的枪。先排除首投之后的记录，再检查是否重复开枪。
  let shot;
  for (const e of timeline) {
    if (e.type !== 'death' || e.cause !== 'shot' ||
        e.day === view.day && hunter?.day !== view.day) continue;
    if (!isSeat(e.seat) || shot && (shot.seat !== e.seat || shot.day !== e.day)) return 'SHOT_CONFLICT';
    shot = e;
  }
  if (result?.outcome === 'shot' && (!shot || shot.seat !== result.target)) return 'SHOT_CONFLICT';
  if (shot) {
    if (!hunter || shot.day !== hunter.day) return 'SHOT_TIMING';
    if (result && result.outcome !== 'shot' || view.alive.includes(shot.seat) ||
        deaths.has(shot.seat)) return 'SHOT_CONFLICT';
    deaths.set(shot.seat, hunter);
  }
  const last = new Map();
  for (const [s, death] of deaths) last.set(s, death.day - Number(death.cause === 'night'));
  return last;
}

function speechesOf(record, exclude) {
  return [...record.speeches.values()].filter(s => s.seat !== exclude).map(s => ({ ...s }));
}

function priorDays(view, rows, timeline, exclude) {
  if (rows.size !== view.day) return 'MISSING_DAY';
  const last = deathDates(view, timeline);
  if (typeof last === 'string') return last;
  const history = [];
  const present = new Set(view.alive);
  for (let day = view.day - 1; day > 0; day--) {
    const record = rows.get(day);
    if (!record.speeches.size || !record.votes.size) return 'MISSING_HISTORY';
    const speeches = speechesOf(record, exclude);
    for (const s of speeches) present.add(s.seat);
    const actual = {};
    for (const [seat, target] of record.votes) {
      if (last.has(target) && last.get(target) < day) return 'DEATH_CONFLICT';
      if (seat === exclude) continue;
      present.add(seat);
      if (target !== null) present.add(target);
      actual[seat] = target;
    }
    // 后来在场、当日发言、投票或被投都能证明首投时存活。缺少这些记录
    // 不能证明死亡，缺席必须有公开出局时点。缺票也不能补成弃票。
    for (const s of eightSeats) {
      if (last.has(s) && last.get(s) >= day) present.add(s);
      if (last.has(s) && last.get(s) < day && present.has(s)) return 'DEATH_CONFLICT';
      if (!last.has(s) && !present.has(s)) return 'UNKNOWN_HISTORICAL_ROSTER';
    }
    history.push({ day, alive: eightSeats.filter(s => present.has(s)), speeches, actual });
  }
  return history.reverse();
}

// 两个模型分别判断输入是否充分。证据不足的字段为 null，原因只含固定代码。
// 世界估计默认不使用本席发言和本人投票，票向估计保留所有人听到的发言。
export function projectDay(view, { excludeSelf = true } = {}) {
  const issue = windowError(view ?? {});
  if (issue || typeof excludeSelf !== 'boolean') return unavailable(issue || 'MASK_OPTION');
  const { rows, timeline, historyError, error } = collect(view);
  if (error) return unavailable(error);
  const { day, selfSeat } = view;
  const current = rows.get(day);
  const alive = eightSeats.filter(s => view.alive.includes(s));
  const speeches = speechesOf(current);
  if (!speeches.some(s => s.seat !== selfSeat)) return unavailable('NO_CURRENT_SPEECH');
  if (speeches.some(s => !alive.includes(s.seat))) return unavailable('SPEAKER_NOT_ALIVE');
  const vote = { day, alive, speeches };
  const exclude = excludeSelf ? selfSeat : null;
  const history = historyError || priorDays(view, rows, timeline, exclude);
  if (typeof history === 'string') return { vote, world: null, reasons: { vote: null, world: history } };
  const world = { day, alive: [...alive], speeches: speechesOf(current, exclude), history };
  return { vote, world, reasons: { vote: null, world: null } };
}
