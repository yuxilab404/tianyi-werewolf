// 这层只撤销公开引用资格。估值、预测和原始语义审计都继续使用原表。
// 无法判清收回的是哪一次表态时，同一发言人重新明确表态前不据此亮身份或指控。
const revision = /撤回|收回|作废|取消|更正|改口|说错|口误|反话|玩笑|才怪|排除/u;
export const revises = text => revision.test(text.replace(/\s/gu, ''));

export function citationTable(table) {
  const revisions = new Map();
  for (const [i, event] of table.events.entries()) {
    if (event.type === 'speech' && revises(event.text)) revisions.set(event.seat, table.eventIndices?.[i] ?? i);
  }
  if (!revisions.size) return table;
  const current = (actor, index) => !revisions.has(actor) || index > revisions.get(actor);
  const signals = (table.signals ?? []).filter(s => current(s.actor, s.eventIndex));
  const claims = { ...table.claims };
  for (const [actor, cutoff] of revisions) {
    if (!table.statements?.some(s => s.actor === actor && s.actor === s.speaker &&
        s.kind === 'claim' && s.role === claims[actor] && s.mode === 'direct' && s.eventIndex > cutoff)) {
      delete claims[actor];
    }
  }
  return { ...table, signals, claims };
}
