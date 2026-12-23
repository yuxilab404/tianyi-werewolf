// 本局人数来自开局配置。缺少配置的独立八人样例使用当前接入的标准板。
export const standardEight = Object.freeze({ WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 });

export function boardSize(counts = standardEight) {
  const amounts = Object.values(counts);
  const size = amounts.reduce((n, amount) => n + amount, 0);
  if (!amounts.every(n => Number.isSafeInteger(n) && n >= 0) || size < 1 || size > 12) {
    throw new Error('身份配置无效');
  }
  return size;
}

export const eightSeats = Object.freeze(Array.from({ length: boardSize(standardEight) }, (_, i) => i + 1));
export const isSeatNumber = (n, size) => Number.isSafeInteger(n) && n > 0 && n <= size;
export const isSeatKey = (key, size) => String(Number(key)) === key && isSeatNumber(Number(key), size);
