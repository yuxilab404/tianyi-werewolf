import { boardSize, isSeatKey, isSeatNumber, isTwelve } from './board.mjs';
import { ballotCues, ballotQualifier, ballotTopic, historyTopic } from './ballot-scope.mjs';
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

const lead = /^(?:那么|接下来|最后|还有|那|再|也|现在|另外|然后|但)?我?(?:再|也|现在|就)?(?:想|要)?(?:来?(?:请问|追问|问问|问)(?:你们?)?(?:一下|一句)?|请|麻烦|希望)$/;
const group = /^((?:[1-9]\d?号?[、和与及跟])+[1-9]\d?号?)(?=请|麻烦|你们|分别|各自|明确|交代|回答|说说)(.*)$/;
const names = /^((?:[1-9]\d?号?[、和与及跟])*[1-9]\d?号)(.*)$/;
function addressed(text, size) {
  const start = text.search(/\d/);
  if (start < 0) return;
  const before = text.slice(0, start);
  const prompt = lead.test(before);
  const positional = /^(?:后置位|末置位)$/.test(before);
  if (start && !prompt && !positional) return;
  const rest = text.slice(start);
  // 裸号只在明确的呼叫结构里组成听众，不能把句中的普通列举或比较对象当点名。
  const named = rest.match(group);
  const match = named && (prompt || /^(?:请|麻烦|你们)/.test(named[2])) ? named :
    rest.match(names);
  if (!match || positional && !/^(?:请|麻烦|你们)/.test(match[2]) || /^[、和与及跟]\d/.test(match[2])) return;
  const seats = [...new Set(match[1].match(/\d+/g).map(Number))];
  return { seats: seats.every(n => n <= size) ? seats : [], body: match[2], prompt };
}

const conditional = /如果|假如|假设|要是|除非|只要|倘若|一旦|若|只有|否则|不然|的话/;
const report = /转述|引用|复述|照着|听说|原话|(?:\d号|有人|别人|他|她)(?:刚才|刚刚|昨天|之前)?(?:曾|在|正在)?(?:追问|提问|问|说(?!说|出|下|一下|清|明)|表示|提到|要求)|(?:没有|没|不|别|并非|不是)(?:要|想)?问(?!(?:这个)?了)/;
const withdrawn = /(?:撤回|收回|取消).*(?:提问|问题|追问)|(?:提问|问题|追问).*(?:撤回|收回|取消|作废)|不问(?:这个)?了|不用再?(?:回答|回复)了/;
const command = /^(?:你们?|请|麻烦|都|各自?|分别|先|再|也|直接|明确|给我)*(?:(?:请|麻烦)说|说说|说明|说(?!过|了|你)|讲|谈谈|交代|答(?=为何|为什么|为啥)|报|亮|给出|解释|回答|表明|告诉|列出)/;
const decline = /(?:(?<!分)别|不(?:用|要|必|许|需要)|无需)(?:再|先|急着|跟我)*(?:说|讲|报|答|回答|解释|交代|告诉|回复)/;
const query = /谁|哪|什么|为啥|凭啥|为何|怎么|是否|是不是|投不投|有没有|还是|吗|呢|\?/;
const basis = /为什么|为啥|为何|凭什么|凭啥|怎么会|理由|原因|依据|根据|证据|哪条信息/;
const suspicion = /怀疑|最疑|更疑|最像狼|更像狼|谁像狼|可疑|狼坑|狼面/;
const checks = /查验|验|金水|查杀/;
const specificRole = /预言家|猎人|女巫|守卫|平民|村民|白狼王/;
const identity = new RegExp('身份|底牌|狼人|' + specificRole.source);
const vote = /投|票|换人|换了目标/;
const predicate = new RegExp([suspicion, checks, identity, vote].map(r => r.source).join('|'));
const roundOne = /首投|初投|首轮|第[一1]轮/;
const roundTwo = /复投|二投|重投|第[二2]轮/;

// 评价动词管辖整个宾语。宾语内的报验只定位待核对的公开主张，不能再按本席查验解析。
const assessmentCue = /(?:怎么|如何)看|评价|点评|看法/;
const assessmentLead = /^(?:那|然后|还有)?(?:请|麻烦)?(?:你们?)?(?:分别|各自|再|也)?(?:请|麻烦)?/;
const assessmentFrame = /^(?:(?:怎么|如何)看待?(.+)|(?:评价|点评)(?:一下)?(.+)|对(.+?)(?:(?:怎么|如何)看待?|有何看法))$/;
const assessmentObject = /^([1-9]\d?)号(?:(?:的)?发言|(?:报|给)了?([1-9]\d?)号是?(查杀|金水))?$/;
function assessmentFor(body, request, size) {
  const frame = body.replace(assessmentLead, '').replace(/[呢吧吗]?[。!?;】]?$/, '').match(assessmentFrame);
  if (!frame) return;
  const match = (frame[1] ?? frame[2] ?? frame[3]).match(assessmentObject);
  if (!match) return;
  const actor = Number(match[1]);
  if (!isSeatNumber(actor, size) || request.addressees.includes(actor)) return;
  const item = { topics: ['assessment'], about: [actor], imperative: Boolean(frame[2]) };
  if (match[2]) {
    const target = Number(match[2]);
    if (!isSeatNumber(target, size) || target === actor) return;
    item.relation = { actor, target, kind: match[3] === '查杀' ? 'checkWolf' : 'checkGood' };
  }
  return item;
}

