// 调整策略参数时同步更换版本，以便按行动时版本复核。
export const strategy = Object.freeze({
  version: 'eight-seat-v1',
  voteImpact: 0.35, support: 0.045, information: 0.035,
  consensus: 6, certainFinish: 10, poison: 0.58, shoot: 0.46,
});
const round = n => Math.round(n * 1e6) / 1e6;

function tally(predictions, target) {
  const votes = new Map();
  for (const s of Object.values(predictions).concat(target)) {
    if (s) votes.set(s, (votes.get(s) ?? 0) + 1);
  }
  const highest = Math.max(0, ...votes.values());
  const leaders = [...votes.keys()].filter(s => votes.get(s) === highest);
  return { leaders, highest };
}

// 得分只用于比较同一决策点的选择。goodFinish / wolfFinish 是假定仅该席
// 出局时直接触发某方获胜条件的组合权重，尚未计入下一个行动或连锁技能。
function scoreVote(view, predictions, estimates, target, advice) {
  const { leaders, highest } = tally(predictions, advice ? null : target);
  const wolf = view.role === 'WOLF';
  function value(s) {
    const { wolf: p, goodFinish, wolfFinish, seer, witch } = estimates[s];
    const edge = goodFinish - wolfFinish;
    return wolf ? 1 - 2 * p - 2 * edge + 0.35 * seer + 0.15 * witch : 2 * p - 1 + 2 * edge;
  }
  // 只对有依据的票推演相对变化，不把未发话的玩家当成弃票。
  const before = tally(predictions, null);
  const leaderValue = top => top.length === 1 ? value(top[0]) : 0;
  const impact = leaderValue(leaders) - leaderValue(before.leaders);
  const support = Object.values(predictions).filter(s => s === target).length;
  const own = target ? value(target) : 0;
  let score = strategy.voteImpact * impact;
  if (target) {
    score += own + 0.8 + support * strategy.support;
    if (target === view.selfSeat) score -= 12;
    else if (estimates[target].wolf === (wolf ? 1 : 0)) score -= 8;
    else if (!wolf && estimates[target].wolf === 1) score += 5;
  }
  return { score, leaders, highest, support, impact: round(impact), own: round(own) };
}

function scoreAction({ actionType, target }, view, predictions, estimates) {
  const { selfSeat, privateInfo } = view;
  switch (actionType) {
    case 'LAST_WORD':
    case 'DAY_SPEAK':
    case 'DAY_VOTE':
    case 'DAY_VOTE_ABSTAIN':
      return scoreVote(view, predictions, estimates, target, actionType === 'LAST_WORD' || view.pk && actionType === 'DAY_SPEAK');
    case 'SEER_SKIP_CHECK':
    case 'HUNTER_PASS':
    case 'WITCH_SKIP_SAVE':
    case 'WITCH_SKIP_POISON':
      return { score: 0 };
  }
  const { wolf: p, goodFinish, wolfFinish, seer, witch } = estimates[target];
  const edge = goodFinish - wolfFinish;
  const self = selfSeat === target;
  switch (actionType) {
    case 'WOLF_KILL': {
      const proposed = privateInfo.proposal === target;
      const ally = self || privateInfo.teammates.includes(target) || p === 1;
      const finish = wolfFinish === 1 ? strategy.certainFinish : 3 * wolfFinish;
      const score = ally ? -20 : finish + seer + 0.5 * witch - 2 * p + (proposed ? strategy.consensus : 0);
      return { score, proposed, ally, seer: round(seer), witch: round(witch) };
    }
    case 'SEER_CHECK': {
      // 二元查验的方差衡量区分度，相近时优先解开争票焦点。
      const attention = Object.values(predictions).filter(s => s === target).length;
      const score = self || p === 0 || p === 1 ? -1 : 4 * p * (1 - p) + strategy.information * attention;
      return { score, attention, known: p === 0 || p === 1 };
    }
    case 'WITCH_SAVE': {
      const wrongVictim = privateInfo.victim != null && target !== privateInfo.victim;
      return { score: wrongVictim ? -10 : 1 - 2 * p - 2 * edge, wrongVictim };
    }
    case 'WITCH_POISON':
    case 'HUNTER_SHOOT': {
      const poison = actionType === 'WITCH_POISON';
      const duplicate = poison && target === privateInfo.victim;
      const threshold = poison ? strategy.poison : strategy.shoot;
      const score = self || duplicate ? -10 : 2 * (p - threshold + edge);
      return { score, duplicate, threshold };
    }
    default:
      throw new Error(`不支持的动作 ${actionType}`);
  }
}

export function evaluateCandidates(view, predictions, estimates, ballotTargets) {
  const candidates = view.options.flatMap(({ actionType, targets }) => {
    // 发言候选是可公开讨论的对象，不能当作平台投票动作。
    if (actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD') {
      targets = [...ballotTargets.filter(s => s !== view.selfSeat), null];
    }
    return (targets.length ? targets : [null]).map(target => ({ actionType, target }));
  });
  return candidates.map(candidate => {
    const result = scoreAction(candidate, view, predictions, estimates);
    const stats = estimates[candidate.target];
    const ends = stats ? { goodFinish: round(stats.goodFinish), wolfFinish: round(stats.wolfFinish) } : {};
    return { ...candidate, ...ends, ...result, score: round(result.score) };
  });
}

export function rankCandidates(candidates, { selfSeat, day }) {
  // 同分时按天数和本席轮换次序，输入顺序不影响结果。阈值相等时保留技能。
  const order = t => t == null ? -1 : (t + 16 - selfSeat - day % 8) % 8;
  return candidates.toSorted((a, b) => b.score - a.score || order(a.target) - order(b.target));
}
