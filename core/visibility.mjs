// 线上决策、世界枚举和离线计分使用相同的本席时间边界。
export function isPublic(event) {
  if (event.private || event.isPrivate || event.hidden === true || event.public === false ||
      event.visibility !== undefined && event.visibility !== 'public' ||
      event.channel !== undefined && event.channel !== 'public') return false;
  return true;
}

export function inWindow({ day, phase, round, options, events, selfSeat }, event) {
  if (!isPublic(event)) return false;
  if (event.day !== day) return !(event.day > day);
  if (round != null && event.round > round) return false;
  const action = options?.[0]?.actionType;
  // 狼刀、用药和查验共用结算前的名单，不得提前读取同日的任何公开结果。
  if (phase === 'night' && /^(WOLF|WITCH|SEER)_/.test(action)) return false;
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
  if (event.afterVote || event.type === 'vote' || event.cause === 'exile') return false;
  if (event.type === 'hunterResult' || event.type === 'reveal' && event.role === 'HUNTER') {
    return Boolean(dawn(event.seat));
  }
  if (event.type === 'death' && event.cause === 'shot') {
    return Boolean(events?.some(e => isPublic(e) && e.day === day && !e.afterVote && !(e.round > 1) &&
      (e.type === 'reveal' && e.role === 'HUNTER' || e.type === 'hunterResult') && dawn(e.seat)));
  }
  return true;
}

export function maySeeCheck({ day, role, options }, check) {
  if (role !== 'SEER') return false;
  const choosing = options?.some(o => o.actionType === 'SEER_CHECK' || o.actionType === 'SEER_SKIP_CHECK');
  return check.day < day || check.day === day && !choosing;
}
