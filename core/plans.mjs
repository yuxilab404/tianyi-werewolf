export function reviewPlan(view, target, ballotTargets, estimates) {
  const before = view.prior?.findLast(p => p.day === view.day &&
    ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(p.action.actionType));
  const from = before?.audit?.plan?.target ?? before?.action.actionData?.targetSeat;
  if (!from || from === target) return null;
  let reason;
  if (!ballotTargets.includes(from)) reason = 'candidate-removed';
  else if (estimates[from].wolf === 0 && view.role !== 'WOLF') reason = 'known-good';
  else if (target && estimates[target].wolf === 1 && view.role !== 'WOLF') reason = 'known-wolf';
  else if (before.audit?.wolfProbabilities?.[from] !== estimates[from].wolf) reason = 'evidence-updated';
  else reason = 'vote-shift';
  return { from, to: target, reason };
}

function publicPoint(target, { ballots, signals, claims }, alive) {
  const moved = ballots.findLast(b => b.actor === target && b.promised && b.promised !== b.target);
  if (moved) return { kind: 'switch', day: moved.day, from: moved.promised, to: moved.target };
  const accusation = signals.findLast(s => s.kind === 'checkWolf' && s.target === target);
  if (accusation) return { kind: 'accused', by: accusation.actor };
  const rival = Object.keys(claims).map(Number).find(s => s !== target && claims[s] === 'SEER');
  if (claims[target] === 'SEER' && rival) return { kind: 'rival', rival };
  const push = signals.findLast(s => s.actor === target && ['suspect', 'vote'].includes(s.kind));
  if (push) return { kind: push.kind, other: push.target };
  const ballot = ballots.findLast(b => b.actor === target && b.target);
  if (ballot) return { kind: 'ballot', day: ballot.day, to: ballot.target };
  if (alive.length <= 4) return { kind: 'endgame' };
  return { kind: 'question' };
}

function skillPlan(view, chosen, { claims }) {
  const { actionType, target } = chosen;
  const plan = { actionType, target };
  const self = target === view.selfSeat;
  switch (actionType) {
    case 'WOLF_KILL': {
      const proposal = view.privateInfo.proposal;
      const available = view.options.some(o => o.targets.includes(proposal));
      plan.response = !proposal ? 'new' : chosen.proposed ? 'agree' : available ? 'change' : 'invalid';
      plan.basis = self ? 'self' : chosen.ally ? 'forced' :
        chosen.wolfFinish === 1 ? 'finish' :
        claims[target] === 'SEER' ? 'seer' : claims[target] === 'WITCH' ? 'witch' :
        chosen.wolfFinish > 0 ? 'edge' : 'coordination';
      break;
    }
    case 'SEER_CHECK':
      plan.basis = self ? 'self' : chosen.known ? 'known' : chosen.attention ? 'disputed' : 'unknown';
      break;
    case 'WITCH_SAVE':
      plan.basis = self ? 'self' : 'preserve';
      break;
    case 'WITCH_POISON':
    case 'HUNTER_SHOOT':
      plan.basis = chosen.goodFinish > 0 ? 'finish' : 'suspect';
      break;
    default:
      plan.hasAlternative = view.options.some(o => o.targets.length);
  }
  return plan;
}

// 表达层只收下这份计划，不能遍历所有验人、刀口、同伴和玩家原文。
export function planSpeech(view, chosen, evidence, checks, change) {
  const { day, selfSeat, alive, pk, role } = view;
  const { actionType, target } = chosen;
  const plan = { actionType, target };
  const speaking = actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD';
  if (!speaking && actionType !== 'DAY_VOTE' && actionType !== 'DAY_VOTE_ABSTAIN') {
    return skillPlan(view, chosen, evidence);
  }
  plan.self = selfSeat;
  plan.defense = Boolean(pk && actionType === 'DAY_SPEAK');
  if (change) plan.reconsider = { from: change.from, removed: change.reason === 'candidate-removed' };
  if (speaking && role === 'SEER' && checks.length) {
    const hit = checks.findLast(c => c.wolf && alive.includes(c.seat));
    if (hit || plan.defense || actionType === 'LAST_WORD' || alive.length <= 4 || checks.length >= 2) {
      const report = hit ?? checks.findLast(c => alive.includes(c.seat)) ?? checks.at(-1);
      plan.report = { seat: report.seat, day: report.day, wolf: report.wolf };
    }
  }
  if (target) {
    plan.point = publicPoint(target, evidence, alive);
    plan.variant = (day + selfSeat + target) % 3;
    plan.alreadySpoke = evidence.events.some(e => e.type === 'speech' && e.day === day && e.seat === target);
    plan.probe = actionType === 'DAY_SPEAK' && !plan.defense &&
      !['switch', 'accused', 'rival'].includes(plan.point.kind) && !(plan.report?.wolf && plan.report.seat === target);
  }
  return plan;
}
