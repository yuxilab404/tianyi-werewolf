import { boardSize, isTwelve, isWolf } from './board.mjs';
import { wolfStatus } from './commitments.mjs';

const actions = new Set([
  'GUARD_ACT', 'GUARD_PASS', 'WOLF_STRIKE', 'WOLF_KING_PASS', 'WOLF_KING_EXPLODE',
  'SHERIFF_JOIN', 'SHERIFF_DECLINE', 'SHERIFF_SPEAK', 'SHERIFF_VOTE', 'SHERIFF_ORDER', 'SHERIFF_BADGE',
]);

export const isTwelveAction = type => actions.has(type);

export function twelveCandidates(view, ballotTargets) {
  if (!view.options.some(o => isTwelveAction(o.actionType))) return;
  if (!isTwelve(view.counts)) throw new Error('十二人行动与本局配置不符');
  return view.options.flatMap(({ actionType, targets, actionDataSchema }) => {
    const plain = { actionType, target: null };
    const properties = actionDataSchema?.properties ?? {};
    const targeted = () => targets.map(target => ({ actionType, target }));
    switch (actionType) {
      // 白狼王本人发言也可能有自爆选项，讨论对象不写入 actionData。
      case 'DAY_SPEAK':
        return [...ballotTargets.filter(s => s !== view.selfSeat), null].map(target => ({ actionType, target }));
      case 'SHERIFF_SPEAK':
        if (!properties.withdraw) return [plain];
        return (properties.withdraw.enum ?? [false, true])
          .filter(withdraw => !withdraw || !view.sheriffPk).map(withdraw => ({ ...plain, withdraw }));
      case 'SHERIFF_ORDER':
        return properties.direction.enum.toSorted().map(direction => ({ ...plain, direction }));
      case 'SHERIFF_VOTE':
        return actionDataSchema.required.includes('targetSeat') ? targeted() : [...targeted(), plain];
      case 'SHERIFF_BADGE': {
        const transfers = targeted();
        if (properties.destroyBadge && !actionDataSchema.required.includes('targetSeat')) {
          transfers.push({ ...plain, destroyBadge: true });
        }
        return transfers;
      }
      case 'WOLF_STRIKE':
      case 'GUARD_ACT':
      case 'WOLF_KING_EXPLODE':
        return targeted();
      case 'GUARD_PASS':
      case 'WOLF_KING_PASS':
      case 'SHERIFF_JOIN':
      case 'SHERIFF_DECLINE':
        return [plain];
      default:
        throw new Error('无法组合本轮行动');
    }
  });
}

export function twelveData(view, chosen) {
  const { actionType, target, direction, withdraw, destroyBadge } = chosen;
  if (!view.options.some(o => o.actionType === actionType && (target === null || o.targets.includes(target)))) {
    throw new Error('行动超出本轮选项');
  }
  if (target !== null) return { targetSeat: target };
  if (direction !== undefined) return { direction };
  if (withdraw !== undefined) return { withdraw };
  if (destroyBadge) return { destroyBadge };
  return {};
}

// 第一夜尚无白天发言，优先空守以避开同守同救。其后权衡屠边风险和信息位价值。
function guard(view, target, stats) {
  if (target === null) return { score: 0, opening: view.day === 1 };
  const { wolf, wolfFinish, seer, witch } = stats;
  const sheriff = view.sheriffSeat === target;
  const opening = view.day === 1;
  const score = opening ? -1 - wolf :
    0.25 - wolf + 3 * wolfFinish + seer + 0.5 * witch + (sheriff ? 0.3 * (1 - wolf) : 0);
  return { score, opening, sheriff, wolf, seer, witch };
}

