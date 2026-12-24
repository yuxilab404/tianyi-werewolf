import { isExile } from './ballot-scope.mjs';

// 票向预测只读本席视图中的公开票线和语义结果。未表态的玩家保持未知。
export function forecastVotes({ alive, selfSeat, pk, day, round }, evidence, ballotTargets) {
  const { announced = {}, tentative = {}, cast = {}, ballots = [], statements = [] } = evidence;
  const currentRound = round ?? (pk ? 2 : 1);
  const legalTargets = new Set(ballotTargets.filter(target => alive.includes(target)));
  const predictions = {};
  const reasons = {};

  for (const seat of alive) {
    if (seat === selfSeat || pk && legalTargets.has(seat)) continue;

    const current = ballots.findLast(b => b.actor === seat && b.day === day && b.round === currentRound);
    if (current) {
      // 已发生的实投只记录为事实，不再预测这一票。
      reasons[seat] = reason('current-ballot', current);
      continue;
    }

    const target = announced[seat] ?? tentative[seat];
    if (target != null) {
      // 当前有方向时，即使目标不合法，也不能退回旧票。
      if (target === seat || !legalTargets.has(target)) continue;
      const firm = announced[seat] != null;
      const statement = statements.findLast(s =>
        isExile(s) && s.actor === seat && s.speaker === seat && s.day === day &&
        (s.round === currentRound || s.round == null) &&
        s.kind === 'vote' && s.target === target && s.scope !== 'claim' &&
        (firm ? s.mode === 'direct' && !s.tentative : s.mode === 'uncertain' && s.tentative));
      if (!statement || !Number.isInteger(statement.eventIndex)) continue;
      predictions[seat] = target;
      reasons[seat] = reason(firm ? 'announced' : 'tentative', statement);
      continue;
    }

    if (!pk) continue;
    // 只有 PK 复投使用同日上一轮票型作估计，且本人的新表态或撤回可能使旧票失效。
    const previous = ballots.findLast(b =>
      b.actor === seat && b.day === day && b.round === currentRound - 1);
    if (!previous || !Number.isInteger(previous.eventIndex) || previous.target === seat ||
      !legalTargets.has(previous.target) || cast[seat] !== previous.target) continue;
    predictions[seat] = previous.target;
    reasons[seat] = reason('previous-ballot', previous);
  }
  return { predictions, reasons };
}

function reason(source, { eventIndex, day, round, target }) {
  return { source, eventIndex, day, round: round ?? null, target };
}
