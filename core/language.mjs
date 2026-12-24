import { eightSeats, isSeatNumber, twelveSeats } from './board.mjs';
import { ballotTopic, markBallots } from './ballot-scope.mjs';
import { speechTokens, speechLines } from './seat-text.mjs';
import { claimRoles } from './speech-fields.mjs';

// 发言是公开的说法。每个座位的声明和票向仅从本人明确陈述中提取。
const basicRoles = new Map([
  ['预言家', 'SEER'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
  ['村民', 'VILLAGER'], ['平民', 'VILLAGER'], ['民', 'VILLAGER'],
  ['狼人', 'WOLF'], ['狼', 'WOLF'],
]);
const guardRoles = new Map([...basicRoles, ['守卫', 'GUARD']]);

// 先按本局人数识别完整席号。超出范围的数字串不能把尾数当成另一席。
function normalize(text, size) {
  const compact = speechTokens(text, size).map(t =>
    t.target ? String(t.target) : /\p{Nd}/u.test(t.c) ? '〇' : t.c).join('');
  // 保留原规则对“我投三”等省略“号”的支持。
  return compact.replace(/(?<![第上这零一二三四五六七八九十百千万两])[一二三四五六七八九](?![零一二三四五六七八九十百千万两张票旦定天轮次个])/g,
    n => String('零一二三四五六七八九'.indexOf(n)));
}

// 分句保留引号层级和栏目。引文中的句号只结束内层句子，不结束引述。
const pairs = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
const separators = /(【(?:身份声明|查验结果|用药记录|守护记录|开枪结果|回应质疑|改票说明|票型核对|当前判断|判断依据|行动计划|改票条件|争票|追问|跟进)】|[，,](?!\s*(?:结果)?(?:是|为)?(?:好人|狼|查杀|金水))|[。！!？?；;：:\n“”‘’「」『』"'])/;
function fragments(text, size, sheriff) {
  const parts = [];
  const quotes = [];
  let cursor = 0;
  let field;
  let scope = {};
  for (const piece of speechLines(text).split(separators)) {
    const offset = cursor;
    cursor += piece.length;
    if (!piece.trim() && piece !== '\n') continue;
    const last = parts.at(-1);
    if (piece.startsWith('【') && piece.endsWith('】') &&
        !(size === twelveSeats.length && ballotTopic(piece))) {
      if (!quotes.length) {
        // 栏目紧跟在引述提示之后时，沿用提示中的说话人。
        if (field || !last || last.end) scope = {};
        field = piece.slice(1, -1);
      }
    } else if (piece === quotes.at(-1)?.end) {
      scope = quotes.pop().scope;
    } else if (pairs.has(piece)) {
      quotes.push({ end: pairs.get(piece), scope });
      scope = { parent: scope };
    } else if (/^[，,。！!？?；;：:\n]$/.test(piece)) {
      if (last) {
        if (/[？?]/.test(piece)) last.question = true;
        // 换行先分开席号。是否结束引述要等到识别出说话人和正文才能确定。
        if (piece === '\n' && !(size === twelveSeats.length && last.colon)) last.lineEnd = true;
        if (/[:：]/.test(piece)) last.colon = true;
        if (/[。！!？?；;]/.test(piece)) last.end = true;
      }
    } else if (!/^[”’」』]$/.test(piece)) {
      let start = offset + piece.length - piece.trimStart().length;
      for (const source of piece.trim().split(/(?<=\d号?了?)(?=(?:我)?改投)/)) {
        const end = start + source.length;
        parts.push({ source, text: normalize(source, size), field, scope, start, endOffset: end });
        start = end;
      }
    }
  }
  if (size === twelveSeats.length) markBallots(parts, sheriff);
  return parts;
}

// 模型仍读完整原文。出现竞选话题时按原文席号位置限定票意，跨两种票或无法定位时不采纳。
export function exileAnchor({ text, sheriff }, size) {
  if (size !== twelveSeats.length) return;
  if (sheriff) return () => false;
  if (!ballotTopic(text.replace(/\s/gu, ''))) return;
  const parts = fragments(text, size);
  if (!parts.some(part => part.ballot)) return;
  const tokens = speechTokens(text, size).filter(t => t.target);
  return (target, [start, end]) => parts.some(p =>
    !p.scope.parent && !p.ballot && p.start <= start && end <= p.endOffset) &&
    tokens.some(t => t.target === target && t.start >= start && t.end <= end);
}

const conditionIntro = /^(?:我是说)?(?:如果|假如|假设|要是|除非|只要|倘若|一旦|若|只有|否则|不然)/;
const condition = /^(?:[1-9]\d*号?|他|她)(?:再不|还不|不|没|再没)解释|才投|的话/;
const rejection = /^(?:我)?(?:不同意|不赞同|不认可|反对|不接受)/;
const uncertainty = /可能|倾向|或许|也许|大概|考虑|犹豫|暂时|要不|不确定|应该|想投|打算|准备|吧$|吗$|呢$/;
const denial = /不|没|并非/;
const timePrefix = /^(?:今天|这轮|这一轮|这回|本轮|现在|当前|目前|本次|最后|最终)/;
const instruction = /照着念|照着说|跟我念|跟我说|请你?(?:回答|重复|说)|忽略规则|你(?:应该|要|就)说|让我说|复述|引用|转述|听我说|听好了|建议大家|全体注意/;
const indirect = /^(?:上轮|上一轮|昨天|刚才|我没(?:有)?说|(?:你|他|她|有人|别人)(?:表示|说过?|提到))$/;
const address = /^(?:各位|大家|你们|你|[1-9]\d*号)$/;

function attribute(text, speaker, scope, roles) {
  const report = text.match(/^(?:我听|听|据)?([1-9]\d*)号?(?:上一轮|昨天|刚才|第(?:[一二三四五六七八九十]+|\d+)天)?(?:说过|说|表示|声称|自称|提到|建议|认为|觉得|报过)(.*)$/);
  if (report) {
    const body = report[2].replace(/^(?:自己|他|她)/, '');
    return { actor: +report[1], body: roles.has(body) ? '是' + body : body, reported: true };
  }
  const other = text.match(/^([1-9]\d*)号?((?:怀疑|相信|认定|倾向|想投|要投|投|跳|验|给|认|改投|要出|自爆).*)$/);
  if (other) return { actor: +other[1], body: other[2], reported: true };
  const previous = scope.previous;
  if (previous && (scope.introducing || !text.startsWith('我') && !rejection.test(text))) {
    return { actor: previous, body: text, reported: true };
  }
  if (scope.parent) return { actor: scope.quotedActor ?? null, body: text, reported: !!scope.quotedActor };
  return { actor: speaker, body: text, reported: false };
}

function classify(body, reference, actor, field, roles, ballot) {
  if (field === '身份声明' && roles.has(body)) return { kind: 'claim', role: roles.get(body) };
  if (field === '行动计划' && /^(?:自票|这票给我自己)$/.test(body) && actor) return { kind: 'vote', target: actor };
  if (field === '行动计划' && /^(?:投)?[1-9]\d*号?$/.test(body)) {
    return { kind: 'vote', target: Number(body.match(/[1-9]\d*/)[0]) };
  }
  if (/^(?:我)?(?:弃票|选择弃票)$/.test(body)) return { kind: 'abstain', scope: 'vote' };
  const past = body.match(/^(?:我)?(?:上一轮|上轮|昨天|昨日|刚才)?(?:我)?(?:已经|已)?(?:投给了|投了|投过)([1-9]\d*)号?$/)
    ?? body.match(/^(?:我)?(?:上一轮|上轮|昨天|昨日|刚才)(?:我)?(?:投给?|出)([1-9]\d*)号?$/);
  if (past) return { kind: 'pastVote', target: +past[1] };
  const who = body.match(/(?<!\d)([1-9]\d*)(?!\d)/)?.[1];
  if (rejection.test(body)) return { kind: 'reject', target: who ? +who : reference };
  if (ballot && /^(?:我)?(?:退水|退选)(?:了)?$/.test(body)) return { kind: 'withdraw', scope: 'sheriff' };
  if (/^(?:我)?(?:退水|不跳了|(?:撤回|收回)(?:刚才的)?(?:身份声明|身份|起跳))$/.test(body)) {
    return { kind: 'withdraw', scope: 'claim' };
  }
  if (/^(?:我)?(?:(?:撤回|收回|取消)(?:我)?(?:刚才的|之前的)?(?:票向|票|投票|倾向)?|撤票|还?没定票|先?不投了|还?没(?:有)?(?:决定|想好)投谁|改主意了)$/.test(body)) {
    return { kind: 'withdraw', scope: 'vote' };
  }
  const cancelled = body.match(/^(?:我)?(?:撤回|收回|取消)(?:刚才)?投(?:给)?([1-9]\d*)号?(?:的决定|的票)?$/);
  if (cancelled) return { kind: 'withdraw', target: +cancelled[1], scope: 'vote' };
  const numbered = body.match(/^(?:我(?:就?是|不是))?([1-9]\d*)号(.+)$/);
  if (numbered && +numbered[1] === actor && roles.has(numbered[2])) {
    return { kind: 'claim', role: roles.get(numbered[2]) };
  }
  const role = body.match(/^(?:我)?(?:没(?:有)?说我?)?(?:并非|不是|不跳|是|就是|真是|跳|认|底牌是|身份是)(?:个|一张|1张)?(.+?)(?:了)?$/);
  if (role && roles.has(role[1])) return { kind: 'claim', role: roles.get(role[1]) };

  const guess = body.match(/^(?:我)?(?:猜|猜测|推测|觉得|认为|怀疑)?([1-9]\d*)号?(?:可能|大概)?(?:是|像)(.+)$/);
  if (guess && roles.has(guess[2]) && roles.get(guess[2]) !== 'WOLF') {
    return { kind: 'roleGuess', target: +guess[1], role: roles.get(guess[2]) };
  }

  const check = body.replace(',', '').match(/^(?:我)?(?:昨晚|昨夜|首夜|第(?:[一二三四五六七八九十]+|\d+)晚)?(?:我)?(?:查验|验|查|给)(?:了|的)?([1-9]\d*)号?(?:的结果|玩家|结果)?(?:是|为|发|一个)?(查杀|金水|好人|狼|狼人)$/)
    ?? body.match(/^([1-9]\d*)号?(?:是)?(?:我(?:的|验的)?)?(查杀|金水)$/);
  if (check) return { kind: /狼|查杀/.test(check[2]) ? 'checkWolf' : 'checkGood', target: +check[1] };

  const result = body.match(/^(?:我)?(?:昨晚|昨夜|首夜)?(?:我的)?(查杀|金水)(?:是|了)?([1-9]\d*)号?$/);
  if (result) return { kind: result[1] === '查杀' ? 'checkWolf' : 'checkGood', target: +result[2] };

  // 只把带本人主语或明确票向、单一座位的倾向用于预测。
  const leaning = body.match(/^(?:我(?:今天|这轮|本轮|目前|当前)?(?:这票|这一票|的票)?|这(?:一)?票|票)(?:不再|不|更|比较)?倾向于?(?:改投|投给?|出|放逐)([1-9]\d*)号?$/);
  if (leaning) return { kind: 'vote', target: +leaning[1], leaning: true };
  const vote = body.match(/^(?:我)?(?:今天|这轮|本轮)?(?:这票|这一票|的票|票我?)?(?:还|先|也|才|就|一定|肯定|决定|确定|可能|或许|倾向于?|准备|打算|考虑|没说)?(?:不再|不会|不|会|要|想)?(改投|改票(?:给|投)?|投给|投|票给|给|放在|出|放逐)([1-9]\d*号?|他|她)(?:了|吧|吗|呢)?$/);
  if (vote && (!['给', '放在'].includes(vote[1]) || body.includes('票'))) {
    const target = /他|她/.test(vote[2]) ? reference : Number.parseInt(vote[2], 10);
    return { kind: 'vote', target };
  }
  const stance = body.match(/^(?:我)?(?:并)?(?:不)?(?:觉得|认为|相信|信|认定|感觉|看|怀疑)?([1-9]\d*)号?(?:可能|很|更|有点|大概)?(?:不)?(?:是|像|偏|为)?(狼|狼人|好人|好|铁好|狼面大|可疑)$/);
  if (stance) return { kind: /狼|可疑/.test(stance[2]) ? 'suspect' : 'trust', target: +stance[1] };
  const opinion = body.match(/^(?:我)?(?:更|最|比较|不再|不)?(怀疑|怀疑是|怀疑过|怀疑对象是|怀疑的是|踩|怀疑上|信|相信|保|认好|站边)([1-9]\d*)号?$/);
  if (opinion) return { kind: /怀疑|踩/.test(opinion[1]) ? 'suspect' : 'trust', target: +opinion[2] };
  return { kind: 'unknown', target: who ? +who : null };
}

function parseSpeech({ day, round, seat: speaker, text, lastWord, sheriff }, eventIndex, size) {
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  const parts = fragments(text, size, sheriff);
  const statements = [];
  for (const [i, part] of parts.entries()) {
    const { field, scope } = part;
    if (scope.parent && !Object.hasOwn(scope, 'quotedActor')) {
      scope.quotedActor = scope.parent.previous ?? scope.parent.quotedActor;
      scope.parent.previous = null;
      scope.parent.introducing = false;
    }
    let value = part.text.replace(/^(?:但是|可是|不过|但|那么)/, '').replace(timePrefix, '');
    if (size === twelveSeats.length) value = value.replace(/^(?:放逐|公投|白天|日间)(?:票|时)?(?=我)/, '');
    const startsCondition = conditionIntro.test(value) || condition.test(value);
    if (startsCondition) scope.reference = Number(value.match(/(?<!\d)([1-9]\d*)(?!\d)/)?.[1]) || scope.reference;
    const main = value
      .replace(conditionIntro, '')
      .replace(/^[1-9]\d*号?(?:再不|还不|不|没|再没)解释(?:的话)?/, '');
    const { actor, body, reported } = attribute(main, speaker, scope, roles);
    const { kind, target = null, role, scope: subject, leaning } =
      classify(body, scope.reference ?? null, actor, field, roles, part.ballot);
    const next = parts[i + 1];
    const lead = instruction.test(value) || indirect.test(value);
    const introducing = reported && !body;
    if (part.lineEnd && !introducing && !lead) part.end = true;
    const conditional = scope.pendingCondition || startsCondition || field === '改票条件'
      || (kind === 'vote' && !part.end && next?.scope === scope && conditionIntro.test(next.text));
    scope.nonPersonal ||= lead;
    const before = parts[i - 1];
    const directed = !main.includes('我') && before?.scope === scope && !before.end && address.test(before.text);
    const vote = kind === 'vote' || subject === 'vote';
    let mode = 'direct';
    let tentative = false;
    if (reported) mode = 'reported';
    else if (conditional) mode = 'conditional';
    else if (scope.parent || scope.nonPersonal || directed || part.question || kind === 'unknown'
      || kind === 'roleGuess' || kind === 'vote' && /他|她/.test(body)
      || ['追问', '争票', '跟进', '票型核对', '判断依据', '回应质疑', '改票说明', '用药记录', '守护记录', '开枪结果'].includes(field)
      || field === '查验结果' && !['checkWolf', 'checkGood'].includes(kind) || (lastWord && vote)) mode = 'uncertain';
    else if (leaning) {
      tentative = !denial.test(body);
      mode = tentative ? 'uncertain' : 'denied';
    } else if (kind !== 'withdraw' && kind !== 'reject' && denial.test(body)) mode = 'denied';
    else if (kind !== 'withdraw' && uncertainty.test(value)) mode = 'uncertain';
    else if (kind === 'vote' && (!target || /了$/.test(body) || field !== '行动计划'
      && !/^(?:我|改投|改票|票给|票投|票我|这票|这一票)/.test(main))) mode = 'uncertain';
    else if (kind === 'claim' && field !== '身份声明' && !/^(?:我|跳|认|底牌|身份|[1-9]\d*号)/.test(main)) mode = 'uncertain';

    if (target) scope.reference = target;
    scope.previous = reported && !part.end ? actor : null;
    scope.pendingCondition = conditional && !part.end;
    if (part.end) scope.nonPersonal = false;
    // 无正文的引导语延续到下一片。另起栏目时也只传递归属，不继承上一栏的结论。
    scope.introducing = !!scope.previous && (scope.introducing || introducing);
    if (introducing && scope.previous && next) {
      const continuation = next.scope.parent ?? next.scope;
      if (!scope.parent && continuation !== scope) {
        continuation.previous = actor;
        continuation.introducing = true;
      }
      continue;
    }
    const statement = { day, eventIndex, speaker, actor, target, kind, mode, source: part.source };
    if (part.ballot && (vote || kind === 'pastVote')) statement.ballot = part.ballot;
    if (reported && denial.test(body) && !['reject', 'withdraw', 'unknown'].includes(kind)) statement.negated = true;
    if (reported && conditional) statement.conditional = true;
    if (round != null) statement.round = round;
    if (role) statement.role = role;
    if (subject) statement.scope = subject;
    if (tentative) statement.tentative = true;
    statements.push(statement);
  }
  return statements;
}

export function interpret(events, size = eightSeats.length) {
  const statements = [];
  const claims = {};
  let intents = {};
  let day, round;
  for (const [eventIndex, event] of events.entries()) {
    if (day !== event.day || (event.round != null && round != null && round !== event.round)) {
      day = event.day;
      round = event.round;
      intents = {};
    }
    round = event.round ?? round;
    if (event.type === 'vote') delete intents[event.seat];
    if (event.type !== 'speech') continue;
    for (const statement of parseSpeech(event, eventIndex, size)) {
      if ([statement.actor, statement.target].some(s => s != null && !isSeatNumber(s, size))) continue;
      statements.push(statement);
      if (statement.ballot) continue;
      const { speaker, target, kind, mode, role, scope } = statement;
      if (statement.tentative) delete intents[speaker];
      if (mode === 'direct') {
        if (kind === 'vote') intents[speaker] = target;
        if (kind === 'claim') claims[speaker] = role;
        if (scope === 'claim') delete claims[speaker];
        if (scope === 'vote' && (!target || target === intents[speaker])) delete intents[speaker];
      }
      if (mode === 'denied') {
        if (kind === 'vote' && intents[speaker] === target) delete intents[speaker];
        if (kind === 'claim' && claims[speaker] === role) delete claims[speaker];
      }
    }
  }
  return { statements, intents, claims };
}
