// 独立离线选择器。表态、实投、假设、模拟结果分离；只有 plan.fields 可送达。
import { appealFor } from '../core/appeal.mjs';
import { isTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable, visibleEvents } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';
import { confirmedSpeaking } from '../core/speaking.mjs';
import { appealContext, approveRequests, compareSpeechActions } from '../core/appeal-action.mjs';

// 只有普通发言且官方顺位与完整前缀相符，才识别误接的后置发言。
// 保留源下标。不能以未验证的 pending 过滤前缀后，再用过滤后的记录证明顺位。
function speechPrefix(input) {
  const { day, speaking, events } = input;
  if (!Array.isArray(speaking?.spoken)) return events;
  const { visible, indices } = visibleEvents(input);
  let count = 0;
  const next = visible.findIndex(e => e.day === day && !e.lastWord && !e.sheriff &&
    (e.type === 'speech' || e.type === 'missedSpeech') && ++count > speaking.spoken.length);
  if (next < 0) return events;
  const order = confirmedSpeaking({ ...input, events: visible.slice(0, next) });
  const extra = visible[next];
  // 旧普通发言可能无轮次。已说过的人又有一条记录时，无法证明是后文，
  // 继续保留原记录，并交 confirmedSpeaking 降为未知顺位。
  return order?.pending.includes(extra.seat) && (extra.round ?? 1) === order.round
    ? events.slice(0, indices[next]) : events;
}

// 本席身份、私有记录、prior、其他席位事件流与结算标签均不在输入投影内。
// 调用者提供决策时的前缀。已知顺位时再隔离误拼到末尾的本轮后置发言。
function frame(view, plan) {
  const { day, selfSeat: self, counts, phase, round, pk, pkSeats, sheriffSeat, alive, options, speaking } = view;
  if (plan.actionType !== 'DAY_SPEAK' || plan.self !== self || phase !== 'day' || round !== (pk ? 2 : 1) ||
      !alive.includes(self) || !options.some(o => o.actionType === 'DAY_SPEAK') ||
      !Number.isSafeInteger(day) || day < 1) throw new Error('需要同一窗口的日间发言计划');
  const targets = pk ? pkSeats : alive;
  const seats = seatsFor(counts);
  if ((isTwelve(counts) ? sheriffSeat !== null && !alive.includes(sheriffSeat) : sheriffSeat != null) ||
      !targets || targets.length < 2 || new Set(targets).size !== targets.length ||
      !targets.every(s => alive.includes(s)) || !alive.every(s => seats.includes(s)) ||
      new Set(alive).size !== alive.length || pk && (!plan.defense || !targets.includes(self) ||
        targets.length === alive.length) || options.some(o => o.actionType.startsWith('DAY_VOTE'))) return;
  const input = { day, selfSeat: self, counts, phase, round, pk, pkSeats, sheriffSeat, alive, options, speaking,
    events: view.events };
  input.events = speechPrefix(input);
  const table = citationTable(readTable(input), counts);
  const order = confirmedSpeaking({ ...input, events: table.events });
  const questions = questionsFor(input, table);
  // 复用公开归属与撤回判据，暂不传目标，避免把原策略挑好的临界组当成唯一听众。
  const { listeners } = appealFor({ ...input, speaking: order },
    { actionType: plan.actionType, self, defense: pk, questions }, table);
  if (!listeners) return;
  return appealContext(input, plan, table, order, questions, listeners);
}

export function reviewAppeals(view, approved) {
  return approveRequests(frame(view, approved), approved);
}

export function planSpeechAction(view, approved, options = {}) {
  return compareSpeechActions(frame(view, approved), approved, view.limits.speech, options);
}
