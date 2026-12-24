import { standardTwelve, twelveSeats } from '../../core/board.mjs';
import { resolveBallot, resolveSheriffBallot, ballotWeight } from '../../core/consequences.mjs';
import { check, sameSet } from './contract.mjs';
import { groupPublicRows } from './twelve-public-rows.mjs';

// 记录按类别分栏，回放按日和窗口推进。首夜死讯在竞选后才公布。
const stages = [
  'signup', 'campaign', 'election', 'debate', 'reelect', 'swallowed', 'winner',
  'dawn', 'dawnShot', 'dawnWords', 'dawnBadge', 'order', 'speech', 'vote',
  'defense', 'revote', 'out', 'shot', 'words', 'badge',
];

function visibleThrough({ primary, phase, sheriffPk, pk, board = '' }) {
  if (primary === 'SHERIFF_SPEAK' || primary === 'SHERIFF_VOTE' ||
      primary?.startsWith('WOLF_KING_') && board.includes('此刻处于警上')) {
    return sheriffPk || board.includes('警上PK') ? 'debate' : 'campaign';
  }
  if (primary === 'SHERIFF_ORDER') return 'dawnBadge';
  if (primary === 'LAST_WORD') return phase === 'night' ? 'dawnWords' : 'words';
  if (primary?.startsWith('DAY_') || primary?.startsWith('WOLF_KING_')) return pk ? 'defense' : 'speech';
  if (primary?.startsWith('HUNTER_') || primary === 'SHERIFF_BADGE') return 'badge';
  return undefined;
}

function countRound(votes, totals, contract) {
  const ballots = {};
  const missed = [];
  const counted = new Map();
  for (const { seat, type, target } of votes) {
    check(!Object.hasOwn(ballots, seat) && !missed.includes(seat), 'DUPLICATE_VOTE');
    if (type === 'missedVote') missed.push(seat);
    else {
      ballots[seat] = target;
      if (target) counted.set(target, (counted.get(target) ?? 0) + ballotWeight(seat, contract.sheriffSeat));
    }
  }
  if (totals) check(totals.size === counted.size &&
    [...totals].every(([seat, amount]) => counted.get(seat) === amount), 'PUBLIC_TALLY');
  const resolve = contract.sheriffEntrants ? resolveSheriffBallot : resolveBallot;
  return resolve({ ...contract, ballots, missed });
}

// 普通发言和同渠道 PK 自辩可以共用一栏。只有首轮名单齐全且实票并列，才能解释尾部重复席位。
function speeches(list, pool, tied, sheriff, emit) {
  const first = list.slice(0, pool.length);
  const second = list.slice(pool.length);
  for (const [index, group] of [first, second].entries()) {
    const allowed = index ? tied : pool;
    check(new Set(group.map(e => e.seat)).size === group.length &&
      group.every(e => allowed.includes(e.seat)), 'SPEECH_ACTOR');
    const stage = sheriff ? (index ? 'debate' : 'campaign') : (index ? 'defense' : 'speech');
    for (const entry of group) emit(stage, { ...entry, sheriff, round: index + 1, lastWord: false });
  }
}

// 报名与首日当选结果不会因传徽而重写。节选缺行时只沿用本席此前看到的记录。
function reconcileElection(rows, { previous, panel, panelWithdrawn = [] }) {
  const row = rows[0];
  if (row?.day !== 1) return;
  if (panel && row.entrants) check(sameSet(row.entrants, panel), 'SHERIFF_CANDIDATES');
  if (panel) row.entrants ??= panel;
  if (row.entrants || previous?.sheriffEntrants) {
    for (const seat of panelWithdrawn) if (!row.withdrawn.includes(seat)) row.withdrawn.push(seat);
  }
  if (!previous?.sheriffEntrants) return;
  const prior = previous.events;
  const winner = prior.find(e => e.type === 'sheriffResult');
  if (row.entrants) check(sameSet(row.entrants, previous.sheriffEntrants), 'PUBLIC_ELECTION_CONFLICT');
  if (row.elected && winner) {
    check(row.elected.seat === winner.seat &&
      (!row.elected.reason || !winner.reason || row.elected.reason === winner.reason), 'PUBLIC_ELECTION_CONFLICT');
  }
  row.entrants ??= previous.sheriffEntrants;
  for (const e of prior) {
    if (e.type === 'sheriffWithdraw' && !row.withdrawn.includes(e.seat)) row.withdrawn.push(e.seat);
    if (e.type !== 'sheriffVote' && !(e.type === 'missedVote' && e.sheriff)) continue;
    const votes = row.sheriffVotes[e.round] ??= [];
    const same = votes.find(v => v.seat === e.seat);
    if (!same) votes.push(e);
    else check(same.type === e.type && same.target === e.target && same.outcome === e.outcome, 'PUBLIC_ELECTION_CONFLICT');
  }
  if (!winner) return;
  if (!row.elected?.reason) row.elected = winner;
  if (row.explosion) row.explosion.election = winner.reason === 'EXPLODE_SWALLOWED';
}

