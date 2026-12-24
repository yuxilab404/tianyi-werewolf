import { boardSize } from './board.mjs';
import { speechLines, speechTokens } from './seat-text.mjs';
import { confirmedSpeaking } from './speaking.mjs';
import { revises } from './citations.mjs';

const pairs = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
const join = tokens => tokens.map(t => t.c).join('');

// 引述中的句号不能让后半段变成本人发言。保留引语占位，避免把引号两边拼成新的主张。
function sentences(text, size) {
  const lines = speechLines(text);
  const stack = [], parts = [];
  let part = [];
  const finish = mark => {
    if (part.length) parts.push({ tokens: part, body: join(part), mark });
    part = [];
  };
  for (const token of speechTokens(lines, size)) {
    const { c } = token;
    if (stack.at(-1) === c) {
      stack.pop();
      continue;
    }
    if (pairs.has(c)) {
      if (!stack.length) part.push(token);
      stack.push(pairs.get(c));
    }
    if (stack.length) continue;
    if (/[”’」』]/u.test(c)) return [];
    if (part.length && !/[:,]/u.test(part.at(-1).c) && lines.slice(part.at(-1).end, token.start).includes('\n')) finish();
    if (/[。!?;]/u.test(c)) finish(c);
    else part.push(token);
  }
  if (stack.length) return [];
  finish();
  return parts;
}

// 封闭语法只匹配本人主句；附带理由、条件票不会扩张主张和引用范围。
const lead = /^(?<intro>(?:【当前判断】)?)(?:我(?:先|目前|暂时)?怀疑|我的怀疑(?:先|暂时)?放在|我(?:先|暂时)?把(?:怀疑|疑点)放在)$/u;
const condition = /假如|假设|如果|若|要是|一旦|倘若|只要|只有|除非|否则|不然|的话/u;
// 条件只修饰后续投法时，怀疑主句可独立核验。若条件还影响怀疑本身，放弃整条引用。
const conditionalVote = /^(?:若|如果|假如|要是|一旦|倘若|只要|只有)[^。!?]+?我(?:才|再|就|会)(?!.*(?:疑|判断|认为|认定|列为|算作))[^,。!?]*(?:投|票|出)[^,。!?]*$/u;
const reported = /(?:转述|引用|原话|照着念|照着说|假设|举例|以下是|下面是)(?!.*[“‘「『"'])|(?:他|她|有人|别人|\d+号)(?:说|表示|提到)(?:的|过)?[:]?$/u;
const withdrawn = /撤回|收回|作废|改口|说错了|才怪|(?:不再|没再|不|没有|并非|不是|别)(?:真的?|在|要|说我)?怀疑|(?:改为|换成|改成)怀疑|取消.*怀疑/u;
const reframed = /(?:只是|仅是|是在|并非|不是)(?:复述|假设|举例|我说的|我的(?:判断|观点|意思|看法))|(?:刚才|上面|之前|这句|前面).*(?:反话|玩笑|比方|例子|口误)/u;

function validTail(tail, count) {
  if (!tail) return true;
  if (!/^[:,](?:因为|理由|依据|他们|她们|这?两人|这几人|这两位|不是说|不是因为|若|如果|假如|要是|一旦|倘若|只要|只有)/u.test(tail) ||
      count !== 2 && /两人|两位/u.test(tail)) return false;
  const at = tail.search(condition);
  return at < 0 || /[:,]/u.test(tail[at - 1]) && conditionalVote.test(tail.slice(at));
}

function parseClaim({ tokens, mark }) {
  if (mark === '?') return;
  let i = tokens.findIndex(t => t.target);
  if (i <= 0) return;
  const match = lead.exec(join(tokens.slice(0, i)));
  if (!match) return;
  const start = tokens[match.groups.intro.length].start;
  const targets = [];
  while (tokens[i]?.target) {
    targets.push(tokens[i++].target);
    const numbered = tokens[i]?.c === '号';
    if (numbered) i++;
    if (['、', ',', '和', '跟', '与'].includes(tokens[i]?.c) && tokens[i + 1]?.target) {
      i++;
      continue;
    }
    if (!numbered) return;
    break;
  }
  if (targets.length < 2 || new Set(targets).size !== targets.length) return;
  if (!validTail(join(tokens.slice(i)), targets.length)) return;
  return { targets, span: { start, end: tokens[i - 1].end } };
}

function parse(text, size) {
  const parts = sentences(text, size);
  if (parts.some(p => revises(p.body) || withdrawn.test(p.body) || reported.test(p.body) || reframed.test(p.body))) return;
  let claim;
  for (const [index, part] of parts.entries()) {
    const found = parseClaim(part);
    if (!found) continue;
    const previous = parts[index - 1]?.body ?? '';
    const next = parts[index + 1]?.body ?? '';
    if (claim || condition.test(previous) && !conditionalVote.test(previous) ||
        condition.test(next) && !conditionalVote.test(next)) return;
    claim = found;
  }
  return claim;
}

// 时间关系只取自已核对顺位和当前窗口的真实发言。发言人自称“还没说”不能证明先后。
export function earlyPressure(view, actor, evidence, sources = {}) {
  const speaking = confirmedSpeaking(view);
  if (!speaking || !speaking.spoken.includes(actor) || typeof sources.supports !== 'function') return;
  const { order, day, round } = speaking;
  const index = evidence.events.findIndex(e => e.type === 'speech' && !e.sheriff && !e.lastWord && e.day === day &&
    e.round === round && e.seat === actor);
  const eventIndex = evidence.eventIndices?.[index];
  if (!Number.isInteger(eventIndex) || eventIndex < 0) return;
  const statement = parse(evidence.events[index].text, boardSize(view.counts));
  if (!statement || statement.targets.some(seat => order.indexOf(seat) <= order.indexOf(actor))) return;
  if (!statement.targets.every(seat => sources.supports(eventIndex, 'suspect', seat) === true)) return;
  return { actor, day, round, eventIndex, ...statement };
}
