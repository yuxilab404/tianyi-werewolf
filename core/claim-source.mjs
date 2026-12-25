import { createHash } from 'node:crypto';
import { activeDeclarations } from './claim-likelihood.mjs';
import { boardSize } from './board.mjs';
import { clearDeclaration } from './language.mjs';

// 身份估计按席使用当前声明。同一身份反复确认，只追到这一轮声明首次生效的位置。
export function claimSource(evidence, actor) {
  const role = evidence.claims?.[actor];
  const rows = evidence.statements?.filter(s => s?.actor === actor && s.speaker === actor);
  if (!role || !rows?.length) return;
  const active = activeDeclarations(rows).get(actor);
  if (active?.claimed !== role) return;
  const statement = rows.find(s => s.kind === 'claim' && s.role === role && s.mode === 'direct' &&
    !s.estimate && !s.sheriff && s.eventIndex === active.eventIndex);
  if (!statement) return;
  // 撤掉这一身份的各次确认后，另一个没撤销的身份可能恢复。此时不把清空整席的试算归给它。
  const rest = rows.filter(s => s.kind !== 'claim' || s.role !== role);
  return { statement, exclusive: !activeDeclarations(rest).has(actor) };
}

export function publicSource(table, actor) {
  const origin = claimSource(table, actor);
  if (!origin) return;
  const { eventIndex, role } = origin.statement;
  const i = table.eventIndices.indexOf(eventIndex);
  const event = table.events[i];
  if (!event || event.type !== 'speech' || event.lastWord || event.sheriff || event.seat !== actor ||
      event.phase != null && event.phase !== 'day') return;
  const speeches = table.events.slice(i).filter(e => e.type === 'speech' && e.seat === actor);
  if (!clearDeclaration(speeches, boardSize(table.counts), role)) return;
  return origin;
}

// 复核时两席的公开发言可以换下标，但不能截掉前提、改写同段的其他主张或丢失后来的改口。
export function pairDigest(table, pair) {
  const input = table.events.filter(e => e.type === 'speech' && pair.includes(e.seat))
    .map(e => [e.seat, e.day, e.round, !!e.sheriff, !!e.lastWord, e.text]);
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