// 列表上的缺席只表示从当前窗口起已离场。只有已见死讯才能恢复原死亡日和技能先后。
function reconcileDeaths(rows, summary, prior) {
  for (const row of rows) {
    const seen = prior.filter(e => e.day === row.day);
    const deaths = seen.filter(e => e.type === 'death');
    const night = deaths.filter(e => e.cause === 'night').map(e => e.seat);
    if (night.length) {
      check(!row.night || sameSet(row.night, night), 'DEATH_CONFLICT');
      row.night ??= night;
    }
    const exile = deaths.find(e => e.cause === 'exile');
    if (exile) {
      check(!row.exile || row.exile === exile.seat, 'DEATH_CONFLICT');
      row.exile = exile.seat;
    }
    const king = deaths.find(e => e.cause === 'selfDestruct');
    if (king) {
      const target = deaths.find(e => e.cause === 'explode')?.seat;
      check(target && (!row.explosion || row.explosion.seat === king.seat && row.explosion.target === target),
        'DEATH_CONFLICT');
      const election = row.day === 1 && !seen.slice(0, seen.indexOf(king)).some(e => e.type === 'sheriffResult');
      row.explosion = { seat: king.seat, target, election };
    }
    const reveal = seen.find(e => e.type === 'reveal' && e.role === 'HUNTER');
    if (reveal) {
      check(!row.hunter || row.hunter === reveal.seat, 'HUNTER_REVEAL');
      row.hunter = reveal.seat;
    }
    const result = seen.find(e => e.type === 'hunterResult');
    if (result) {
      check(!summary.result || ['seat', 'target', 'outcome'].every(k => result[k] === summary.result[k]), 'HUNTER_RESULT');
      summary.result ??= result;
    }
  }
}

function election(row, emit, context) {
  const { entrants, withdrawn, sheriffVotes, sheriffTotals, elected, explosion } = row;
  if (!entrants) {
    check(!withdrawn.length && !row.speeches.警上.length && !Object.keys(sheriffVotes).length &&
      !Object.keys(sheriffTotals).length && !elected, 'PUBLIC_ELECTION');
    return {};
  }
  check(row.day === 1 && new Set(withdrawn).size === withdrawn.length &&
    withdrawn.every(s => entrants.includes(s)), 'PUBLIC_ELECTION');
  const campaign = entrants.length >= 2 && entrants.length < twelveSeats.length;
  check(campaign || !withdrawn.length && !row.speeches.警上.length && !explosion?.election, 'PUBLIC_ELECTION');
  for (const seat of entrants) emit('signup', { type: 'sheriffJoin', seat });
  const targets = entrants.filter(s => !withdrawn.includes(s));
  const contract = { alive: twelveSeats, sheriffEntrants: entrants, targets };
  const initial = countRound(sheriffVotes[1] ?? [], sheriffTotals[1], contract);
  check(!sheriffVotes[1] && !sheriffTotals[1] || initial.kind !== 'pending', 'PUBLIC_BALLOT_INCOMPLETE');
  const tied = initial.kind === 'pk' ? initial.leaders : [];
  if (context.sheriffPk) check(tied.length || initial.kind === 'pending', 'PUBLIC_ELECTION_PK');
  if (explosion?.election) check(!sheriffVotes[2] && (!sheriffVotes[1] || tied.length), 'PUBLIC_ELECTION');
  speeches(row.speeches.警上, entrants, tied, true, emit);
  for (const seat of withdrawn) emit('campaign', { type: 'sheriffWithdraw', seat });
  for (const vote of sheriffVotes[1] ?? []) emit('election', vote);
  let result = initial;
  if (sheriffVotes[2] || sheriffTotals[2]) {
    check(tied.length, 'PUBLIC_ELECTION_PK');
    result = countRound(sheriffVotes[2] ?? [], sheriffTotals[2], { ...contract, targets: tied, pk: true });
    check(result.kind !== 'pending', 'PUBLIC_BALLOT_INCOMPLETE');
    for (const vote of sheriffVotes[2] ?? []) emit('reelect', vote);
  }
  if (elected) {
    if (elected.reason === 'EXPLODE_SWALLOWED') {
      check(explosion?.election || elected.type === 'sheriffResult', 'PUBLIC_ELECTION');
    } else {
      const reasons = { allEntered: 'ALL_JOINED', noEntrants: 'ALL_DECLINED', allWithdrew: 'ALL_WITHDRAWN',
        noVotes: 'NO_VALID_VOTES', repeatTie: 'PK_TIE' };
      check(!explosion?.election && elected.seat === result.sheriffSeat && (!elected.reason ||
        elected.reason === reasons[result.reason]), 'PUBLIC_ELECTION');
    }
    emit('winner', { type: 'sheriffResult', seat: elected.seat, ...(elected.reason && { reason: elected.reason }) });
  }
  return { sheriffSeat: elected?.seat, sheriffEntrants: entrants, sheriffCandidates: tied.length ? tied : targets };
}

