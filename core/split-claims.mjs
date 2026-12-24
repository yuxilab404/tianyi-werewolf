import { twelveSeats } from './board.mjs';

// 十二人验证集选定的通道分工。线上和离线用同一份投影，冲突交给公共观察层。
export function splitClaims(cnn, sequence) {
  if (![cnn, sequence].every(f => typeof f === 'function' && f.boardSize === twelveSeats.length)) {
    throw new Error('INVALID_TWELVE_MODEL');
  }
  return Object.assign(row => [
    ...cnn(row).filter(m => m.kind === 'VILLAGER'),
    ...sequence(row).filter(m => m.kind !== 'VILLAGER'),
  ], { boardSize: twelveSeats.length });
}
