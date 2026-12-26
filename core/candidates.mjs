import { boardSize, isWolf, isTwelve } from './board.mjs';
import { analyzeBallot, ballotWeight, directWins } from './consequences.mjs';
import { isTwelveAction, twelveCandidates, scoreTwelve } from './twelve-actions.mjs';

// 调整策略参数时同步更换版本，以便按行动时版本复核。
export const strategy = Object.freeze({
  version: 'eight-seat-v2',
  voteImpact: 0.35, support: 0.045, information: 0.035,
  consensus: 6, certainFinish: 10, poison: 0.58, shoot: 0.46,
});
export const twelveStrategyVersion = 'twelve-seat-v3';
const round = n => Math.round(n * 1e6) / 1e6;

// 只有硬约束才能判定某个条件必然成立。保留旧的纯数值评测输入。
function certainty(stats, key) {
  if (Object.hasOwn(stats.certain ?? {}, key)) return stats.certain[key];
  return stats[key] === 1 ? true : stats[key] === 0 ? false : null;
}

export function enumerateCandidates(view, ballotTargets) {
  const specialized = twelveCandidates(view, ballotTargets);
  if (specialized) return specialized;
  return view.options.flatMap(({ actionType, targets }) => {
    // 自爆触发开枪时，平台的合法枚举可能仍含刚刚出局的白狼王。
    if (actionType === 'HUNTER_SHOOT' && isTwelve(view.counts)) {
      return targets.filter(s => view.alive.includes(s)).map(target => ({ actionType, target }));
    }
    // 发言候选是可公开讨论的对象，不能当作平台投票动作。
    if (actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD') {
      targets = [...ballotTargets.filter(s => s !== view.selfSeat), null];
    }
    return (targets.length ? targets : [null]).map(target => ({ actionType, target }));
  });
}

// 只比较本轮直接出局的收益。平票待复投，连锁技能待后续结算。
// 在同一组未定票分支上取等权平均差，作为局面分的一项，不解释为胜率。
function scoreVote(view, predictions, estimates, target, consequences) {
  const wolf = isWolf(view.role);
  function value(s) {
    const { wolf: p, goodFinish, wolfFinish, seer, witch } = estimates[s];
    const edge = goodFinish - wolfFinish;
    return wolf ? 1 - 2 * p - 2 * edge + 0.35 * seer + 0.15 * witch : 2 * p - 1 + 2 * edge;
  }
  const { leaders, highest, branches, withoutOwnExile, exileChange } = consequences;
  const sum = counts => Object.entries(counts).reduce((n, [s, ways]) => n + ways * value(s), 0);
  const impact = !branches ? 0 : exileChange ? sum(exileChange) :
    (sum(branches.exile) - sum(withoutOwnExile)) / branches.total;
  const support = target === null ? 0 : Object.entries(predictions).reduce((total, [actor, seat]) =>
    total + (seat === target ? ballotWeight(+actor, view.sheriffSeat) : 0), 0);
  const own = target ? value(target) : 0;
  // 整桌预测已经考虑了合票，不另奖支持人数。限制试算的贡献，避免冲掉确知的阵营。
  let score = exileChange ? 3 * Math.max(-1, Math.min(1, impact)) : strategy.voteImpact * impact;
  if (target) {
    const knownWolf = certainty(estimates[target], 'wolf');
    score += own + 0.8 + (exileChange ? 0 : support * strategy.support);
    if (target === view.selfSeat) score -= 12;
    else if (knownWolf === wolf) score -= 8;
    else if (!wolf && knownWolf === true) score += exileChange ? 8 : 5;
  }
  return { score, leaders, highest, support, impact: round(impact), own: round(own) };
}