function dayRound(row, state, emit) {
  const { votes, totals, speeches: spoken, tie, candidates, exile, noExile } = row;
  const contract = { counts: state.counts, alive: [...state.alive], sheriffSeat: state.sheriffSeat };
  const first = votes[1] && countRound(votes[1], totals[1], { ...contract, targets: contract.alive });
  check(first?.kind !== 'pending', 'PUBLIC_BALLOT_INCOMPLETE');
  const tied = first?.kind === 'pk' ? first.leaders : [];
  check((!tie || sameSet(tie, tied)) && (!candidates || sameSet(candidates, tied)), 'PK_CANDIDATES');
  check((!totals[1] || first) && (!totals[2] || votes[2]), 'PUBLIC_TALLY');
  speeches(spoken.白天, contract.alive, tied, false, emit);
  for (const vote of votes[1] ?? []) emit('vote', vote);
  let result = first;
  if (votes[2]) {
    check(tied.length, 'PK_CANDIDATES');
    result = countRound(votes[2], totals[2], { ...contract, targets: tied, pk: true });
    check(result.kind !== 'pending', 'PUBLIC_BALLOT_INCOMPLETE');
    for (const vote of votes[2]) emit('revote', vote);
  }
  if (row.explosion) {
    check(!exile && !noExile && !votes[2] && (!first || first.kind === 'pk'), 'PUBLIC_EXILE');
    check(!row.explosion.election || (!spoken.白天.length && !first), 'PUBLIC_EXILE');
  }
  if (exile) check(!noExile && (!result || result.exile === exile), 'PUBLIC_EXILE');
  if (noExile) {
    check(!result || (noExile === 'tie' ? ['allTied', 'repeatTie'].includes(result.kind) :
      result.kind === 'noVotes'), 'PUBLIC_EXILE');
    emit('out', { type: 'noExile', reason: noExile });
  }
  return tied;
}

function deaths(row, state, emit, kind) {
  const dawn = kind === 'night';
  const explosion = kind === 'explode';
  const stage = dawn ? 'dawn' : explosion && row.explosion.election ? 'swallowed' : 'out';
  const shot = dawn ? 'dawnShot' : stage === 'swallowed' ? stage : 'shot';
  const batch = [];
  function eliminate(seat, cause, position = stage) {
    check(state.alive.delete(seat), 'DEATH_CONFLICT');
    batch.push(seat);
    emit(position, { type: 'death', seat, phase: cause === 'night' ? 'night' : 'day', cause });
  }
  if (explosion) {
    check(!state.king && !row.exile, 'DEATH_CONFLICT');
    state.king = row.explosion.seat;
    emit(stage, { type: 'reveal', seat: state.king, role: 'WHITE_WOLF_KING' });
    eliminate(state.king, 'selfDestruct');
    eliminate(row.explosion.target, 'explode');
  } else if (dawn) {
    for (const seat of row.night) eliminate(seat, 'night');
  } else eliminate(row.exile, 'exile');

  if (batch.includes(row.hunter)) {
    check(!state.hunter && row.hunter !== state.king, 'HUNTER_REVEAL');
    state.hunter = row.hunter;
    emit(stage, { type: 'reveal', seat: row.hunter, role: 'HUNTER' });
    const result = state.summary.result;
    if (result) {
      check(result.seat === row.hunter, 'HUNTER_RESULT');
      emit(shot, result);
      if (result.target) eliminate(result.target, 'shot', shot);
    }
  }
  if (dawn) state.lastNight = batch;
  for (const entry of row.speeches.白天遗言) {
    if (!batch.includes(entry.seat)) continue;
    check(!explosion && (!dawn || row.day === 1 && !row.explosion?.election) &&
      !state.words.has(entry.seat), 'LAST_WORD');
    state.words.add(entry.seat);
    emit(dawn ? 'dawnWords' : 'words', { ...entry, lastWord: true, phase: dawn ? 'night' : 'day', round: 1 });
  }
  if (batch.includes(state.sheriffSeat)) applyBadge(row, state, emit, dawn);
}

