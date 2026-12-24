import { inWindow, maySeeCheck } from '../core/visibility.mjs';
import { boardSize, standardEight, standardTwelve, isTwelve, isWolf, wolfCount } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { isDeepStrictEqual } from 'node:util';

// 同一会话的数据库备份或重复输入可能包含相同账本记录。
// kind 相同但记录不一致时拒绝合并，避免任意选取一个历史版本。
export function uniqueRecords(records) {
  const seen = new Map();
  return records.filter(record => {
    if (record.kind == null) return true;
    if (!seen.has(record.kind)) {
      seen.set(record.kind, record);
      return true;
    }
    if (!isDeepStrictEqual(seen.get(record.kind), record)) throw new Error('CONFLICTING_RECORD');
    return false;
  });
}

// 每次只复算一个历史决策点。后续局面仍来自原局，prior 也保留
// 原局已经做出的决定，适合在同一条件下比较不同算法。
export function replayPoints(records, decideFn = decide) {
  const points = [];
  const prior = [];
  for (const record of uniqueRecords(records)) {
    const rejected = record.type === 'rejection' && record.rejectedType === 'turn';
    if (record.type !== 'turn' && !rejected) continue;
    const { kind, action, audit } = record;
    if (record.supersedes != null) {
      // 平台明确拒绝后才会重答当前窗口。原决策点保留，后续只沿用更正后的动作。
      if (!prior.length || prior.at(-1).kind !== record.supersedes || kind === record.supersedes) {
        throw new Error('INVALID_CORRECTION');
      }
      prior.pop();
    }
    if (rejected) continue;
    const view = structuredClone({ ...record.view, prior: prior.map(entry => entry.decision) });
    const original = structuredClone({ action, audit });
    const replay = structuredClone(decideFn(structuredClone(view)));
    points.push({ kind, view, original, replay });
    prior.push({ kind, decision: { day: view.day, ...(isTwelve(view.counts) && { round: view.round }),
      action: original.action, audit: original.audit } });
  }
  return points;
}

// 旧的离线样本可能把四名狼人统一标成 WOLF，按样本的角色配置识别阵营总数。
export function scoringBoard(configurations) {
  let counts;
  for (const config of configurations) {
    if (config === undefined) continue;
    if (counts && !isDeepStrictEqual(counts, config)) throw new Error('MIXED_BOARDS');
    counts = config;
  }
  counts ??= standardEight;
  const length = boardSize(counts);
  const seats = Array.from({ length }, (_, i) => i + 1);
  const roles = Object.keys(counts).filter(role => counts[role] > 0);
  if (!roles.includes('WOLF') || !roles.every(r => Object.hasOwn(standardTwelve, r))) {
    throw new Error('UNSUPPORTED_BOARD');
  }
  return { seats, roles, wolves: wolfCount(counts) };
}
const dayActions = ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'];
const ballotKey = ({ day, round, seat }) => `${day}/${round}/${seat}`;
const voteTarget = (target, seats) => target === null || seats.includes(target);
// 警长票和放逐票可以共享日次、轮次和投票人。历史结算的放逐标签没有 type 字段。
export const isExileVote = vote => !vote.sheriff && (vote.type === undefined || vote.type === 'vote');

function indexVotes(votes, seats) {
  const index = new Map();
  for (const vote of votes) {
    if (!isExileVote(vote) || !voteTarget(vote.target, seats) || !seats.includes(vote.seat)) continue;
    const key = ballotKey(vote);
    if (index.has(key) && index.get(key) !== vote.target) throw new Error(`冲突的实际投票 ${key}`);
    index.set(key, vote.target);
  }
  return index;
}

function futureVoters(view) {
  if (view.phase !== 'day' || !view.options.some(o => dayActions.includes(o.actionType))) return [];
  const cast = new Set(view.events.filter(e => e.type === 'vote' && isExileVote(e) && inWindow(view, e) &&
    e.day === view.day && e.round === view.round).map(e => e.seat));
  // PK 自辩任务可能尚未列出全部候选；此时 eligible 是潜在投票者的上限，
  // 仍仅对已核实的实际投票计分。
  const pkSeats = view.pkSeats?.length ? view.pkSeats : view.options.find(o => o.actionType === 'DAY_VOTE')?.targets;
  return view.alive.filter(s => s !== view.selfSeat && !cast.has(s) && !(view.pk && pkSeats?.includes(s)));
}

// 本席、公开身份、私验、狼同伴及由身份数量直接确定的阵营均已知，
// 不将这些座位的二元身份估计计为预测能力。
function unknownAlignments(view, { seats, roles, wolves }) {
  const known = new Map([[view.selfSeat, isWolf(view.role)]]);
  if (isWolf(view.role)) for (const s of view.privateInfo.teammates ?? []) known.set(s, true);
  for (const c of view.privateInfo.checks ?? []) {
    if (maySeeCheck(view, c) && typeof c.wolf === 'boolean') known.set(c.seat, c.wolf);
  }
  for (const e of view.events) {
    if (!inWindow(view, e)) continue;
    if (e.type === 'hunterResult') known.set(e.seat, false);
    if (e.type === 'reveal' && roles.includes(e.role)) known.set(e.seat, isWolf(e.role));
  }
  const knownWolves = [...known.values()].filter(Boolean).length;
  if (knownWolves === wolves || known.size - knownWolves === seats.length - wolves) return [];
  return seats.filter(s => !known.has(s));
}

function sampleCounts() {
  return { eligible: 0, verified: 0, scored: 0, hits: 0 };
}

function ratio(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

function summarize(counts) {
  const { eligible, verified, scored, hits } = counts;
  return { ...counts, coverage: ratio(scored, verified), accuracy: ratio(hits, scored),
    labelCoverage: ratio(verified, eligible) };
}

// labels.roles 提供已核实的公开身份，labels.votes 提供完整或部分实际票型。
// 分母以决策点×座位计；缺失真值和缺失预测分别反映在覆盖率中。
export function scorePoints(points, labels = {}) {
  const board = scoringBoard(points.map(p => p.view.counts));
  const votes = indexVotes(labels.votes ?? [], board.seats);
  const voteCounts = sampleCounts();
  const roleCounts = sampleCounts();
  let squaredError = 0;
  let confidentMissedWolves = 0;
  for (const { view, replay } of points) {
    const predictions = replay.audit?.votePredictions ?? {};
    for (const seat of futureVoters(view)) {
      voteCounts.eligible++;
      const key = ballotKey({ day: view.day, round: view.round, seat });
      if (!votes.has(key)) continue;
      voteCounts.verified++;
      if (!Object.hasOwn(predictions, seat) || !voteTarget(predictions[seat], board.seats)) continue;
      voteCounts.scored++;
      if (predictions[seat] === votes.get(key)) voteCounts.hits++;
    }

    const probabilities = replay.audit?.wolfProbabilities ?? {};
    for (const seat of unknownAlignments(view, board)) {
      roleCounts.eligible++;
      const role = labels.roles?.[seat];
      if (!board.roles.includes(role)) continue;
      roleCounts.verified++;
      const probability = probabilities[seat];
      if (!Number.isFinite(probability) || probability < 0 || probability > 1) continue;
      const wolf = isWolf(role);
      roleCounts.scored++;
      squaredError += (probability - Number(wolf)) ** 2;
      if ((probability >= 0.5) === wolf) roleCounts.hits++;
      if (wolf && probability <= 0.2) confidentMissedWolves++;
    }
  }
  return {
    votes: summarize(voteCounts),
    roles: { ...summarize(roleCounts), brier: ratio(squaredError, roleCounts.scored), confidentMissedWolves },
  };
}
