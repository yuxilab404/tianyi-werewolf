import { eightSeats, standardEight } from '../core/board.mjs';

// 每次只评估一个假设的完整世界。结果是可达分支的并集，不为未知的用药或开枪分配概率。
export const WOLF = 1;
export const GOOD = 2;
export const ONGOING = 4;

function outcome(world, alive) {
  const roles = new Set(alive.map(s => world[s]));
  if (!roles.has('WOLF')) return GOOD;
  if (!roles.has('VILLAGER') || roles.size === 2) return WOLF;
  return ONGOING;
}

// 与八人合成裁判相同，假定狼队已经落刀。药品状态未知时保留可用和不用两路。
export function nightOutcomes(world, alive, day, target, { antidote = true, poison = true } = {}) {
  const validRoles = Array.isArray(world) && world.length === eightSeats.length + 1 &&
    world[0] == null && Object.entries(standardEight).every(([role, count]) =>
    eightSeats.filter(s => world?.[s] === role).length === count);
  if (!validRoles || !Array.isArray(alive) || new Set(alive).size !== alive.length ||
      !Array.from(alive).every(s => eightSeats.includes(s)) || !alive.includes(target) ||
      !Number.isSafeInteger(day) || day < 1 || typeof antidote !== 'boolean' || typeof poison !== 'boolean' ||
      outcome(world, alive) !== ONGOING) throw new Error('需要未结束的标准八人局、合法刀口和药品状态');

  const witch = alive.find(s => world[s] === 'WITCH');
  const canSave = witch !== undefined && antidote && (day === 1 || target !== witch);
  const afterKnife = alive.filter(s => s !== target);
  const direct = outcome(world, afterKnife);
  // 女巫选择救人当晚不能再用毒，未救时先结算刀口，已经结束的分支不再结算毒药。
  let mask = canSave ? ONGOING : 0;
  if (direct !== ONGOING) return { mask: mask | direct, direct, canSave, canShoot: false };

  let canShoot = false;
  const poisons = witch !== undefined && poison ? [null, ...alive.filter(s => s !== witch)] : [null];
  for (const victim of poisons) {
    const dawn = victim === null ? afterKnife : afterKnife.filter(s => s !== victim);
    const next = outcome(world, dawn);
    mask |= next; // 猎人若有开枪机会，也可以放弃。
    if (next !== ONGOING || world[target] !== 'HUNTER' || victim === target) continue;
    canShoot = true;
    for (const shot of dawn) mask |= outcome(world, dawn.filter(s => s !== shot));
  }
  return { mask, direct, canSave, canShoot };
}