// 站边是对公开主张的评价。请求中的身份、对跳和票型本身都不是依据。
const pairFrame = /^(?:对)?([1-9]\d?)号?[、和与]([1-9]\d?)号?(?:的?态度|怎么定|怎么判断|两套框架的态度)$/;
// 明确的二选一结构中，两席是比较对象，已有听众保持不变。普通并列点名仍按听众解析。
const subjects = /^([1-9]\d?)号?[、和与]([1-9]\d?)号(?:里|中)?你(.+?)[呢吗]?[。!?;】]?$/;
function comparisonObjects(text) {
  const front = text.match(subjects);
  if (!front) return;
  const predicate = front[3].replace(/^(?:最|更)?/, '').replace(/(?:谁|哪位|哪个)$/, '');
  // 仅接受单一主动谓词和未知宾语。反问、否定、第三人称和复合关系留给语义判断。
  if (predicate !== front[3] && /(?:谁|哪位|哪个)$/.test(front[3]) &&
      predicate.match(suspicion)?.[0] === predicate) return front.slice(1, 3).map(Number);
}
function positionRequest(body, request, size) {
  const text = body.replace(/^(?:今天|现在)?(?:请|麻烦)?(?:你们?)?(?:正面|直接|分别|各自)?(?:说说|说明|说|明确|回答|答|交代)?(?:自己)?/, '')
    .replace(/[呢吧吗]?[。!?;】]?$/, '');
  let aspect, about = [];
  const pair = text.match(pairFrame);
  const candidates = comparisonObjects(text);
  if (candidates && !candidates.some(n => !isSeatNumber(n, size) || request.addressees.includes(n)) &&
      candidates[0] !== candidates[1]) {
    return { topics: basis.test(text) ? ['suspicion', 'basis'] : ['suspicion'],
      aspect: 'comparison', about: candidates, imperative: false };
  }
  if (pair) {
    aspect = text.includes('框架') ? 'frameworks' : 'comparison';
    about = pair.slice(1).map(Number);
  } else if (/^(?:是否有|有没有)对跳$/.test(text)) {
    aspect = 'counterclaim';
  } else {
    const match = text.match(/^(?:认不认([1-9]\d?)号(?:预言家)?|对([1-9]\d?)号怎么处理|(?:对)?([1-9]\d?)号(?:这套|这个|的)?范围怎么看|怎么看([1-9]\d?)号(?:这套|这个|的)?范围)$/);
    if (!match) return;
    aspect = match[1] ? 'alignment' : match[2] ? 'treatment' : 'scope';
    about = [Number(match.slice(1).find(Boolean))];
  }
  if (new Set(about).size !== about.length ||
      about.some(n => !isSeatNumber(n, size) || request.addressees.includes(n))) return;
  const imperative = /请|明确|交代|回答|说明/.test(body);
  if (/态度$/.test(text) && !imperative && !request.prompt && !body.endsWith('?')) return;
  return { topics: ['assessment'], aspect, about, imperative };
}

const dayNumber = word => Number(word) || '零一二三四五六七八九十'.indexOf(word);
const voteDate = /第(\d+|[一二三四五六七八九十]+)[天日]|首[日天]|[昨前今][天日]/g;
const future = /[明后][天日]|下(?:一)?(?:轮|次|回)/;
const previousVote = /上一?[轮次]|刚才|之前/;
const currentRound = /本轮|这一?轮/;
const voteModifier = new RegExp([voteDate, previousVote, currentRound, /现在|当时/, roundOne, roundTwo]
  .map(r => r.source).join('|'), 'g');
const votePrefix = text => text.replace(voteModifier, '') === '';
const topicPrefix = text => ballotQualifier(text.replace(voteModifier, ''));
const change = /改投|改票|换票|换人|换了目标/;
const voteVerb = /弃了?票|改票|换票|换人|换了目标|改?投票?|票给/;

function datesFor(body, day) {
  return [...body.matchAll(voteDate)].map(([word, n]) => n ? dayNumber(n)
    : word[0] === '首' ? 1 : word[0] === '前' ? day - 2 : word[0] === '昨' ? day - 1 : day);
}

// 只对能确定是当前立场的比较作试算。保留旧日次和无法定位的前置状语，
// 不能用当天或新一轮的信息解释先前发言。前置宾语已经由 positionRequest 核对句式。
function comparisonTime(head, tail, view) {
  const dates = new Set(datesFor(head + tail, view.day));
  const day = dates.size === 1 ? [...dates][0] : null;
  const rest = (head + tail).replace(voteDate, '').replace(currentRound, '').replace(command, '')
    .replace(basis, '').replace(assessmentLead, '').replace(/[呢吗吧]?[。!?;】]?$/, '');
  if ((day === null || day === view.day) && dates.size <= 1 &&
      /^(?:现在|你们?|请|麻烦|更|最|直接|分别|各自|也|再|先)*$/.test(rest)) return;
  return { day: day > 0 && day <= view.day ? day : null, round: null, ambiguous: true };
}

// 单席或开放式怀疑也有提问时点。无法核实前一窗口的判断时，不能用当前排序代答。
function opinionTime(text, view) {
  if (night.test(text)) return { day: checkTime(text, view.day) ?? null, round: null, night: true, ambiguous: true };
  const dates = new Set(datesFor(text, view.day));
  const day = dates.size === 1 ? [...dates][0] : null;
  if (dates.size <= 1 && (day === null || day === view.day) &&
      !previousVote.test(text) && !roundOne.test(text) && !roundTwo.test(text) && !text.includes('当时')) return;
  return { day: day > 0 && day <= view.day ? day : null, round: null, ambiguous: true };
}

export function currentOpinion(q) {
  return !(q.opinionTime ?? q.timeRef)?.ambiguous;
}

// 同一问里的时点可以为后续实投提供日期，不提供未确认的轮次、票种或宾语。
const currentWindow = new RegExp('现在|今[天日]|' + currentRound.source);
function opinionCalendar(time, text, view) {
  if (time) return time.day && !time.night ? { day: time.day } : { unresolved: true };
  if (text && (currentWindow.test(text) || datesFor(text, view.day).includes(view.day))) {
    return { day: view.day, present: true };
  }
}

// 后置补充必须能独立充当时间状语，或明确回指原问题。其他分句只能向后提供语境。
const restatement = /^(?:我)?(?:问|指|说)的是/;
function timeSupplement(body, qualifier) {
  const text = body.replace(/[。!?;】]$/, '');
  if (qualifier || restatement.test(text)) return true;
  const bare = text.replace(/^在/, '').replace(/(?:之前|之后|的时候|前|后|时)$/, '');
  return Boolean(bare) && (votePrefix(bare) || topicPrefix(bare) || bare.replace(night, '') === '');
}

