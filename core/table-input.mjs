import { eightSeats, isEight, isSeatNumber, isTwelve, isWolf, seatsFor, twelveSeats } from './board.mjs';
import { speechTokens } from './seat-text.mjs';
import { isPublic, readableSpeech, speechPlaceholder } from './visibility.mjs';

// 行列都按发言顺序排列。输入不包含玩家标识、绝对座号或任何人的真实身份。
export const contextShape = Object.freeze({ left: 12, right: 8, buckets: 4096, mentions: 4, features: 10 });

// 只对普通首投、所有在场者均为合法目标的窗口做估计。
export function tableInput(view, size = twelveSeats.length) {
  if (size === eightSeats.length) {
    if (!isEight(view.counts) || isWolf(view.role) || view.sheriffSeat != null) return;
  } else if (size !== twelveSeats.length || !isTwelve(view.counts) ||
      view.sheriffSeat !== null && !view.alive.includes(view.sheriffSeat)) return;
  return primarySpeeches(view);
}

export function primarySpeeches(view) {
  const { day, phase, round, pk, counts, alive, selfSeat, options, events } = view;
  if (!isEight(counts) && !isTwelve(counts) || phase !== 'day' || round !== 1 || pk !== false || view.pkSeats?.length ||
      !Number.isSafeInteger(day) || day < 1 || !alive.includes(selfSeat) ||
      new Set(alive).size !== alive.length || alive.length < 3 || !alive.every(s => seatsFor(counts).includes(s))) return;
  const votes = options.filter(o => o.actionType === 'DAY_VOTE');
  if (votes.length !== 1 || options.length > 2 ||
      options.some(o => o !== votes[0] && (o.actionType !== 'DAY_VOTE_ABSTAIN' || o.targets.length)) ||
      votes[0].targets.length !== alive.length || !alive.every(s => votes[0].targets.includes(s))) return;
  const speeches = events.filter(e => isPublic(e) && e.day === day && e.round === 1 &&
    !e.sheriff && !e.lastWord && !e.afterVote && e.phase !== 'night' &&
    (e.type === 'speech' || e.type === 'missedSpeech'));
  if (speeches.length !== alive.length || !alive.every(s => speeches.some(e => e.seat === s)) ||
      speeches.some(e => e.type === 'speech' && !readableSpeech(e.text))) return;
  const rows = speeches.map(e => ({
    seat: e.seat, text: e.type === 'speech' && !speechPlaceholder(e.text) ? e.text : null,
  }));
  if (rows.some(row => row.seat !== selfSeat && row.text !== null)) return rows;
}

function context(tokens, index, actor, target, live) {
  const { left, right, buckets } = contextShape;
  const ids = [];
  for (let i = index - left; i <= index + right; i++) {
    if (i === index) continue;
    const item = tokens[i];
    // 0 留给边界，1 到 4 分别表示被提及者、发言人、其他在场者和已离场者。
    if (!item) ids.push(0);
    else if (!item.target) ids.push(5 + item.c.codePointAt(0) % (buckets - 5));
    else if (item.target === target) ids.push(1);
    else if (item.target === actor) ids.push(2);
    else ids.push(live.has(item.target) ? 3 : 4);
  }
  return ids;
}

// 离线可用更早的八人发言预训练，在线适用范围由 tableInput 限定。
export function encodeTable(speeches, size = twelveSeats.length) {
  const n = speeches.length;
  const live = new Set(speeches.map(s => s.seat));
  if (n < 2 || n > size || live.size !== n ||
      speeches.some(s => !isSeatNumber(s.seat, size) || s.text !== null && !readableSpeech(s.text))) {
    throw new Error('INVALID_VOTE_TABLE');
  }
  // 训练样本用 null 表示确认缺席。旧样本若仍带整段系统标记，编码必须和线上相同。
  const rows = speeches.map(s => speechPlaceholder(s.text) ? { seat: s.seat, text: null } : s);
  return rows.map(({ seat, text }, i) => {
    const tokens = speechTokens(text ?? '', size);
    const indices = new Map(rows.map(s => [s.seat, []]));
    let total = 0;
    for (const [at, token] of tokens.entries()) {
      if (!live.has(token.target)) continue;
      indices.get(token.target).push(at);
      total++;
    }
    return rows.map(({ seat: target, text: other }, j) => {
      const positions = indices.get(target);
      const count = positions.length;
      // 留下首次和末尾的提及，限制长发言的推理成本。各次出现独立编码。
      const kept = count > contextShape.mentions ? [positions[0], ...positions.slice(1 - contextShape.mentions)] : positions;
      return {
        features: [Number(i === j), i / (n - 1), j / (n - 1), Number(!text), Number(!other),
          Number(count > 0), Math.log1p(count), count / Math.max(1, total),
          count ? positions[0] / tokens.length : 0, count ? (positions.at(-1) + 1) / tokens.length : 0],
        contexts: kept.map(k => context(tokens, k, seat, target, live)),
      };
    });
  });
}
