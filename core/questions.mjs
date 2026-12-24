import { boardSize, isTwelve } from './board.mjs';
import { ballotTopics } from './ballot-scope.mjs';
import { speechLines, speechTokens } from './seat-text.mjs';

// 问题只提示本席核对什么，不生成身份、指控、票向或披露许可。
// 引语里的标点不能结束外层的转述。保留原文的 UTF-16 位置，不把整段发言写入审计。
const quotes = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
function* sentences(text, size) {
  const stack = [];
  let part = '', offsets = [], end = 0;
  const lines = speechLines(text);
  for (const token of speechTokens(lines, size)) {
    const { c } = token;
    if (stack.length && stack.at(-1) === c) {
      stack.pop();
      end = token.end;
      continue;
    }
    if (!stack.length && part && (quotes.has(c) || !part.endsWith(':') && lines.slice(end, token.start).includes('\n'))) {
      yield { part, offsets, end };
      part = '';
      offsets = [];
    }
    if (quotes.has(c)) stack.push(quotes.get(c));
    if (stack.length) continue;
    const normalized = token.target ? String(token.target) : c;
    for (let i = 0; i < normalized.length; i++) offsets.push(token.start);
    part += normalized;
    end = token.end;
    if (/[。!?;】]/.test(c)) {
      yield { part, offsets, end };
      part = '';
      offsets = [];
    }
  }
  if (part) yield { part, offsets, end };
}

const lead = /^(?:那么|接下来|最后|还有|那|再|也|现在|另外|然后|但)?我?(?:再|也|想|要|现在)?(?:请问|追问|问问|问一下|问|请|麻烦|希望)$/;
const names = /^((?:[1-9]\d?号?[、和与及跟])*[1-9]\d?号)(.*)$/;
function addressed(text, size) {
  const start = text.search(/\d/);
  if (start < 0 || start && !lead.test(text.slice(0, start))) return;
  const match = text.slice(start).match(names);
  if (!match) return;
  const seats = [...new Set(match[1].match(/\d+/g).map(Number))];
  return { seats: seats.every(n => n <= size) ? seats : [], body: match[2], prompt: start > 0 };
}

const conditional = /如果|假如|假设|要是|除非|只要|倘若|一旦|若|只有|否则|不然|的话/;
const report = /转述|引用|复述|照着|听说|原话|(?:\d号|有人|别人|他|她)(?:刚才|昨天|之前)?(?:问|说(?!说|出|下|一下|清|明)|提到|要求)|(?:没有|没|不|别|并非|不是)(?:要|想)?问(?!(?:这个)?了)/;
const withdrawn = /(?:撤回|收回|取消).*(?:提问|问题|追问)|(?:提问|问题|追问).*(?:撤回|收回|取消|作废)|不问(?:这个)?了|不用(?:回答|回复)了/;
const command = /^(?:你们?|请|麻烦|都|各自?|分别|先|再|也|直接|明确|给我)*(?:说(?!过|了|你)|讲|谈谈|交代|报|亮|给出|解释|回答|表明|告诉|列出)/;
const query = /谁|哪|什么|为啥|凭啥|为何|怎么|是否|是不是|投不投|有没有|还是|吗|呢|\?/;
const basis = /为什么|为啥|为何|凭什么|凭啥|怎么会|理由|原因|依据|根据|证据|哪条信息/;
const suspicion = /怀疑|最疑|更疑|最像狼|更像狼|谁像狼|可疑|狼坑|狼面/;
const checks = /查验|验|金水|查杀/;
const identity = /身份|底牌|预言家|猎人|女巫|守卫|平民|村民|狼人/;
const vote = /投|票|换人|换了目标/;
const predicate = new RegExp([suspicion, checks, identity, vote].map(r => r.source).join('|'));
const roundOne = /首投|初投|第[一1]轮/;
const roundTwo = /复投|二投|重投|第[二2]轮/;