// 按未归属的分句保存前置语境。boundary 划分下一问的前缀，只有明确的补充可回填上一问。
function questionWindows(view) {
  let context = [], last, previous, boundary;
  const textOf = parts => parts.map(p => p.body).join('');
  const key = (seats = []) => seats.toSorted((a, b) => a - b).join(',');
  function locate({ head, pair, changed, listener, about, calendar }, tail) {
    const same = previous && key(previous.addressees) === key(listener) &&
      (!previous.about?.length || key(previous.about) === key(about));
    const time = pair ? comparisonTime(head, tail, view) : opinionTime(head + tail, view);
    if (time || changed || currentWindow.test(tail)) return time;
    if (calendar && (calendar.day < view.day || calendar.unresolved)) {
      return { day: calendar.day || null, round: null, ambiguous: true };
    }
    return same ? previous.opinionTime : undefined;
  }
  function close(parts = context) {
    if (last) {
      // 前置日期跟随其后分句。只有末尾独立的时间短语和明示回指归属前问。
      const through = parts.findLastIndex(p => !p.supplement);
      const tail = textOf(parts.filter((p, i) => i > through || restatement.test(p.body)));
      const { request } = last;
      if (last.pair || request.topics.has('suspicion')) {
        request.opinionTime = locate(last, tail);
        previous = request;
      } else previous = undefined;
      if (tail && request.topics.has('history')) refineVote(request.timeRef, tail, view);
    }
    context = [];
    last = undefined;
    boundary = undefined;
  }
  return {
    address() {
      const lead = boundary == null ? [] : context.slice(boundary);
      close(context.slice(0, boundary));
      context = lead;
    },
    calendar(request) {
      if (request?.topics.has('history')) return request.timeRef;
      // 问号后可继续问同一张票的复投，不能把上一句观点的日期借给新投票。
      if (boundary != null) return;
      if (last && last.request === request) return opinionCalendar(request.opinionTime, last.head, view);
    },
    boundary() { boundary ??= context.length; },
    detach() { close(context.slice(0, boundary ?? -1)); previous = undefined; },
    reset() { close(); previous = undefined; },
    add(body, qualifier) {
      // 与投票问题共用限定语归属。看到下个谓词才确定它是新问的前缀还是前问的补充。
      if (qualifier) boundary ??= context.length;
      const supplement = timeSupplement(body, qualifier);
      context.push({ body, supplement });
      return supplement;
    },
    prepare(item, body, listener) {
      // 仅补充时间或追问依据时沿用前问。先去掉轮次中的“投”，再看是否另有动作。
      // 独立的投票谓词即使宾语未定，也拥有自己的日期。
      if (item.topics.every(t => t === 'basis') ||
          item.timeRef?.ambiguous && !item.topics.includes('suspicion') &&
          !voteVerb.test(body.replace(voteModifier, ''))) return;
      const before = context.slice(0, -1);
      // 独立谓词开始后，问号右侧的状语只修饰新问题。没有独立谓词的追补仍归前问。
      const calendar = boundary == null ? last?.explicitDate : undefined;
      const lead = textOf(boundary == null ? before : before.slice(boundary));
      close(before.slice(0, boundary));
      const pair = item.aspect === 'comparison';
      if (!pair && !item.topics.includes('suspicion')) {
        previous = undefined;
        // 从记录里反查到的日次不能传给下一问。只有听众明确指定的日期才可共享。
        if (item.topics.includes('history')) {
          const explicitDate = datesFor(lead + body, view.day).length ? item.timeRef : undefined;
          return request => { last = { request, explicitDate }; };
        }
        return;
      }
      // 同一听众重复比较同一对人时继承上一个窗口。时点可以在疑问词前后，
      // 明示了新窗口时只检查该谓词自己的限定，不沿用提问者先前的陈述。
      const opinion = item.opinion ?? body;
      const changed = currentWindow.test(opinion);
      const head = (changed ? '' : lead) + (pair ? item.lead ?? '' : opinion);
      const window = { head, pair, listener, about: item.about, calendar, changed: changed || currentWindow.test(lead) };
      // 合并题号前先定位，保证不同时间的疑点和理由各有归属。问句结束后仍能补充限定。
      item.opinionTime = locate(window, '');
      return request => {
        request.opinionTime = item.opinionTime;
        last = { ...window, request };
      };
    },
  };
}

// 先分离时间和轮次，再从谓语右侧读完整宾语。“首投”既能作轮次，也能独立带宾语。
// 只有明确的开放问法可以省略 target。否定、多个动作或未知指代都不能借实投来补宾语。
function voteObject(body, request, size) {
  const ambiguous = { ambiguous: true };
  const text = body.replace(voteDate, '').replace(/[呢吗吧]?[。!?;】]?$/, '').replace(/了$/, '');
  const clause = text.replace(roundOne, '').replace(roundTwo, '').replace(currentRound, '');
  if (/^(?:那|你)?(?:警徽票|放逐票|的?票向)?$/.test(clause)) return {};
  const action = clause.match(voteVerb) ?? text.match(voteVerb) ?? clause.match(/给|选(?!警)/);
  if (!action) return ambiguous;
  const head = action.input.slice(0, action.index).replace(/是否|是不是|有没有|分别/g, '');
  if (/不|没|未|别|并非|[他她]|\p{Nd}/u.test(head)) return ambiguous;
  const tail = action.input.slice(action.index + action[0].length);
  if (action[0].startsWith('弃')) return tail ? ambiguous : { target: null };
  if (!tail && change.test(action[0])) return {};
  const object = tail.replace(/^(?:了给?|给了?|过|的?是|到|为)/, '');
  if (/^(?:谁|几号|哪(?:一)?(?:位|个|号)(?:玩家|人)?)$/.test(object)) return {};
  if (object === '我') return { target: request.actor };
  if (/^你?自己$/.test(object) && request.addressees.length === 1) return { target: request.addressees[0] };
  const key = object.match(/^(\d+)号?$/)?.[1];
  return key && isSeatKey(key, size) ? { target: Number(key) } : ambiguous;
}

