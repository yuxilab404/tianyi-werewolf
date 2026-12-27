import { isWolf, seatsFor } from './board.mjs';
import { primarySpeeches } from './table-input.mjs';
import { isPublic, readableSpeech, speechPlaceholder } from './visibility.mjs';

// 模型只见其他人的文本。剔除放逐投票后的遗言，保留竞选和晨间遗言。
export function speechInputs(view, indices) {
  if (isWolf(view.role) || !primarySpeeches(view)) return;
  const seats = seatsFor(view.counts);
  const spoken = new Set();
  const voted = new Set();
  const inputs = [];
  const sources = [];
  for (const [i, e] of view.events.entries()) {
    if (!isPublic(e) || !Number.isSafeInteger(e.day) || e.day < 1 || e.day > view.day) continue;
    if (!e.sheriff && (['vote', 'missedVote'].includes(e.type) || e.type === 'death' && e.cause === 'exile')) {
      voted.add(e.day);
    }
    if (!seats.includes(e.seat) || e.round !== 1 && (!e.lastWord || e.round !== undefined) ||
        e.afterVote || voted.has(e.day) ||
        !['speech', 'missedSpeech'].includes(e.type)) continue;
    // 遗言的 phase 表示出局时段。旧记录没有这一字段时再参考公开顺序。
    if (e.lastWord ? e.phase === 'day' || !e.phase && spoken.has(e.day) : e.phase === 'night') continue;
    if (!e.lastWord && !e.sheriff) spoken.add(e.day);
    if (e.seat === view.selfSeat || e.type !== 'speech' || !readableSpeech(e.text) || speechPlaceholder(e.text)) continue;
    inputs.push(e.text);
    sources.push({ seat: e.seat, eventIndex: indices[i] });
  }
  if (inputs.length) return { inputs, sources };
}

export function speechEvidence(view, indices, score) {
  const prepared = speechInputs(view, indices);
  if (!prepared) return;
  const { inputs, sources } = prepared;
  const values = score(inputs);
  if (!Array.isArray(values) || values.length !== sources.length) throw new Error('INVALID_SPEECH_SCORES');
  const evidence = {};
  for (const [i, { seat, eventIndex }] of sources.entries()) {
    const value = values[i];
    if (!Number.isFinite(value) || Math.abs(value) > 32) throw new Error('INVALID_SPEECH_SCORES');
    const row = evidence[seat] ??= { events: [], logRatio: 0 };
    row.events.push(eventIndex);
    row.logRatio += value;
  }
  // 仿射校准与求均值可交换。长篇多次发言不能反复叠加同一人的信号。
  for (const row of Object.values(evidence)) row.logRatio /= row.events.length;
  return evidence;
}