function voteTime(body, day, prompt, ballot) {
  const explicit = body.match(/第(\d+|[一二三四五六七八九十])天/)?.[1];
  const date = explicit ? Number(explicit) || '零一二三四五六七八九十'.indexOf(explicit)
    : /前天|前日/.test(body) ? day - 2 : /昨天|昨日/.test(body) ? day - 1
      : /今天|今日/.test(body) ? day : null;
  const first = roundOne.test(body) || ballot === 'sheriff' && /首轮/.test(body);
  const second = roundTwo.test(body) || ballot === 'sheriff' && /PK/i.test(body);
  const previous = /上(?:一)?轮|上次|刚才|之前/.test(body);
  const changed = /改投|改票|换票|换人|换了目标/.test(body);
  const intent = /打算|会|准备|计划|决定|倾向|想投|要投|投不投/.test(body);
  const cast = /已(?:经)?(?:投|弃票|改票)|实投|投过|(?:投|票).*了|弃了/.test(body);
  const earlier = previous || date !== null && date < day;
  // 白天被追问竞选时，只能核对首日公开的选警票，不能用放逐计划替代。
  if (!earlier && intent) return ballot ? undefined : 'plan';
  if (ballot || earlier || cast || first || second || changed) {
    return { day: date ?? (ballot === 'sheriff' ? 1 : null), round: first === second ? null : first ? 1 : 2,
      both: first && second, previous, changed, ...(ballot && { ballot }) };
  }
  if (date === day || /本轮|这轮|下轮|现在|票向/.test(body) || prompt) return 'plan';
}

// 同一个问题中的子问继承听众，切换人称、条件、引述时停止继承。
function topicsFor(body, request, day, topic, prefix) {
  if (/^(?:不用|不必|别|不要|无需|你们?不用)/.test(body)) return;
  const first = body.search(predicate);
  const subject = body.slice(0, first < 0 ? undefined : first).replace(/告诉我|给我/, '');
  if (/他|她|\d+号|有人|别人|我|听到|听说|你知道|你听见|你说过|你觉得谁是/.test(subject)) return;
  const imperative = command.test(body);
  if (!query.test(body) && !imperative && !request.prompt && !(request.topics.size && basis.test(body))) return;
  const topics = [];
  let timeRef;
  if (suspicion.test(body)) topics.push('suspicion');
  if (/身份|底牌/.test(body) || identity.test(body) && !suspicion.test(body) && !checks.test(body)) topics.push('identity');
  if (checks.test(body) && !/(?:今晚|明晚|准备|打算|计划|想|下次).*验/.test(body)) topics.push('checks');
  if (vote.test(body) || topic && /给谁|给了谁|选谁|选了谁/.test(body)) {
    const time = voteTime(prefix + body, day, imperative || request.mode === 'imperative' || request.prompt,
      topic === 'exile' ? undefined : topic);
    if (time === 'plan') topics.push('plan');
    else if (time) {
      topics.push('ballot', 'history');
      timeRef = time;
    }
  }
  if (basis.test(body) && (topics.length || !vote.test(body))) topics.push('basis');
  if (topics.length) {
    // 被问的人和被讨论的人是两个槽位。保留谓语后的明确席号，不能用另一席的查验作答。
    const about = topics.includes('suspicion') ? [...body.matchAll(/(\d+)号/g)].map(m => +m[1]) : [];
    return { topics, timeRef, imperative, about };
  }
}

function include(request, { topics, timeRef, imperative, about }, start, end) {
  const prior = request.timeRef;
  // 同日的首投和复投合并核对。切换日期时开新条目，避免把两天的票拼成一次改票。
  if (prior && timeRef && (prior.ballot !== timeRef.ballot ||
      prior.day != null && timeRef.day != null && prior.day !== timeRef.day)) {
    request = { ...request, topics: new Set(), timeRef, span: { start, end }, about: undefined };
  } else if (prior && timeRef) {
    prior.day ??= timeRef.day;
    prior.changed ||= timeRef.changed;
    prior.both ||= timeRef.both || Boolean(prior.round && timeRef.round && prior.round !== timeRef.round);
    prior.round = prior.both ? null : prior.round ?? timeRef.round;
  } else if (timeRef) request.timeRef = timeRef;
  if (imperative) request.mode = 'imperative';
  if (about.length) request.about = [...new Set([...(request.about ?? []), ...about])];
  for (const topic of topics) request.topics.add(topic);
  request.span.end = end;
  return request;
}

function withdraw(clause, actor, pending) {
  if (!withdrawn.test(clause) || /他|她|有人|别人|(?:没|没有|不)(?:撤回|收回|取消)|[?吗]/.test(clause)) return;
  const target = clause.match(/(?:对|向|问)(\d+)号/)?.[1];
  const last = pending.findLastIndex(q => q.actor === actor && (!target || q.addressees.includes(+target)));
  if (last >= 0) pending.splice(last, 1);
  return true;
}