function voteCoordinates(body, { day }) {
  // 未知日次或轮次不能降级为“最近一票”。白天票、日间是票种说明。
  const rest = body.replace(voteDate, '').replace(previousVote, '').replace(roundOne, '').replace(roundTwo, '')
    .replace(currentRound, '').replace(/白天|日间/g, '');
  if (/[天日轮]/.test(rest)) return;
  const dates = datesFor(body, day);
  if (new Set(dates).size > 1 || dates.some(d => d < 1 || d > day)) return;
  const present = currentRound.test(body);
  const explicit = dates[0] ?? (present || /现在/.test(body) ? day : null);
  const back = previousVote.test(body);
  return { present, explicit, back };
}

function voteRounds(body, ballot) {
  const first = roundOne.test(body);
  const second = roundTwo.test(body) || ballot === 'sheriff' && /PK/i.test(body);
  return { first, second };
}

// 听众可以先说明某一天，再补轮次或票种。各维度只能补齐或重申，不能覆盖先前的限定。
function refineVote(vote, tail, view) {
  const time = voteCoordinates(tail, view);
  const topic = ballotTopic(tail);
  if (!time || night.test(tail) || topic && vote.ballot && topic !== vote.ballot) {
    vote.unresolved = true;
    return;
  }
  const prior = vote.previous || time.back;
  const priorDay = prior ? (view.round === 2 ? view.day : view.day - 1) : null;
  const day = time.explicit ?? vote.day ?? priorDay;
  const { first, second } = voteRounds(tail, topic ?? vote.ballot);
  const round = first && second ? null : first ? 1 : second ? 2 : time.present ? view.round ?? 1 : null;
  if (vote.day && vote.day !== day || prior && day !== priorDay ||
      vote.round && (first && second || round && vote.round !== round) || vote.both && round) {
    vote.unresolved = true;
    return;
  }
  vote.day ??= time.explicit;
  vote.previous ||= time.back;
  vote.round ??= round;
  vote.both ||= first && second;
  if (topic) vote.ballot = topic;
}

function voteTime(body, view, prompt, ballot, prior) {
  const { day, round = 1 } = view;
  const time = voteCoordinates(body, view);
  if (!time) return;
  const { present, explicit, back } = time;
  const changed = change.test(body);
  const cast = /已(?:经)?(?:投|弃票|改票)|实投|投过|(?:投|票).*了|弃了/.test(body);
  const modal = !cast && /会|要投/.test(body);
  const intent = /打算|准备|计划|决定|倾向|想投|投不投/.test(body) || modal && !basis.test(body);
  // 同一听众换票种仍共享明示日期。轮次只在同一票种内延续，显式改期或新计划另起。
  const calendar = explicit === null && !back && !intent ? prior : undefined;
  if (calendar?.unresolved) return;
  const scope = !calendar?.present && (!ballot || ballot === calendar?.ballot) ? calendar : undefined;
  const date = explicit ?? calendar?.day ?? null;
  const previous = back || !!calendar?.previous;
  if (/当时/.test(body) && !scope && date === null && !previous) return;
  ballot ??= scope?.ballot;
  // 此处只处理日间发言。明确指向本轮的实投不能误选当天已有的竞选票。
  if (present && date === day && isTwelve(view.counts)) ballot ??= 'exile';
  const { first, second } = voteRounds(body, ballot);
  const specified = first || second;
  const both = specified ? first && second : !!scope?.both;
  let turn = changed ? null : scope?.round ?? (present ? round : null);
  if (specified) turn = both ? null : first ? 1 : 2;
  const earlier = previous || date !== null && date < day || date === day && turn !== null && turn < round;
  const election = ballot === 'sheriff' || ballot === 'unknown';
  // 轮次仅定位投票窗口。当前窗口未表明已投时，询问首投或复投也可以是在问计划。
  const current = date === day && !previous && !both && (!turn || turn === round);
  // 白天被追问竞选时，只能核对首日公开的选警票，不能用放逐计划替代。
  if (intent || modal && !earlier && !election && !scope) {
    return earlier || election || date === day && !current ? undefined : 'plan';
  }
  if (current && !cast && !election && !scope) return 'plan';
  if (election || earlier || cast || specified || changed || scope) {
    return { day: date, round: turn, both, previous, changed, ...(ballot && { ballot }) };
  }
  if (/票向/.test(body) || prompt) return 'plan';
}

// 平台先夜后昼。白天说的“昨晚”就是同号夜间。泛问不限定日期，有时间指向却
// 无法定位到单个已过夜次时返回 null，不能降级为泛问，用任意一夜的报验代答。
const night = /(?:第([1-9]\d*|[一二三四五六七八九十])|[昨前]天?|首)[晚夜]上?/;
const nightFollow = new RegExp('^那?' + night.source + '呢?[?]?$');
const eachNight = /(?:每一?|各|逐)[晚夜]/;
function checkTime(body, day) {
  if (/(?:准备|打算|计划|想|下次|明天).*验|(?:会|要)(?:查验|验)(?!了|过)/.test(body)) return null;
  const match = body.match(night);
  if (/[晚夜]|(?:第.+|[昨前那哪])天|[那这上哪几]次/.test(body.replace(match ? night : eachNight, ''))) return null;
  if (!match) return;
  const date = match[1] ? dayNumber(match[1])
    : match[0].startsWith('首') ? 1 : match[0].startsWith('前') ? day - 1 : day;
  return date > 0 && date <= day ? date : null;
}

// 先分离夜次，再把查验动词的单一宾语作为席号。剩下的数字可能是数量、轮次或另一席，
// 不能忽略它们再用任意一条结果作答。裸号也沿用席号解析器的整串校验。
const checkedSeat = /验(?:了|过|的是)?([\p{Nd}零一二三四五六七八九十百千万两]+)号?/u;
function checkRequest(body, day, size) {
  const checkDay = checkTime(body, day);
  if (checkDay === null) return;
  const rest = body.replace(night, '');
  const target = rest.match(checkedSeat);
  if (/\p{Nd}|[零一二三四五六七八九十百千万两]+号/u.test(rest.replace(checkedSeat, ''))) return;
  const about = [];
  if (target) {
    if (!/^[呢吗]?[。!?;】]?$/.test(rest.slice(target.index + target[0].length))) return;
    const [token] = speechTokens(target[1] + '号', size);
    if (!token.target || token.end !== target[1].length) return;
    about.push(token.target);
  }
  const wolf = body.includes('查杀'), good = body.includes('金水');
  const both = wolf && good && !/还是|或/.test(body);
  const checkKind = both ? 'both' : wolf === good ? undefined : wolf ? 'wolf' : 'good';
  const checkRange = eachNight.test(body) ? 'dated' :
    /都|所有|全部|完整|哪些|哪几|分别/.test(body) || both ? 'all' : undefined;
  return { about, checkDay, checkKind, checkRange };
}