export function scoreAction(candidate, view, predictions, estimates, consequences) {
  const { actionType, target } = candidate;
  if (isTwelveAction(actionType)) return scoreTwelve(candidate, view, predictions, estimates);
  const { selfSeat, privateInfo } = view;
  switch (actionType) {
    case 'LAST_WORD':
    case 'DAY_SPEAK':
    case 'DAY_VOTE':
    case 'DAY_VOTE_ABSTAIN':
      return scoreVote(view, predictions, estimates, target, consequences);
    case 'SEER_SKIP_CHECK':
    case 'HUNTER_PASS':
    case 'WITCH_SKIP_SAVE':
    case 'WITCH_SKIP_POISON':
      return { score: 0 };
  }
  const { wolf: p, goodFinish, wolfFinish, seer, witch } = estimates[target];
  const edge = goodFinish - wolfFinish;
  const self = selfSeat === target;
  const knownWolf = certainty(estimates[target], 'wolf');
  switch (actionType) {
    case 'WOLF_KILL': {
      const proposed = privateInfo.proposal === target;
      const ally = self || privateInfo.teammates.includes(target) || knownWolf === true;
      const finish = certainty(estimates[target], 'wolfFinish') === true ? strategy.certainFinish : 3 * wolfFinish;
      const score = ally ? -20 : finish + seer + 0.5 * witch - 2 * p + (proposed ? strategy.consensus : 0);
      return { score, proposed, ally, seer: round(seer), witch: round(witch) };
    }
    case 'SEER_CHECK': {
      // 二元查验的方差衡量区分度，相近时优先解开争票焦点。
      const attention = Object.values(predictions).filter(s => s === target).length;
      const score = self || knownWolf !== null ? -1 : 4 * p * (1 - p) + strategy.information * attention;
      return { score, attention, known: knownWolf !== null };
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
      const { poisonEffective, poisonWolf } = estimates[target];
      const gain = poison && poisonEffective != null ? poisonWolf - threshold * poisonEffective : p - threshold;
      const score = self || duplicate ? -10 : 2 * (gain + edge);
      return { score, duplicate, threshold, ...(poison && poisonEffective != null && { poisonEffective, poisonWolf }) };
    }
    default:
      throw new Error(`不支持的动作 ${actionType}`);
  }
}

// 发言与遗言只有预测票的当前分布，不给发言者加上一张尚不存在的票。
function speechForecast(predictions, view) {
  if (isTwelve(view.counts) && view.sheriffSeat === undefined) return { highest: null, leaders: [] };
  const counts = new Map();
  for (const [actor, s] of Object.entries(predictions)) {
    if (s !== null) counts.set(s, (counts.get(s) ?? 0) + ballotWeight(+actor, view.sheriffSeat));
  }
  const highest = Math.max(0, ...counts.values());
  const leaders = [...counts.keys()].filter(s => counts.get(s) === highest);
  return { highest, leaders };
}

export function evaluateCandidates(view, predictions, estimates, ballotTargets, value = scoreAction, changes) {
  const candidates = enumerateCandidates(view, ballotTargets);
  const voting = candidates.some(c => c.actionType === 'DAY_VOTE' || c.actionType === 'DAY_VOTE_ABSTAIN');
  const ballot = voting ? analyzeBallot(view, predictions, ballotTargets) : null;
  const forecast = speechForecast(predictions, view);
  return candidates.map(candidate => {
    const { actionType, target } = candidate;
    const speaking = actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD';
    const consequences = speaking ? forecast : ballot?.get(target);
    if (ballot) {
      consequences.directWins = directWins(consequences.branches.exile, estimates);
      if (changes) consequences.exileChange = changes.get(target);
    }
    const result = scoreAction(candidate, view, predictions, estimates, consequences);
    const stats = estimates[target];
    const ends = stats ? { goodFinish: stats.goodFinish, wolfFinish: stats.wolfFinish } : {};
    if (value !== scoreAction) {
      const custom = value(...structuredClone([candidate, view, predictions, estimates, consequences]));
      result.score = typeof custom === 'number' ? custom : custom?.score;
      if (custom && typeof custom === 'object') result.valuation = custom;
    }
    if (!Number.isFinite(result.score) || !Number.isFinite(round(result.score))) throw new Error('候选估值无效');
    return { ...candidate, ...ends, ...result, ...(ballot && { consequences }), score: round(result.score) };
  });
}

export function rankCandidates(candidates, { selfSeat, day, counts, alive, privateInfo, coordinateStrike }) {
  // 狼刀同分时用在场狼队都知道的同一起点，避免两狼各选一人、再互换目标。
  // 其他行动沿用本席轮序。阈值相等时保留技能。
  const size = boardSize(counts);
  const start = coordinateStrike && isTwelve(counts) && candidates.length && candidates.every(c => c.actionType === 'WOLF_STRIKE')
    ? privateInfo.teammates.reduce((sum, seat) => alive.includes(seat) ? sum + seat : sum, selfSeat) % size
    : selfSeat;
  const order = t => t == null ? -1 : (t + 2 * size - start - day % size) % size;
  return candidates.toSorted((a, b) => b.score - a.score || order(a.target) - order(b.target) ||
    (a.actionType < b.actionType ? -1 : a.actionType > b.actionType ? 1 : 0));
}