function strike(view, target, stats) {
  const { selfSeat, privateInfo: { teammates, proposal, proposals, selfProposal } } = view;
  const ally = target === selfSeat || teammates.includes(target) || wolfStatus(stats) === true;
  const offers = proposals?.filter(p => p.seat !== selfSeat && teammates.includes(p.seat));
  const previous = proposals?.length ? offers.at(-1)?.target ?? null : proposal;
  const proposed = previous === target;
  const support = offers?.length ? offers.filter(p => p.target === target).length : Number(proposed);
  // 同伴支持和本席倾向分开。只认平台在本次协商中列出的本席上一轮提案。
  const own = Boolean(view.coordinateStrike && offers?.length && selfProposal === target);
  const { wolfFinish, seer, guard, witch, hunter } = stats;
  const finish = stats.certain.wolfFinish === true;
  const score = ally ? -20 : (finish ? 10 : 3 * wolfFinish) + 2 * (support + Number(own)) +
    seer + 0.6 * witch + 0.5 * guard - 0.5 * hunter + (view.sheriffSeat === target ? 0.25 : 0);
  return { score, ally, proposed, previous, support, ...(own && { ownProposal: true }), finish, seer, guard, witch, hunter };
}

function explosion(view, target, stats) {
  const others = view.privateInfo.teammates.filter(seat => seat !== view.selfSeat && view.alive.includes(seat));
  // 单独移除目标只在白狼王出局后仍有同伴存活时，才能代表自爆后的屠边结果。
  const ally = target === view.selfSeat || others.includes(target) || wolfStatus(stats) === true;
  const finish = !ally && others.length > 0 && stats.certain.wolfFinish === true;
  // 独立窗口与本人发言窗口使用同一个取舍。保留技能时，普通发言优先于自爆。
  return { score: finish ? 50 : ally ? -60 : -50, finish, ally, otherWolves: others.length };
}

// 从怀疑的对方阵营开始发言，给同阵营更多机会在后置位回应。
function speakingOrder(view, direction, estimates) {
  const size = boardSize(view.counts);
  const distance = seat => ((seat - view.selfSeat) * (direction === 'LEFT' ? 1 : -1) + size) % size;
  const order = view.alive.filter(s => s !== view.selfSeat).sort((a, b) => distance(a) - distance(b));
  const score = order.reduce((sum, seat, i) => {
    const opponent = isWolf(view.role) ? 1 - estimates[seat].wolf : estimates[seat].wolf;
    return sum + opponent * (order.length - i);
  }, 0);
  return { score, order: [...order, view.selfSeat] };
}

function badge(view, actionType, target, stats) {
  if (target === null) return { score: 0 };
  const wolf = isWolf(view.role);
  const trust = wolf ? stats.wolf : 1 - stats.wolf;
  const transfer = actionType === 'SHERIFF_BADGE';
  // 传徽由自己一人决定，要求比参与投票更高的把握。
  const threshold = transfer ? 0.75 : 0.5;
  const information = wolf ? 0 : 0.1 * stats.seer;
  return { score: trust - threshold + information, trust, threshold, information, knownAlly: wolfStatus(stats) === wolf };
}

export function scoreTwelve(candidate, view, predictions, estimates) {
  const { actionType, target, withdraw, direction } = candidate;
  const stats = estimates[target];
  switch (actionType) {
    case 'GUARD_ACT':
    case 'GUARD_PASS':
      return guard(view, target, stats);
    case 'WOLF_STRIKE':
      return strike(view, target, stats);
    case 'WOLF_KING_EXPLODE':
      return explosion(view, target, stats);
    case 'WOLF_KING_PASS':
      return { score: 0 };
    case 'SHERIFF_JOIN':
    case 'SHERIFF_DECLINE':
    case 'SHERIFF_SPEAK': {
      const campaign = actionType === 'SHERIFF_JOIN' || actionType === 'SHERIFF_SPEAK' && !withdraw;
      return { score: campaign === (view.role === 'SEER') ? 1 : 0, campaign };
    }
    case 'SHERIFF_VOTE':
    case 'SHERIFF_BADGE':
      return badge(view, actionType, target, stats);
    case 'SHERIFF_ORDER':
      return speakingOrder(view, direction, estimates);
    default:
      throw new Error('未知的十二人行动');
  }
}