// 只看谓词前的施事。时间状语可位于人称两侧，动作宾语不改变发问或陈述的归属。
function beforeAction(body, verb) {
  return (verb ? body.slice(0, body.indexOf(verb)) : body).replace(/告诉我|给我/, '');
}
const otherActor = /他|她|\d+号|有人|别人|我/;
const statementSubject = new RegExp('^(?:' + otherActor.source + ')');
function changesSpeaker(body, verb) {
  // 宾语前置（如“你对某席的报验”）只会阻止把查验归给听众，不能让听众失效。
  // 明示补充前问范围时保留原问。独立陈述无需命中某个游戏动作词才能划分边界。
  if (restatement.test(body)) return false;
  return statementSubject.test(beforeAction(body, verb).replace(night, '').replace(voteModifier, ''));
}

// “谁”可以是动作的发起者，也可以是待评价的人或听众报的查验对象。
function asksListener(body, verb, request) {
  const subject = beforeAction(body, verb);
  if (otherActor.test(subject) || /听到|听说|你知道|你听见|你说过/.test(subject)) return false;
  const ownsResult = /是你们?的?$/.test(subject) && checks.test(verb);
  if (/谁|哪[个位]/.test(subject) && !ownsResult && !/像狼|可疑|狼面/.test(verb)) return false;
  if (suspicion.test(verb)) return !specificRole.test(body);
  if (!checks.test(body) && !identity.test(body)) return true;
  if (/你们?(?:觉得|认为|猜)/.test(subject) ||
      /(?:\d+号|查杀|金水)的(?:人)?是(?:谁|哪)|(?:谁|哪[个位])(?:报|给|发|说)/.test(body)) return false;
  // 评价后的“查验呢”可能追问被评价者。“验了谁”则有独立动作，省略的主语沿用听众。
  return !request.topics.has('assessment') || ownsResult || /^(?:你|请|麻烦)/.test(body) ||
    /验(?:了|过|的是)?(?:谁|哪|几号)/.test(body) || checkedSeat.test(body);
}

// 一个因果问包含待确认的判断和对方提出的解释。先取主句，再分配日期、动作和宾语。
// 插入的原因从连接词到结果标记之间。缺乏边界时保留原句，不推断原因的范围。
const causeLink = /(?:是不是|是否|是)?(?:因为|由于)/;
function opinionClause(body, next, request) {
  const link = causeLink.exec(body);
  if (!link) {
    const continuation = causeLink.exec(next);
    if (continuation?.index === 0 && query.test(next) && suspicion.test(body)) return { claim: body };
    return;
  }
  if (!query.test(body)) return;
  const before = body.slice(0, link.index);
  const after = body.slice(link.index + link[0].length);
  if (suspicion.test(before)) return { claim: before };
  const result = /(?:才|所以|因此)(.+)$/.exec(after);
  if (result && suspicion.test(result[1])) return { claim: before + result[1] };
  if (!before && request.topics.has('suspicion')) return { follow: true };
}

// 同一个问题中的子问继承听众，切换人称、条件、引述时停止继承。
function topicsFor(body, request, view, topic, prefix, size, detached, priorVote, causal) {
  if (/^(?:不用|不必|别|不要|无需|你们?不用)/.test(body)) return;
  const verb = body.match(predicate)?.[0] ?? '';
  if (!asksListener(body, verb, request)) return;
  const imperative = command.test(body);
  if (!causal && !query.test(body) && !imperative && !request.prompt && !(request.topics.size && basis.test(body))) return;
  const topics = [];
  let timeRef;
  let about = [];
  // 怀疑的宾语可以包含身份、报验或票向，不能从宾语中再拆出本席的行动。
  const doubt = suspicion.test(verb);
  const joint = doubt && body.match(/(?:和|以及|还有|同时|并)(?!\d+号|他|她)(.*(?:投|票).*)/);
  const voteBody = !doubt ? body : joint ? joint[1] : '';
  const nextNight = !detached && request.topics.has('checks') && nightFollow.test(body);
  const check = !doubt && (checks.test(body) || nextNight);
  const detail = check ? checkRequest(prefix + body, view.day, size) : undefined;
  if (check && !detail) return;
  // “昨晚呢”只改夜次，保留所问对象和类别。“昨晚验了谁”另有谓语，重新判断。
  if (nextNight && detail) {
    detail.checkKind = request.checkKind;
    detail.about = request.about ?? [];
  }
  if (doubt) {
    const object = joint ? body.slice(0, joint.index) : body;
    const seats = [...object.matchAll(/([\p{Nd}零一二三四五六七八九十百千万两]+)号/gu)].map(m => m[1]);
    if (!seats.every(key => isSeatKey(key, size))) return;
    about = seats.map(Number);
  }
  if (doubt) topics.push('suspicion');
  else if (/身份|底牌/.test(body) || identity.test(body) && !checks.test(body)) topics.push('identity');
  if (check) topics.push('checks');
  if (vote.test(voteBody) || (topic || priorVote?.ballot) && /给谁|给了谁|选谁|选了谁/.test(voteBody)) {
    const head = joint && prefix + body.slice(0, joint.index);
    const shared = joint && opinionCalendar(opinionTime(head, view), head, view);
    const time = voteTime(joint ? voteBody : prefix + voteBody, view,
      imperative || request.mode === 'imperative' || request.prompt, topic, shared || priorVote);
    if (time === 'plan') {
      topics.push('plan');
      // 保留完整宾语。明确弃票、宾语不明和开放提问都没有可放进 about 的席号。
      timeRef = { day: null, round: null, ...voteObject(voteBody, request, size) };
      if (!doubt && timeRef.target) about = [timeRef.target];
    } else if (time) {
      topics.push('ballot', 'history');
      timeRef = { ...time, ...voteObject(voteBody, request, size) };
    }
  }
  if (basis.test(body) && (topics.length || !vote.test(body))) topics.push('basis');
  // 谓词后的两个数字也可能是同一主张的发起人与对象。只有选择关系才按两名候选比较。
  const pair = doubt && about.length === 2 && about[0] !== about[1] &&
    !/不|别|没|未|无/.test(body.slice(0, body.indexOf(verb))) &&
    !about.some(s => request.addressees.includes(s)) && !joint &&
    /^\d+号(?:还是|而不是|而非)\d+号[呢吗]?[。!?;】]?$/.test(body.slice(body.indexOf(verb) + verb.length));
  if (topics.length) return { topics, timeRef, imperative, about, ...detail,
    ...(joint && { opinion: body.slice(0, joint.index) }),
    ...(pair && { aspect: 'comparison', lead: body.slice(0, body.indexOf(verb)) }) };
}