function collect(event, eventIndex, size, view, pending) {
  const actor = event.seat;
  let current;
  const separate = isTwelve(view.counts);
  for (const { part, offsets, end } of sentences(event.text, size)) {
    // “3号、5号”和“3、5号”中的分隔符与子问之间的逗号不同。
    const list = part.replace(/(?<=\d号?),(?=\d+号,?(?:你们|分别|各自|两位))/g, '、');
    let offset = 0;
    const clauses = list.split(/[,:]|、(?!\d)/);
    const scopes = separate ? ballotTopics(clauses) : [];
    let prefix = '';
    for (const [i, clause] of clauses.entries()) {
      const start = offsets[offset];
      offset += clause.length + 1;
      const stop = offsets[offset - 1] ?? end;
      // 条件和转述从引导词起生效，不能抹掉前面独立提出的问题。
      if (conditional.test(clause) || report.test(clause)) {
        current = undefined;
        break;
      }
      if (withdraw(clause, actor, pending)) {
        current = undefined;
        continue;
      }
      const address = addressed(clause, size);
      if (address) {
        if (current) prefix = '';
        current = undefined;
        if (!address.seats.length) continue;
        current = { actor, eventIndex, addressees: address.seats, topics: new Set(), mode: 'direct',
          span: { start, end: stop }, prompt: address.prompt };
      }
      const body = address?.body ?? clause;
      if (!body) continue;
      // “警选首投呢？复投呢？”沿用同一票种。下一问重新指定日期或计划时独立判断。
      const follow = !address && (roundOne.test(body) || roundTwo.test(body) || /首轮|改票|换人/.test(body));
      const topic = scopes[i] ?? (follow ? current?.timeRef?.ballot : undefined);
      const item = current && topicsFor(body, current, view.day, topic, prefix);
      if (!item) {
        if (topic && !query.test(body)) prefix += body;
        continue;
      }
      prefix = '';
      current = include(current, item, start, stop);
      if (pending.at(-1) !== current) pending.push(current);
    }
    if (!part.endsWith('?')) current = undefined;
  }
}

// 同一紧急程度先答单独点名，再答最近一次。分值只决定答复顺序。
function question(request, view, evidence) {
  const { actor, eventIndex, span, mode, addressees } = request;
  const topics = [...request.topics];
  const timeRef = request.timeRef ?? { day: null, round: null };
  const day = timeRef.day ?? (timeRef.previous ? (view.round === 2 ? view.day : view.day - 1) : null);
  const ballots = timeRef.ballot === 'sheriff' ? evidence.sheriffBallots ?? [] :
    timeRef.ballot === 'unknown' ? [] : evidence.ballots;
  const ballot = topics.includes('ballot') && !timeRef.both && ballots.findLast(b => b.actor === view.selfSeat &&
    (day === null || b.day === day) && (timeRef.round === null || b.round === timeRef.round));
  const urgency = topics.includes('ballot') ? 3 : topics.some(t => t === 'plan' || t === 'suspicion') ? 2 : 1;
  const priority = urgency * 2 + Number(addressees.length === 1);
  return { id: 'q-' + eventIndex + '-' + span.start, actor, kind: 'address', eventIndex, span, mode,
    addressees, topics, topic: topics[0], timeRef, ...(request.about && { about: request.about }),
    ...(ballot && { ballot }), priority };
}

export function questionsFor(view, evidence) {
  const size = boardSize(view.counts);
  const pending = [];
  for (const [index, event] of evidence.events.entries()) {
    if (event.type !== 'speech' || event.sheriff || event.day !== view.day ||
        event.round != null && view.round != null && event.round !== view.round) continue;
    if (event.seat === view.selfSeat) pending.length = 0;
    else collect(event, evidence.eventIndices[index], size, view, pending);
  }
  // 撤回“刚才的问题”要按该发言者实际提问的次序处理，再取本席需答的部分。
  return pending.filter(q => q.addressees.includes(view.selfSeat)).map(q => question(q, view, evidence))
    .sort((a, b) => b.priority - a.priority || b.eventIndex - a.eventIndex);
}
