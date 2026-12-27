// 只做离线压力测试。训练时 null 代表没有公开发言，这里也用它遮住未到的发言。
// 正序与逆序只是两份假设，不把未到的发言席次作为已知信息。
import { isPublic, readableSpeech, speechPlaceholder } from '../core/visibility.mjs';

export function listenerPrefix({ day, alive, actor, spoken }, estimate) {
  if (!Number.isSafeInteger(day) || day < 1 || !Array.isArray(alive) ||
      alive.length < 3 || new Set(alive).size !== alive.length ||
      !alive.every(s => Number.isSafeInteger(s) && s >= 1 && s <= estimate.boardSize) ||
      !alive.includes(actor) || !Array.isArray(spoken)) throw new Error('发言窗口不完整');
  const seen = new Set();
  const rows = spoken.map(e => {
    if (!isPublic(e) || e.day !== day || e.round !== 1 || e.phase === 'night' || e.sheriff ||
        e.lastWord || e.afterVote || !alive.includes(e.seat) || seen.has(e.seat) || e.seat === actor ||
        !(e.type === 'missedSpeech' || e.type === 'speech' && readableSpeech(e.text))) {
      throw new Error('只接受本席开口前同轮的普通公开发言');
    }
    seen.add(e.seat);
    return { seat: e.seat, text: e.type === 'missedSpeech' || speechPlaceholder(e.text) ? null : e.text };
  });
  // 调用者负责提供可信前缀。这里不能仅凭一段文本验证它在发言时已经出现。
  if (!rows.some(r => r.text != null)) return [];
  const pending = alive.filter(s => s !== actor && !seen.has(s)).sort((a, b) => a - b);
  const predict = tail => estimate([...rows, ...[actor, ...tail].map(seat => ({ seat, text: null }))]);
  const a = predict(pending);
  const b = pending.length > 1 ? predict(pending.toReversed()) : a;
  return rows.filter(r => r.text !== null).map(({ seat }) => {
    const distributions = [a, b].map(table => alive.map(s => table[seat]?.[s]));
    for (const p of distributions) {
      if (p.some(x => !Number.isFinite(x) || x < 0 || x > 1) ||
          Math.abs(p.reduce((x, y) => x + y, 0) - 1) > 1e-6) throw new Error('条件票向分布无效');
    }
    const targets = Object.fromEntries(alive.map(s => [s, (a[seat][s] + b[seat][s]) / 2]));
    return { seat, targets, maxOrderGap: Math.max(...alive.map(s => Math.abs(a[seat][s] - b[seat][s]))) };
  });
}