function include(request, { aspect, topics, timeRef, opinionTime, imperative, about, relation, checkDay, checkKind, checkRange },
  start, end, sentenceStart) {
  const prior = request.timeRef;
  // 同一窗口先问投给谁，再指定对象追问理由。对象仍是待核前提，合答时只报一次实投。
  const clarify = prior && timeRef && !Object.hasOwn(prior, 'target') && Object.hasOwn(timeRef, 'target') &&
    !prior.both && !timeRef.both && !timeRef.changed && !request.topics.has('basis') && topics.includes('basis');
  // 追问理由沿用当前对象。新的评价、不同的怀疑对象和不同日期的实投各自保留出处。
  const changedBallot = prior && timeRef && (prior.ballot !== timeRef.ballot ||
    prior.day !== timeRef.day || !!prior.previous !== !!timeRef.previous ||
    !!prior.ambiguous !== !!timeRef.ambiguous ||
    (Object.hasOwn(prior, 'target') || Object.hasOwn(timeRef, 'target')) &&
      (prior.round !== timeRef.round || !clarify && prior.target !== timeRef.target));
  const newQuestion = topics.some(t => t !== 'basis');
  // 查验理由与投票依据分开。只追问“为什么”时沿用原问题的夜次、对象和话题。
  const changedTopic = topics.includes('assessment') || newQuestion && (aspect === 'comparison' ||
    request.opinionTime || opinionTime ||
    request.topics.has('suspicion') && topics.includes('suspicion') ||
    request.aspect === 'comparison' || request.topics.has('assessment') ||
    request.topics.has('history') !== topics.includes('history') ||
    request.topics.has('checks') !== topics.includes('checks') || request.checkDay !== checkDay ||
    request.checkKind !== checkKind || request.checkRange !== checkRange);
  const changedSubject = newQuestion && ((request.about?.length ?? 0) !== about.length ||
    about.length && (!request.topics.has(topics[0]) || about.some((n, i) => n !== request.about[i])));
  // 同一句中先问理由再补出比较对象，前面的“为什么”仍属于这道比较题。
  const completes = aspect === 'comparison' && request.topics.size === 1 && request.topics.has('basis') &&
    request.span.start >= sentenceStart;
  if (request.topics.size && !completes && (changedTopic || changedSubject || changedBallot)) {
    const { actor, eventIndex, addressees, prompt } = request;
    request = { actor, eventIndex, addressees, prompt, topics: new Set(), mode: 'direct', span: { start, end }, timeRef };
  } else if (prior && timeRef) {
    if (clarify) prior.target = timeRef.target;
    prior.changed ||= timeRef.changed;
    prior.both ||= timeRef.both || Boolean(prior.round && timeRef.round && prior.round !== timeRef.round);
    prior.round = prior.both ? null : prior.round ?? timeRef.round;
  } else if (timeRef) request.timeRef = timeRef;
  if (imperative) request.mode = 'imperative';
  if (aspect) request.aspect = aspect;
  if (relation) request.relation = relation;
  if (checkDay) request.checkDay = checkDay;
  if (checkKind) request.checkKind = checkKind;
  if (checkRange) request.checkRange = checkRange;
  if (about.length) request.about = [...new Set([...(request.about ?? []), ...about])];
  for (const topic of topics) request.topics.add(topic);
  request.span.end = end;
  return request;
}

function withdraw(clause, actor, pending, current) {
  const immediate = current?.topics.size && /^(?:我)?(?:收回|撤回|取消)了?[。!;】]?$/.test(clause);
  if (!immediate && !withdrawn.test(clause)) return;
  if (/他|她|有人|别人|(?:没|没有|不)(?:撤回|收回|取消)|[?吗]/.test(clause)) return;
  const target = clause.match(/(?:对|向|问)(\d+)号/)?.[1];
  const last = pending.findLastIndex(q => q.actor === actor && (!target || q.addressees.includes(+target)));
  if (last >= 0) pending.splice(last, 1);
  return true;
}

// 时间省略时只接受带目标、直接要求解释的一票。不能让“请”把追问历史变成未来计划。
function pastRequest(body, next, size, evidence, view, topic, address, request) {
  const why = body.match(/^(?:请|麻烦)?你?(?:回答|答|解释|交代|说说|说明)?(?:为何|为什么|为啥)((?:把)?(?:投|票给|弃票).*)$/);
  const challenge = /^(?:今天)?(?:请|必须|务必)(?:交代|解释|说明)(?:清楚)?[。!?;】]?$/.test(next) &&
    body.match(/^昨天投(?:给|了)?([1-9]\d?)号?(?:无|没|没有)(?:公开)?依据$/);
  if (!why && !challenge) return;
  if (why && (/[天日轮]/.test(body) || previousVote.test(body) || roundOne.test(body) || roundTwo.test(body))) return;
  const target = why ? voteObject(why[1], request, size).target : Number(challenge[1]);
  if (target !== null && !isSeatNumber(target, size) || topic === 'unknown' ||
      why && address && !request.prompt && !/^(?:请|麻烦|你|回答|答|解释|交代)/.test(body)) return false;
  const records = topic === 'sheriff' ? evidence.sheriffBallots ?? [] : evidence.ballots ?? [];
  const hits = records.filter(b => b.actor === view.selfSeat && b.target === target &&
    (!challenge || b.day === view.day - 1) && (b.day < view.day ||
      b.day === view.day && (topic === 'sheriff' || b.round < view.round)));
  if (hits.length !== 1 || !topic && evidence.sheriffBallots?.some(b =>
    b.actor === view.selfSeat && b.target === target && (!challenge || b.day === view.day - 1))) return false;
  const { day, round } = hits[0];
  return { topics: ['ballot', 'history', 'basis'], about: [],
    imperative: !!challenge || command.test(body), extendsToNext: !!challenge,
    timeRef: { day, round, target, ...(topic && { ballot: topic }) } };
}

