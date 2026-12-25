import { standardEight as counts, eightSeats } from './board.mjs';

// 公开八人局的非个人合计。样本、计数单位和留出范围见 ADR-0021。
// 顺序为未报、预、女、猎、民、守。保留似然模型的完整平滑空间，实际身份仍由本局决定。
const kinds = ['none', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER', 'GUARD'];
const live = {
  WOLF: [1314, 61, 3, 0, 221, 0], SEER: [101, 755, 0, 0, 4, 0],
  WITCH: [599, 0, 192, 0, 45, 0], HUNTER: [704, 0, 0, 140, 56, 0],
  VILLAGER: [1395, 0, 0, 0, 1210, 0],
};
const exile = {
  WOLF: [191, 19, 0, 0, 69, 0], SEER: [0, 79, 0, 0, 0, 0],
  WITCH: [13, 0, 89, 0, 1, 0], HUNTER: [10, 0, 0, 27, 2, 0],
  VILLAGER: [43, 0, 0, 0, 169, 0],
};
// 当日已有 0、1、2、至少 3 人首认民。跨日则只看累计名额内或名额外。
const herd = { villager: [332, 145, 68, 41], wolf: [33, 33, 27, 25], god: [11, 16, 14, 19] };
const vorder = {
  WOLF: [216, 76], SEER: [8, 2], WITCH: [33, 23], HUNTER: [48, 20], VILLAGER: [1266, 113],
};
// 对跳者按首跳、后跳各分为此前未接查杀、已接查杀。
const corder = { SEER: [35, 0, 1, 0], WOLF: [1, 0, 11, 24] };

function logRate(row, index, alpha = 0.5) {
  return Math.log((row[index] + alpha) / (row.reduce((a, b) => a + b, 0) + alpha * row.length));
}

function marginal(table) {
  return kinds.map((_, i) => Object.values(table).reduce((sum, row) => sum + row[i], 0));
}
const liveBase = marginal(live);
const exileBase = marginal(exile);

function claimLogLik(role, item) {
  const { claimed, exiled, priorToday, prior, checked, rank } = item;
  const table = exiled ? exile : live;
  const index = kinds.indexOf(claimed);
  // 保留原声明供复核。表外声明（如自称狼人）按同一放逐状态的未报项计分。
  if (index < 0) return logRate(table[role], 0);
  let score = logRate(table[role], index);
  // 好人虚报技能身份样本稀疏。混入不区分身份的边际率，保留好人假跳分支。
  if (claimed !== 'VILLAGER' && claimed !== 'none') {
    const base = exiled ? exileBase : liveBase;
    score = Math.log(0.55 * Math.exp(score) + 0.45 * Math.exp(logRate(base, index)));
  }
  if (prior != null) {
    const group = role === 'WOLF' ? 'wolf' : role === 'VILLAGER' ? 'villager' : 'god';
    score += prior === priorToday ? logRate(herd[group], Math.min(3, priorToday))
      : logRate(vorder[role], Number(prior >= counts.VILLAGER));
  }
  if (rank != null) {
    score += logRate(corder[role] ?? [0, 0, 0, 0], 2 * Number(rank > 1) + Number(checked), 1);
  }
  return score;
}

// claims 是当前身份的唯一来源。沿时间线找该身份最近一次生效的起点，
// 重复宣称、同一段的两种识别结果不占新名额。退水后重新声明重新排位。
export function activeDeclarations(statements) {
  const active = new Map();
  const explicit = new Set();
  for (const s of statements) {
    const { actor, kind, mode, role, estimate, eventIndex } = s;
    if (actor !== s.speaker || kind !== 'claim' && s.scope !== 'claim') continue;
    if (estimate) {
      // 同段的显式身份动作已在语义估计之前列出，不能再用模型覆盖。
      if (explicit.has(eventIndex) || estimate.withheld) continue;
      if (estimate.conflict) {
        active.delete(actor);
        continue;
      }
    } else {
      if (mode !== 'direct' && mode !== 'denied') continue;
      explicit.add(eventIndex);
    }
    if (s.scope === 'claim' || mode === 'denied') {
      if (s.scope === 'claim' || active.get(actor)?.claimed === role) active.delete(actor);
    } else if (active.get(actor)?.claimed !== role) {
      active.set(actor, { seat: actor, claimed: role, day: s.day, eventIndex });
    }
  }
  return active;
}

function activeClaims({ statements, claims }) {
  const active = activeDeclarations(statements);
  for (const [actor, item] of active) if (item.claimed !== claims[actor]) active.delete(actor);
  return [...active.values()].sort((a, b) => a.eventIndex - b.eventIndex);
}

export function claimEvidence({ selfSeat, role }, evidence) {
  const active = activeClaims(evidence);
  const exiled = new Set(evidence.events.filter(e => e.type === 'death' && e.cause === 'exile').map(e => e.seat));
  const villagers = active.filter(x => x.claimed === 'VILLAGER');
  const seers = active.filter(x => x.claimed === 'SEER');
  for (const [prior, item] of villagers.entries()) {
    item.prior = prior;
    item.priorToday = villagers.slice(0, prior).filter(x => x.day === item.day).length;
  }
  // 真预本席能确认其他人全是冒认者，不套用真假预对跳的先后分布。
  if (role !== 'SEER' && seers.length > 1) for (const [i, item] of seers.entries()) {
    item.rank = i + 1;
    // 只读声明之前已有的公开查杀，不从私验推测补跳。
    item.checked = seers.slice(0, i).some(first => {
      const report = evidence.statements.findLast(s => s.actor === first.seat && s.actor === s.speaker &&
        s.target === item.seat && (s.kind === 'checkWolf' || s.kind === 'checkGood') &&
        first.eventIndex <= s.eventIndex && s.eventIndex < item.eventIndex &&
        (s.mode === 'direct' || s.estimate && !s.estimate.conflict && !s.estimate.withheld));
      return report?.kind === 'checkWolf';
    });
  }
  return eightSeats.filter(seat => seat !== selfSeat).map(seat => ({
    seat, claimed: 'none', exiled: exiled.has(seat), ...active.find(x => x.seat === seat),
  }));
}

export function claimLikelihood(items) {
  // 每回合只计算一次席位 × 身份表。减去共同的未报基准，完整配额下只差常数。
  const scores = items.map(item => [item.seat, Object.fromEntries(Object.keys(counts).map(role =>
    [role, claimLogLik(role, item) - logRate(live[role], 0)]))]);
  return world => scores.reduce((sum, [seat, row]) => sum + row[world[seat]], 0);
}
