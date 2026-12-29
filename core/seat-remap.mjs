import { eightSeats, isSeatNumber, twelveSeats } from './board.mjs';
import { speechTokens } from './seat-text.mjs';

const slots = eightSeats.length;

// 把原句里的席号换成八人范围内的临时席号，并记下每一段在原文中的位置。
function rewrite(text, tokens, alias) {
  const parts = [];
  let out = '';
  let at = 0;
  const push = (piece, start, end) => {
    if (piece) parts.push({ from: out.length, to: out.length + piece.length, start, end, same: piece.length === end - start });
    out += piece;
  };
  for (const { target, start, end } of tokens) {
    push(text.slice(at, start), at, start);
    // 本轮放不下的席位写成代词，不能冒充某个临时席号。
    push(alias.has(target) ? String(alias.get(target)) : '某', start, end);
    at = end;
  }
  push(text.slice(at), at, text.length);
  const locate = (i, edge) => {
    const part = parts.find(p => edge === 'end' ? i > p.from && i <= p.to : i >= p.from && i < p.to);
    if (part.same) return part.start + i - part.from;
    return part[edge];
  };
  return { text: out, restore: ([a, b]) => [locate(a, 'start'), locate(b, 'end')] };
}

// 每轮保留发言者，其余席位按出现顺序分组。席号本身不带身份含义，换号不改变句子关系。
function groups(tokens, seat) {
  const others = [...new Set(tokens.map(t => t.target))].filter(t => t !== seat);
  const result = [];
  for (let i = 0; i < others.length || !i; i += slots - 1) result.push(others.slice(i, i + slots - 1));
  return result;
}

// 八人局没有守卫。原文提到守卫时，借猎人的自称句式把整段再听一遍，看是不是本人在报身份。
// 只听单句会丢掉“我是几号”这类上文，漏掉更多守卫。
function guardClaim(classify, speech) {
  if (!speech.text.includes('守卫')) return;
  const text = speech.text.replaceAll('猎人', '好人').replaceAll('守卫', '猎人');
  return classify({ ...speech, text }).find(m => m.kind === 'HUNTER');
}

// 用八人发言模型听十二人发言。输出沿用原席号和原文区间，交给同一套观察层核对。
export function remapSeats(classify) {
  if (typeof classify !== 'function' || classify.boardSize !== slots) throw new Error('INVALID_TWELVE_MODEL');
  const listen = ({ text, seat, lastWord }) => {
    if (!isSeatNumber(seat, twelveSeats.length)) throw new Error('INVALID_SPEECH');
    const tokens = speechTokens(text, twelveSeats.length).filter(t => t.target);
    const found = [];
    for (const [pass, others] of groups(tokens, seat).entries()) {
      const order = [seat, ...others].sort((a, b) => a - b);
      const alias = new Map(order.map((s, i) => [s, i + 1]));
      const { text: local, restore } = rewrite(text, tokens, alias);
      const back = n => order[n - 1];
      const speech = { text: local, seat: alias.get(seat), lastWord };
      const known = m => !m.target || m.target <= order.length;
      for (const m of classify(speech).filter(known)) {
        if (pass && (!m.target || back(m.target) === seat)) continue;
        const { owner, owners, ...rest } = m;
        const sources = owners?.filter(([a]) => a <= order.length).map(([a, b]) => [back(a), back(b)]);
        found.push({ ...rest, target: m.target && back(m.target), anchor: restore(m.anchor),
          ...(owner != null && owner <= order.length && { owner: back(owner) }), ...(sources && { owners: sources }) });
      }
      if (pass) continue;
      const guard = guardClaim(classify, speech);
      if (guard) found.push({ ...guard, kind: 'GUARD', anchor: restore(guard.anchor) });
    }
    return found;
  };
  return Object.assign(listen, { boardSize: twelveSeats.length });
}