function collect(event, eventIndex, size, view, pending, evidence) {
  const actor = event.seat;
  let current, detached = false;
  const separate = isTwelve(view.counts);
  const scope = questionWindows(view);
  for (const { part, offsets, end } of sentences(event.text, size)) {
    // “3号、5号”和“3、5号”中的分隔符与子问之间的逗号不同。
    const list = part.replace(/^((?:后置位|末置位|请问|请|麻烦)?(?:[0-9]+号?[,、])+[0-9]+号?)(?=请|麻烦|你们|明确)/,
      seats => seats.replaceAll(',', '、')).replace(/(?<=\d号?),(?=\d+号,?(?:你们|分别|各自|两位))/g, '、');
    let offset = 0;
    // “为何投某席、两人怎么定”中的顿号分开两问，普通并列席号仍是一个对象。
    const clauses = list.split(/[,:]|、(?!\d)|(?<=投(?:给|了)?\d{1,2}号?)、(?=\d+号?[和与、]\d+号?怎么)/);
    const cues = separate ? ballotCues(clauses) : [];
    let prefix = '', nightStart, votePremise, audience, boundThrough = -1;
    for (const [i, clause] of clauses.entries()) {
      // 插入陈述后仅保留称呼供相邻分句明确转回听众，不继承话题、日期或对象。
      const listener = audience;
      audience = undefined;
      const preceding = votePremise;
      votePremise = undefined;
      const start = offsets[offset];
      offset += clause.length + 1;
      const stop = offsets[offset - 1] ?? end;
      // 一个请求可以跨分句，后面的催答只限定回答时间。已归属的话不能再次充当游离时间状语。
      if (i <= boundThrough) continue;
      // 条件和转述从引导词起生效，不能抹掉前面独立提出的问题。
      if (conditional.test(clause) || report.test(clause)) {
        current = undefined;
        break;
      }
      if (withdraw(clause, actor, pending, current)) {
        current = undefined;
        continue;
      }
      // 冒号后换成第一人称或另起席号时，前面的席号可能是说话人标记。
      const next = clauses[i + 1] ?? '';
      const address = current && (pairFrame.test(clause.replace(/[。!?;】]$/, '')) || comparisonObjects(clause))
        ? undefined : addressed(clause, size);
      if ((address || current) && list[offset - 1] === ':' && /^(?:我|\d+号)/.test(next)) {
        current = undefined;
        break;
      }
      if (address) {
        // 尚无独立谓词的时间前缀属于即将点名的听众。已经使用的前缀在 include 前清空。
        if (current || nightStart != null) scope.address();
        nightStart = undefined;
        current = undefined;
        if (!address.seats.length) continue;
        detached = false;
        current = { actor, eventIndex, addressees: address.seats, topics: new Set(), mode: 'direct',
          span: { start, end: stop }, prompt: address.prompt };
      } else if (listener && /^(?:请|麻烦)?你/.test(clause)) {
        current = { actor, eventIndex, addressees: listener, topics: new Set(), mode: 'direct',
          span: { start, end: stop } };
        detached = false;
      }
      const raw = address?.body ?? clause;
      if (!raw || lead.test(raw)) continue;
      const causal = current && !detached && opinionClause(raw, next, current);
      if (causal?.follow) {
        current.proposedCause = true;
        current.topics.add('basis');
        current.span.end = stop;
        continue;
      }
      const body = causal?.claim ?? raw;
      const topic = cues[i] ?? (separate && prefix ? ballotTopic(prefix) : undefined);
      const qualifier = votePrefix(body) || topic && !query.test(body) && topicPrefix(body);
      const supplement = scope.add(body, qualifier);
      const priorVote = address || detached ? undefined : preceding ?? scope.calendar(current);
      // 保留已明确的听众和未解析的宾语这两种不同信息。前一问的对象无法定位时，
      // 后续独立子问仍可另起，但“为什么”不能借用更早的对象或指向本席自己的计划。
      const assessment = assessmentCue.test(body) && !(/狼坑|最像狼|最怀疑/.test(body) &&
        !/[0-9]号|查验|金水|查杀/.test(body));
      if (!current) {
        if (future.test(body) && !predicate.test(body)) break;
        if (qualifier) prefix += body;
        continue;
      }
      if (decline.test(body) && predicate.test(body)) {
        detached = true;
        continue;
      }
      if (/^(?:今天|现在)?(?:请|麻烦|让)(?:他|她|别人)/.test(body) ||
          future.test(body) || decline.test(body) ||
          vote.test(body) && /说|提到|转告|撤回|收回|取消/.test(body.replace(command, ''))) {
        current = undefined;
        continue;
      }
      if (qualifier) {
        prefix += body;
        continue;
      }
      const past = prefix || priorVote ? undefined :
        pastRequest(body, next, size, evidence, view, topic, address, current);
      if (past === false) {
        detached = true;
        continue;
      }
      const explicitPlan = /^(?:今天)?(?:请)?明确票向[。!?;】]?$/.test(body) &&
        (current.prompt || body.includes('请')) && !topic;
      const item = past ?? positionRequest(body, current, size) ??
        (explicitPlan ? { topics: ['plan'], about: [], imperative: true } :
          assessment ? assessmentFor(body, current, size) :
            topicsFor(body, current, view, topic, prefix, size, detached, priorVote, causal));
      // 逗号后并列另一席或报验时，不能只截取首个对象。明确改问另一位听众时重新解析。
      const following = clauses[i + 2] ?? '';
      const nextAddress = /^\d+号$/.test(next) && (/^(?:请|你|麻烦)/.test(following) ||
        query.test(following) && predicate.test(following) && !/^\d+号/.test(following));
      if (item?.timeRef && !nextAddress &&
          /^(?:和|与|及|还有|或|还是)?[\p{Nd}零一二三四五六七八九十百千万两]+号?[吗呢]?[。!?;】]?$/u.test(next)) {
        delete item.timeRef.target;
        item.timeRef.ambiguous = true;
        if (item.topics[0] === 'plan') item.about = [];
      }
      const bareSeat = item?.topics.includes('checks') &&
        /^(?:和|与|及|还有)?[\p{Nd}零一二三四五六七八九十百千万两]+[吗呢]?[。!?;】]?$/u.test(next);
      if (item?.about.length && !nextAddress &&
          (bareSeat || /^(?:和|与|及|还有)?\d+号(?:[。!?;】]|(?:也|又)?(?:报|给)|呢|$)/.test(next))) {
        current = undefined;
        break;
      }
      if (!item) {
        const verb = body.match(predicate)?.[0];
        if (changesSpeaker(body, verb)) {
          scope.detach();
          if (!query.test(body) && !/(?:问|请|让|向|对).*\d+号/.test(body)) audience = current.addressees;
          prefix = '';
          nightStart = undefined;
          current = undefined;
        } else if (assessment || query.test(body) && (verb || /[晚夜]/.test(body))) {
          // 问题对象解析失败也终止上一问。孤立的时间补充仍属于原问。
          if (!supplement) {
            scope.detach();
            prefix = '';
            nightStart = undefined;
          }
          detached = true;
        } else if (/[晚夜]上?$/.test(body) && !verb) {
          // “第二夜，验了谁？”的出处要从时间状语开始。
          nightStart ??= start;
          prefix += body;
        } else if (vote.test(body) && !query.test(body) && asksListener(body, body.match(vote)[0], current)) {
          // 陈述首投后再问改投，前句只提供日次，不能连同轮次和目标一起套入后句。
          const when = voteTime(prefix + body, view, false, topic);
          if (when && when !== 'plan') votePremise = when;
          prefix = '';
        }
        continue;
      }
      const from = item.checkDay && nightStart != null ? nightStart : start;
      if (detached) {
        if (item.topics.every(t => t === 'basis')) continue;
        const { addressees, prompt } = current;
        current = { actor, eventIndex, addressees, prompt, topics: new Set(), mode: 'direct', span: { start: from, end: stop } };
        detached = false;
      }
      prefix = '';
      nightStart = undefined;
      const bind = scope.prepare(item, body, current.addressees);
      if (item.extendsToNext) boundThrough = i + 1;
      current = include(current, item, from, item.extendsToNext ?
        offsets[offset + next.length] ?? end : stop, offsets[0]);
      if (causal && item.topics.includes('suspicion')) {
        current.proposedCause = true;
        current.topics.add('basis');
      }
      bind?.(current);
      if (pending.at(-1) !== current) pending.push(current);
    }
    if (!part.endsWith('?') || !current) {
      scope.reset();
      current = undefined;
    } else scope.boundary();
  }
  scope.reset();
}

