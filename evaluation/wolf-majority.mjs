// 仅用于离线整队对照。采用同一规则的在场狼都投出时才有保证，单席无法锁定队友。
import { isTwelve, isWolf, seatsFor, wolfCount } from '../core/board.mjs';
import { rankCandidates } from '../core/candidates.mjs';
import { ballotWeight } from '../core/consequences.mjs';

export function rankWolfMajority(candidates, view) {
  const ordered = rankCandidates(candidates, view);
  const { selfSeat, role, privateInfo, counts, alive, phase, round, pk, sheriffSeat } = view;
  if (!isWolf(role) || !isTwelve(counts) || phase !== 'day' || round !== 1 || pk ||
      !alive.includes(selfSeat) || (sheriffSeat !== null && !alive.includes(sheriffSeat)) ||
      !ordered.every(c => c.actionType === 'DAY_VOTE' || c.actionType === 'DAY_VOTE_ABSTAIN')) return ordered;
  const roster = seatsFor(counts);
  const team = [selfSeat, ...privateInfo.teammates];
  if (team.length !== wolfCount(counts) || new Set(team).size !== team.length ||
      !team.every(s => roster.includes(s))) return ordered;
  const others = alive.filter(s => !team.includes(s));
  // 仍在放逐阶段意味着至少一神一民。若队外只剩这两人，放逐任一人都先判胜。
  if (others.length !== 2 || !others.every(s => ordered.some(c =>
    c.actionType === 'DAY_VOTE' && c.target === s && c.wolfFinish === 1))) return ordered;
  const margin = alive.reduce((n, s) =>
    n + ballotWeight(s, sheriffSeat) * (team.includes(s) ? 1 : -1), 0);
  if (margin <= 0) return ordered;
  // 两个目标一旦放逐，胜负相同。旧分仍记入审计，约定投较小席号，不按本人轮序分票。
  const target = Math.min(...others);
  const index = ordered.findIndex(c => c.target === target);
  if (index > 0) ordered.unshift(...ordered.splice(index, 1));
  return ordered;
}
