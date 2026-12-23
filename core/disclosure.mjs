import { boardSize, isSeatNumber } from './board.mjs';
// 限定披露的窗口和用途，只投影获选的一次结果，不把查验记录交给渲染器。
export function selectReport({ day, role, selfSeat, alive, counts }, { actionType, defense }, checks) {
  if (role !== 'SEER' || !['DAY_SPEAK', 'LAST_WORD'].includes(actionType)) return;
  const size = boardSize(counts);
  const visible = checks.filter(c => Number.isSafeInteger(c.day) && c.day > 0 && c.day <= day &&
    isSeatNumber(c.seat, size) && c.seat !== selfSeat &&
    typeof c.wolf === 'boolean');
  if (!visible.length) return;
  const hit = visible.findLast(c => c.wolf && alive.includes(c.seat));
  if (!hit && !defense && actionType !== 'LAST_WORD' && alive.length > 4 &&
      new Set(visible.map(c => c.seat)).size < 2) return;
  const { seat, day: night, wolf } = hit ?? visible.findLast(c => alive.includes(c.seat)) ?? visible.at(-1);
  if (visible.some(c => c.seat === seat && c.wolf !== wolf)) throw new Error('查验结果冲突');
  return { seat, day: night, wolf };
}
