import { eightSeats, twelveSeats } from '../core/board.mjs';

export const roles = ['WOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'];

// 十二人裁判固定牌序，不占用八人局的种子、座次和角色轮换。
export function soakGame(config, index) {
  if (config.mixed && index % 2 === 1)
    return { seats: twelveSeats.length, selfSeat: 12, role: 'GUARD' };
  const i = config.mixed ? index / 2 : index;
  return { ...(config.mixed && { seats: eightSeats.length }), seed: (config.seed + i) >>> 0,
    selfSeat: i % eightSeats.length + 1, role: roles[i % roles.length] };
}
