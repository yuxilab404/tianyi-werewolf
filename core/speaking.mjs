// 旧回放和合成视图也会直接进入核心。顺位只能用于本轮普通发言。
export function confirmedSpeaking(view) {
  const { speaking, day, phase, round, pk, selfSeat, alive, options, events } = view;
  if (!speaking || phase !== 'day' || round !== 1 || pk || !options?.some(o => o.actionType === 'DAY_SPEAK')) return;
  const { order, spoken, pending, complete, source, channel } = speaking;
  if (complete !== true || source !== 'board' || channel !== 'day' ||
      speaking.day !== day || speaking.round !== round) return;
  if (![order, spoken, pending, alive, events].every(Array.isArray) || pending[0] !== selfSeat) return;
  const partition = [...spoken, ...pending];
  if (order.length !== alive.length || new Set(order).size !== alive.length ||
      order.length !== partition.length || partition.some((seat, i) => seat !== order[i] || !alive.includes(seat))) return;

  // 系统未发言也结束该席的发言机会，只影响顺位，不生成任何表态。
  const current = events.filter(e => (e.type === 'speech' || e.type === 'missedSpeech') &&
    e.day === day && !e.lastWord && !e.sheriff);
  if (current.length !== spoken.length || current.some((e, i) => e.round !== round || e.seat !== spoken[i])) return;
  return { day, round, channel, order: [...order], spoken: [...spoken], pending: [...pending], source, complete };
}
