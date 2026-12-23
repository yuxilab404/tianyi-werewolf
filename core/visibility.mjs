// 线上决策、世界枚举和离线计分使用相同的本席时间边界。
export function isPublic(event) {
  if (event.private || event.isPrivate || event.hidden === true || event.public === false ||
      event.visibility !== undefined && event.visibility !== 'public' ||
      event.channel !== undefined && event.channel !== 'public') return false;
  return true;
}

export function inWindow({ day, round, options, events }, event) {
  if (!isPublic(event)) return false;
  if (event.day !== day) return !(event.day > day);
  if (round != null && event.round > round) return false;
  // 同日的遗言和第二轮可以使用已公布的首投，但首投本身还看不到后续发言。
  if (round !== 1 || !options?.some(o =>
    ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(o.actionType))) return true;
  if (event.afterVote || event.type === 'vote' || event.cause === 'exile') return false;
  // 当天首投前的猎人信息只能来自晨间。枪杀日期由猎人自身的死亡时点确定。
  const dawn = seat => events?.some(d => isPublic(d) && d.type === 'death' && d.day === day &&
    d.cause === 'night' && d.seat === seat && !d.afterVote && !(d.round > 1));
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