// 同一紧急程度先答单独点名，再答最近一次。分值只决定答复顺序。
function question(request, view, evidence) {
  const { actor, eventIndex, span, mode, addressees } = request;
  const topics = [...request.topics];
  // 联合提问中，计划和判断可分属不同日次。投票宾语和票种继续只取投票时间。
  const timeRef = request.timeRef ?? request.opinionTime ?? { day: null, round: null };
  // 等并列子问全部拆完才补警选的默认日期，避免另一张放逐票继承推断值。
  if (timeRef.ballot === 'sheriff' && !timeRef.previous) timeRef.day ??= 1;
  const day = timeRef.day ?? (timeRef.previous ? (view.round === 2 ? view.day : view.day - 1) : null);
  const kind = topics.includes('ballot') && historyTopic(view, evidence, timeRef);
  const ballots = kind === 'sheriff' ? evidence.sheriffBallots ?? [] : kind === 'exile' ? evidence.ballots : [];
  const mine = ballots.filter(b => b.actor === view.selfSeat);
  const hits = mine.filter(b => b.day === (day ?? mine.at(-1)?.day) &&
    (timeRef.round === null || b.round === timeRef.round));
  const ballot = !timeRef.both && !timeRef.unresolved && hits.length === 1 && hits[0];
  const urgency = topics.includes('ballot') ? 3 : topics.some(t => ['plan', 'suspicion', 'assessment'].includes(t)) ? 2 : 1;
  const priority = urgency * 2 + Number(addressees.length === 1);
  return { id: 'q-' + eventIndex + '-' + span.start, actor, kind: 'address', eventIndex, span, mode,
    addressees, topics, topic: topics[0], timeRef, ...(request.about && { about: request.about }),
    ...(topics.includes('suspicion') && request.timeRef &&
      { opinionTime: request.opinionTime ?? { day: null, round: null } }),
    ...(request.checkDay && { checkDay: request.checkDay }),
    ...(request.checkKind && { checkKind: request.checkKind }),
    ...(request.checkRange && { checkRange: request.checkRange }),
    ...(request.proposedCause && { proposedCause: true }),
    ...(request.aspect && { aspect: request.aspect }),
    ...(request.relation && { relation: request.relation }), ...(ballot && { ballot }), priority };
}

export function questionsFor(view, evidence) {
  const size = boardSize(view.counts);
  const pending = [];
  for (const [index, event] of evidence.events.entries()) {
    if (event.type !== 'speech' || event.sheriff || event.day !== view.day ||
        event.round != null && view.round != null && event.round !== view.round) continue;
    if (event.seat === view.selfSeat) pending.length = 0;
    else collect(event, evidence.eventIndices[index], size, view, pending, evidence);
  }
  // 撤回“刚才的问题”要按该发言者实际提问的次序处理，再取本席需答的部分。
  return pending.filter(q => q.addressees.includes(view.selfSeat)).map(q => question(q, view, evidence))
    .sort((a, b) => b.priority - a.priority || b.eventIndex - a.eventIndex);
}