function applyBadge(row, state, emit, dawn) {
  const prior = state.badges.shift();
  if (!row.badges.length && !prior) return;
  if (prior) check(prior.day === row.day && prior.seat === state.sheriffSeat, 'PUBLIC_BADGE');
  // 同日可能早晚各传一次。节选只列第二次时，留给第二名持徽人出局的批次匹配。
  const target = prior ? prior.target : row.badges.shift();
  if (prior && row.badges[0] === target) row.badges.shift();
  check(target === null || state.alive.has(target), 'PUBLIC_BADGE');
  emit(dawn ? 'dawnBadge' : 'badge', { type: 'sheriffBadge', seat: state.sheriffSeat, target });
  state.sheriffSeat = target;
}

// 名单可先于时间线确认某席已出局。只从看到该名单的窗口起排除该席，
// 禁止拿今天的缺席解释昨天少的一票。没有死讯时不补死亡日、死因或技能。
function rosterExits(rows, summary, context) {
  const { previous, dead, day, phase, primary } = context;
  if (!dead) return [];
  const dated = new Map();
  for (const row of rows) {
    for (const s of row.night ?? []) dated.set(s, row.day);
    if (row.exile) dated.set(row.exile, row.day);
    if (row.explosion) dated.set(row.explosion.seat, row.day).set(row.explosion.target, row.day);
    if (row.hunter && summary.result?.target) dated.set(summary.result.target, row.day);
  }
  const seen = (previous?.events ?? []).filter(e => e.type === 'rosterExit');
  check(seen.every(e => dead.includes(e.seat) && !previous.alive.includes(e.seat) &&
    e.day <= previous.day && (day == null || e.day <= day) &&
    (!dated.has(e.seat) || dated.get(e.seat) < e.day ||
      dated.get(e.seat) === e.day && e.phase === 'day')), 'DEATH_CONFLICT');
  const exits = seen.filter(e => !dated.has(e.seat));
  if (day == null) return exits;
  const beforeVote = phase === 'night' || !context.pk &&
    (primary?.startsWith('DAY_') || primary === 'SHERIFF_ORDER');
  for (const seat of dead) {
    if (!dated.has(seat) && !exits.some(e => e.seat === seat)) {
      exits.push({ type: 'rosterExit', day, phase, seat, beforeVote });
    }
  }
  return exits;
}

function applyExits(state, day, beforeVote) {
  for (const event of state.exits) {
    if (event.day > day || event.day === day && !event.beforeVote && beforeVote) continue;
    if (state.alive.delete(event.seat)) state.events.push(event);
  }
}

