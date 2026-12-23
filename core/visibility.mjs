// 线上决策、世界枚举和离线计分使用相同的本席时间边界。
export function inWindow({ day, round }, event) {
  return !(event.day > day || event.day === day && round != null && event.round > round);
}

export function maySeeCheck({ day, role, options }, check) {
  if (role !== 'SEER') return false;
  const choosing = options?.some(o => o.actionType === 'SEER_CHECK' || o.actionType === 'SEER_SKIP_CHECK');
  return check.day < day || check.day === day && !choosing;
}
