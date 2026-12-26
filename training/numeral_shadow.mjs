// 只在离线对照中使用。保留 core 处理数字边界、全角、越界和原句位置的规则。
import { speechTokens } from '../core/seat-text.mjs';

const words = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const timeUnits = new Set('天日夜晚轮局次分秒时刻回');
const measures = new Set('个张句段条次种分钟秒成倍枚瓶把');
const totals = new Set('人狼神民位票');
const countVerbs = ['有', '得', '获', '剩', '存', '活', '差', '共', '共计', '至少', '最多', '还需', '收到'];
const seatVerbs = ['投', '投给', '验', '验了', '查', '查了', '出', '票给', '怀疑', '信', '保'];

// 单位有时也是谓语或身份。无证据时沿用原来对裸数的判断。
function isQuantity(before, after) {
  if (after.startsWith('号')) return false;
  if (before.endsWith('第') || /(?:^|[^A-Za-z])[DN]$/iu.test(before)) return true;
  const unit = after[0];
  if (timeUnits.has(unit) || measures.has(unit)) return true;
  if (!totals.has(unit)) return false;
  if (countVerbs.some(word => before.endsWith(word))) return true;
  if (seatVerbs.some(word => before.endsWith(word))) return false;
  if (unit === '票') return !/^票(?:投|给|归|向|型|走)/u.test(after);
  if (unit === '人') return !after.startsWith('人设');
  return /^(?:狼|神|民)(?:$|[，,。；;]|局|在|剩|中)/u.test(after);
}

export function numeralShadow(text, size) {
  // 数量用原有的中文数词表达。只改投影副本，禁止拿投影去定位、展示或生成原话。
  const tokens = speechTokens(text, size);
  let from = 0;
  const result = [];
  for (const [i, token] of tokens.entries()) {
    if (!token.target || !/^[0-9]+$/u.test(token.c)) continue;
    const left = tokens.slice(Math.max(0, i - 5), i).map(t => t.c).join('');
    const right = tokens.slice(i + 1, i + 6).map(t => t.c).join('');
    const compound = /\d[.:]$/u.test(left) || /^[.:]\d/u.test(right) || right.startsWith('%');
    if (!compound && !isQuantity(left, right)) continue;
    result.push(text.slice(from, token.start), words[token.target]);
    from = token.end;
  }
  return result.length ? result.join('') + text.slice(from) : text;
}
