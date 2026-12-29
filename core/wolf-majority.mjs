import { isTwelve, isWolf, twelveSeats, wolfCount } from './board.mjs';
import { rankCandidates } from './candidates.mjs';
import { ballotWeight } from './consequences.mjs';

function knownPack({ role, counts, selfSeat, privateInfo, alive }) {
  if (!isWolf(role) || !isTwelve(counts) || !alive.includes(selfSeat) ||
      !Array.isArray(privateInfo?.teammates)) return;
  const team = [selfSeat, ...privateInfo.teammates];
  if (team.length !== wolfCount(counts) || new Set(team).size !== team.length ||
      !team.every(s => twelveSeats.includes(s))) return;
  return team;
}

// 只移动合法候选。原分、同伴提案和其余候选间的次序仍按标准策略记录。
function prefer(ordered, target, reason) {
  const chosen = ordered.find(c => c.target === target);
  if (!chosen) return;
  return { alternatives: [chosen, ...ordered.filter(c => c !== chosen)], reason };
}

export function wolfMajority(ordered, view) {
  const { alive, phase, round, pk, sheriffSeat } = view;
  if (phase !== 'day' || round !== 1 || pk ||
      (sheriffSeat !== null && !alive.includes(sheriffSeat)) ||
      !ordered.every(c => c.actionType === 'DAY_VOTE' || c.actionType === 'DAY_VOTE_ABSTAIN')) return;
  const team = knownPack(view);
  if (!team) return;
  const others = alive.filter(s => !team.includes(s));
  // 仍在放逐阶段意味着至少一神一民。若队外只剩这两人，放逐任一人都先判胜。
  if (others.length !== 2 || !others.every(s => ordered.some(c =>
    c.actionType === 'DAY_VOTE' && c.target === s && c.wolfFinish === 1))) return;
  const margin = alive.reduce((n, s) =>
    n + ballotWeight(s, sheriffSeat) * (team.includes(s) ? 1 : -1), 0);
  if (margin <= 0) return;
  // 严格多数只表示全员同投时的票权优势。单席无法确认同伴是否会跟投。
  const target = Math.min(...others);
  return prefer(ordered, target, { rule: 'lowest-seat', marginIfUnited: margin, target });
}

const priority = new Map([['GUARD', 3], ['WITCH', 2], ['VILLAGER', 1]]);

// 次夜只从公开自述推测可能被守的目标。本轮首提仅按平台完整列出的在场狼席各计一次。
export function avoidSecondNightGuard(ordered, view, table) {
  const { selfSeat, alive, phase, round, day, privateInfo } = view;
  if (!view.coordinateStrike || !view.publicHunter || phase !== 'night' || day !== 2 ||
      ![1, 2].includes(round) || view.options.length !== 1 ||
      !ordered.every(c => c.actionType === 'WOLF_STRIKE')) return;
  const team = knownPack(view);
  if (!team) return;
  const others = alive.filter(s => !team.includes(s));
  if (others.length < 6 || !others.every(s => ordered.some(c => c.target === s))) return;
  const { claims, signals } = table;
  const seers = alive.filter(s => claims[s] === 'SEER');
  if (seers.length !== 1 || !others.includes(seers[0]) ||
      twelveSeats.some(s => !alive.includes(s) && !team.includes(s) && claims[s] === 'GUARD')) return;
  const offers = round === 1 ? [] : [
    ...(privateInfo.proposals ?? []), { seat: selfSeat, target: privateInfo.selfProposal },
  ];
  if (round === 2) {
    const living = team.filter(s => alive.includes(s));
    if (offers.length !== living.length || new Set(offers.map(p => p.seat)).size !== living.length ||
        !offers.every(p => living.includes(p.seat) && others.includes(p.target))) return;
  }
  // 先按认领，再按首提数、报验，最后沿用 shared-v1 同分次序。
  const rows = [];
  for (const target of others) {
    if (!priority.has(claims[target])) continue;
    const support = offers.filter(p => p.target === target).length;
    const reportedGood = signals.some(s => s.actor === seers[0] && s.kind === 'checkGood' && s.target === target);
    const score = 10 * priority.get(claims[target]) + support + 0.5 * Number(reportedGood);
    rows.push({ actionType: 'WOLF_STRIKE', target, score, support, reportedGood });
  }
  if (!rows.length) return;
  const { target, support, reportedGood } = rankCandidates(rows, view)[0];
  return prefer(ordered, target, { seerClaimant: seers[0], target, claimed: claims[target],
    firstProposals: support, reportedGood });
}
