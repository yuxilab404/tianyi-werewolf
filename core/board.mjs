// 本局人数来自开局配置。缺少配置的独立八人样例使用当前接入的标准板。
export const standardEight = Object.freeze({ WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 });
export const standardTwelve = Object.freeze({
  WOLF: 3, WHITE_WOLF_KING: 1, SEER: 1, WITCH: 1, HUNTER: 1, GUARD: 1, VILLAGER: 4,
});

export const isWolf = role => role === 'WOLF' || role === 'WHITE_WOLF_KING';
export const wolfCount = counts => Object.entries(counts).reduce((n, [role, amount]) =>
  isWolf(role) ? n + amount : n, 0);
const matches = (counts, standard) => !!counts && Object.keys(counts).length === Object.keys(standard).length &&
  Object.entries(standard).every(([role, n]) => Object.hasOwn(counts, role) && counts[role] === n);
export const isTwelve = counts => matches(counts, standardTwelve);
export const isEight = counts => matches(counts, standardEight);

export function boardSize(counts = standardEight) {
  const amounts = Object.values(counts);
  const size = amounts.reduce((n, amount) => n + amount, 0);
  if (!amounts.every(n => Number.isSafeInteger(n) && n >= 0) || size < 1 || size > 12) {
    throw new Error('身份配置无效');
  }
  return size;
}

export const eightSeats = Object.freeze(Array.from({ length: boardSize(standardEight) }, (_, i) => i + 1));
export const twelveSeats = Object.freeze(Array.from({ length: boardSize(standardTwelve) }, (_, i) => i + 1));
export function seatsFor(counts = standardEight) {
  if (isEight(counts)) return eightSeats;
  if (isTwelve(counts)) return twelveSeats;
  throw new Error('未确认的标准板型');
}
export const isSeatNumber = (n, size) => Number.isSafeInteger(n) && n > 0 && n <= size;
export const isSeatKey = (key, size) => String(Number(key)) === key && isSeatNumber(Number(key), size);
