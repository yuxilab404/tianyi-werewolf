// 线上决策、世界枚举和离线计分使用相同的本席时间边界。
export function isPublic(event) {
  if (event.private || event.isPrivate || event.hidden === true || event.public === false ||
      event.visibility !== undefined && event.visibility !== 'public' ||
      event.channel !== undefined && event.channel !== 'public') return false;
  return true;
}

const badge = view => view.day === null && view.options?.some(o => o.actionType === 'SHERIFF_BADGE');

export function inWindow(view, event) {
  const { day, phase, round, options, events, selfSeat } = view;
  if (!isPublic(event)) return false;
  // 警徽处置没有回合日期，只使用随本次任务提供的出局前后记录。
  if (badge(view)) {
    const death = events?.find(e => isPublic(e) && e.seat === selfSeat && e.type === 'death');
    return !!death && event.day <= death.day && !(event.type === 'sheriffBadge' && event.seat === selfSeat);
  }
  if (event.day !== day) return !(event.day > day);
  const action = options?.[0]?.actionType;
  if (phase === 'night' && /^(WOLF|WITCH|SEER|GUARD)_/.test(action)) return false;
  const campaign = event.sheriff || /^sheriff(Join|Vote|Withdraw|Result)$/.test(event.type);
  // 竞选先于首夜死讯。警上复投和放逐复投使用两套独立轮次。
  if (options?.some(o => /^SHERIFF_(JOIN|DECLINE|SPEAK|VOTE)$/.test(o.actionType)) ||
      view.windowKey?.startsWith('sheriff-')) {
    if (!campaign || ['SHERIFF_JOIN', 'SHERIFF_DECLINE'].includes(action) || event.type === 'sheriffResult') return false;
    if (event.type === 'sheriffVote' || event.type === 'missedVote') return view.sheriffPk && event.round === 1;
    return !event.round || event.round <= round;
  }
  if (campaign) return true;
  if (round != null && event.round > round) return false;
  // 当天首投前的猎人信息只能来自晨间。枪杀日期由猎人自身的死亡时点确定。
  const dawn = seat => events?.some(d => isPublic(d) && d.type === 'death' && d.day === day &&
    d.cause === 'night' && d.seat === seat && !d.afterVote && !(d.round > 1));
  const choosing = action?.startsWith('HUNTER_');
  if (choosing && (event.type === 'hunterResult' || event.cause === 'shot')) return false;
  const beforeSpeeches = choosing && dawn(selfSeat) || phase === 'night' && action === 'LAST_WORD';
  if (beforeSpeeches && event.type === 'speech' && (choosing || !event.lastWord || event.phase === 'day')) return false;
  // 放逐链、第二轮可以使用已公布的首投，晨间和普通首投看不到后续发言。
  if (!beforeSpeeches && (round !== 1 || !options?.some(o =>
    ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(o.actionType)))) return true;
  if (event.afterVote || event.type === 'vote' || event.type === 'missedVote' || event.cause === 'exile') return false;
  if (event.type === 'hunterResult' || event.type === 'reveal' && event.role === 'HUNTER') {
    return Boolean(dawn(event.seat));
  }
  if (event.type === 'death' && event.cause === 'shot') {
    return Boolean(events?.some(e => isPublic(e) && e.day === day && !e.afterVote && !(e.round > 1) &&
      (e.type === 'reveal' && e.role === 'HUNTER' || e.type === 'hunterResult') && dawn(e.seat)));
  }
  return true;
}

export function maySeeCheck(view, check) {
  const { day, role, options } = view;
  if (role !== 'SEER') return false;
  if (badge(view)) {
    const death = view.events?.find(e => isPublic(e) && e.seat === view.selfSeat && e.type === 'death');
    return !!death && check.day <= death.day;
  }
  const choosing = options?.some(o => o.actionType === 'SEER_CHECK' || o.actionType === 'SEER_SKIP_CHECK');
  return check.day < day || check.day === day && !choosing;
}