function project(row, state, context) {
  const entries = [];
  const { day } = row;
  check(!row.hunter || !state.hunter, 'HUNTER_REVEAL');
  check(!row.speeches.白天遗言.some(e => state.words.has(e.seat)), 'LAST_WORD');
  const emit = (stage, event) => entries.push({ stage, event: { day, ...event } });
  if (day === 1) Object.assign(state, election(row, emit, context));
  else check(!row.speeches.警上.length, 'PUBLIC_ELECTION');
  if (row.explosion?.election) deaths(row, state, emit, 'explode');
  if (row.night) deaths(row, state, emit, 'night');
  applyExits(state, day, true);
  if (row.direction) {
    check(state.alive.has(state.sheriffSeat), 'PUBLIC_BADGE');
    emit('order', { type: 'sheriffOrder', seat: state.sheriffSeat, direction: row.direction });
  }
  const tied = dayRound(row, state, emit);
  if (day === context.day && context.pk) {
    check(!row.votes[1] || tied.length, 'PK_CANDIDATES');
    state.pkSeats = tied;
  }
  if (row.explosion && !row.explosion.election) deaths(row, state, emit, 'explode');
  if (row.exile) deaths(row, state, emit, 'exile');
  check(!row.badges.length, 'PUBLIC_BADGE');
  check(!row.hunter || state.hunter === row.hunter, 'HUNTER_REVEAL');
  check(row.speeches.白天遗言.every(e => state.words.has(e.seat)), 'LAST_WORD');

  entries.sort((a, b) => stages.indexOf(a.stage) - stages.indexOf(b.stage));
  if (context.day === day) {
    const { primary, selfSeat, pk, sheriffPk } = context;
    const through = stages.indexOf(visibleThrough(context));
    check(entries.every(e => stages.indexOf(e.stage) <= through) &&
      (!row.night || through >= stages.indexOf('dawn')) &&
      (!row.entrants || through >= 0), 'FUTURE_EVENT');
    for (const { event } of entries) {
      if (event.seat !== selfSeat || !['speech', 'missedSpeech'].includes(event.type)) continue;
      const choosing = event.lastWord ? primary === 'LAST_WORD' : event.sheriff ?
        primary === 'SHERIFF_SPEAK' && event.round === (sheriffPk ? 2 : 1) :
        primary === 'DAY_SPEAK' && event.round === (pk ? 2 : 1);
      check(!choosing, 'FUTURE_EVENT');
    }
    if (primary?.startsWith('HUNTER_')) {
      check(row.hunter === selfSeat && !state.summary.result && entries.at(-1)?.event.role === 'HUNTER', 'HUNTER_RESULT');
    }
  }
  state.events.push(...entries.map(e => e.event));
  applyExits(state, day, false);
}

export function readTwelvePublic(text, context) {
  const prior = context.previous?.events ?? [];
  const days = new Set(prior.filter(e => e.type === 'death').map(e => e.day));
  if (context.panel || context.previous?.sheriffEntrants) days.add(1);
  const { rows, summary } = groupPublicRows(text, days);
  reconcileDeaths(rows, summary, prior);
  reconcileElection(rows, context);
  const state = { counts: context.counts ?? standardTwelve, alive: new Set(twelveSeats),
    badges: prior.filter(e => e.type === 'sheriffBadge'),
    summary, events: [], words: new Set(), exits: rosterExits(rows, summary, context) };
  for (const row of rows) {
    check(context.day != null ? row.day <= context.day : context.primary === 'SHERIFF_BADGE', 'FUTURE_EVENT');
    project(row, state, context);
  }
  check(!state.badges.length, 'PUBLIC_BADGE');
  if (context.day != null) applyExits(state, context.day, false);
  if (summary.hunter || summary.result) check(state.hunter &&
    (!summary.hunter || summary.hunter === state.hunter), 'HUNTER_REVEAL');
  if (summary.night) check(sameSet(summary.night, state.lastNight), 'DEATH_CONFLICT');
  const { events, sheriffSeat, sheriffEntrants, sheriffCandidates, pkSeats } = state;
  if (context.primary === 'SHERIFF_BADGE') {
    const death = events.find(e => e.type === 'death' && e.seat === context.selfSeat);
    check(sheriffSeat === context.selfSeat && death && death.day === rows.at(-1).day, 'PUBLIC_BADGE');
    const shooter = events.find(e => e.type === 'hunterResult' && e.target === death.seat)?.seat;
    const dawn = death.cause === 'night' || death.cause === 'shot' &&
      events.some(e => e.type === 'death' && e.seat === shooter && e.cause === 'night');
    if (dawn) check(!events.some(e => e.day === death.day && e.type === 'death' &&
      ['selfDestruct', 'exile'].includes(e.cause)), 'FUTURE_EVENT');
    check(!events.slice(events.indexOf(death) + 1).some(e =>
      ['vote', 'missedVote', 'sheriffOrder', 'sheriffBadge'].includes(e.type) ||
      ['speech', 'missedSpeech'].includes(e.type) && !e.lastWord), 'FUTURE_EVENT');
  }
  return { events, ...(sheriffSeat !== undefined && { sheriffSeat }),
    ...(sheriffEntrants && { sheriffEntrants, sheriffCandidates }), ...(pkSeats && { pkSeats }) };
}
