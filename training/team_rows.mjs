import { boardSize, isWolf, seatsFor } from '../core/board.mjs';
import { readWindow } from '../core/engine.mjs';
import { speechInputs } from '../core/speech-evidence.mjs';
import { infer } from '../core/worlds.mjs';

const bit = seat => 1 << (seat - 1);
const mask = seats => seats.reduce((bits, seat) => bits | bit(seat), 0);

// 不接收结算信息。词元只来自运行时评分器能读到的原文。
export function teamWindow(input, tokenize, classify) {
  return project(input, tokenize, classify, new Map());
}

function project(input, tokenize, classify, originals) {
  const { view, table } = readWindow(input, classify);
  const speech = speechInputs(view, table.eventIndices);
  if (!speech) return;
  const { phaseConflict, teamWeights } = infer(view, table, view.privateInfo.checks, true, undefined, undefined,
    { collectTeams: true });
  if (phaseConflict || teamWeights.size < 2) return;
  const total = [...teamWeights.values()].reduce((a, b) => a + b, 0);
  const teams = [];
  for (const [bits, weight] of teamWeights) {
    if (!(weight > 0) || !Number.isFinite(total)) throw new Error('狼队权重无效');
    teams.push([bits, Math.log(weight / total)]);
  }
  const occurrences = new Map();
  const lines = speech.sources.map(({ eventIndex, seat }, i) => {
    const event = input.events[eventIndex];
    // 历史战报有时把同一人的多段警上发言放在同一轮，按原公开顺序区分。
    const slot = [event.day, seat, event.round ?? 1, !!event.sheriff, !!event.lastWord];
    const key = slot.join('/');
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    slot.push(occurrence);
    // 数字归一和截断会让不同原文产生相同词元。原文仅在本次整局转换期间用于核对。
    const identity = slot.join('/');
    const text = speech.inputs[i];
    if (!originals.has(identity)) originals.set(identity, { text, words: tokenize(text) });
    const original = originals.get(identity);
    if (original.text !== text) throw new Error('公开发言窗口原文冲突');
    return { seat, slot, words: original.words };
  }).sort((a, b) => a.seat - b.seat);
  return { size: boardSize(view.counts), day: view.day, actor: view.selfSeat, live: mask(view.alive), lines, teams };
}

// 先按本席视图计算全部先验，再核对结算身份。每段话在整局中只编码到输出一次。
export function teamGame({ group, startedAt, views, roles }, tokenize, classify) {
  if (typeof group !== 'string' || !group || group.trim() !== group || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
      !Array.isArray(views) || !views.length) throw new Error('整局元数据无效');
  const { counts } = views[0];
  const seats = seatsFor(counts);
  const originals = new Map();
  const windows = views.map(view => project(view, tokenize, classify, originals));
  if (!roles || Object.keys(roles).length !== seats.length ||
      Object.entries(counts).some(([role, n]) => seats.filter(s => roles[s] === role).length !== n) ||
      views.some(v => seatsFor(v.counts) !== seats || roles[v.selfSeat] !== v.role)) {
    throw new Error('结算身份与本席视图冲突');
  }
  const gold = mask(seats.filter(s => isWolf(roles[s])));
  const slots = new Map(), days = new Map();
  const tokens = [], labels = [];
  for (const row of windows) {
    if (!row) continue;
    const { day, live, actor, lines, teams } = row;
    if (!teams.some(([m]) => m === gold)) throw new Error('真实狼队不在先验中');
    if (!days.has(day)) days.set(day, [live, []]);
    const [previous, views] = days.get(day);
    if (live !== previous || views.some(([s]) => s === actor)) throw new Error('同日席位重复或冲突');
    const source = seats.map(() => []);
    for (const { seat, slot, words } of lines) {
      const key = slot.join('/');
      if (!slots.has(key)) {
        slots.set(key, tokens.length);
        tokens.push(words);
        labels.push(Number(isWolf(roles[seat])));
      }
      const index = slots.get(key);
      if (source[seat - 1].includes(index)) throw new Error('公开发言窗口重复');
      source[seat - 1].push(index);
    }
    views.push([actor, source, teams]);
  }
  if (!days.size) return;
  const ordered = [...days.keys()].sort((a, b) => a - b).map(day => days.get(day));
  return { group, startedAt, example: [seats.length, tokens, labels, gold, ordered] };
}
