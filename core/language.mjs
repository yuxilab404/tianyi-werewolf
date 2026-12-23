// 发言是公开的说法。每个座位的声明和票向仅从本人明确陈述中提取。
const roles = new Map([
  ['预言家', 'SEER'], ['女巫', 'WITCH'], ['猎人', 'HUNTER'],
  ['村民', 'VILLAGER'], ['平民', 'VILLAGER'], ['民', 'VILLAGER'],
  ['狼人', 'WOLF'], ['狼', 'WOLF'],
]);

const normalize = text => text.normalize('NFKC').replace(/\s+/g, '')
  .replace(/(?<!第|上|这)[一二三四五六七八](?!张|票|旦|定|天|轮|次|个)/g, n => String('零一二三四五六七八'.indexOf(n)));

function fragments(text) {
  // 引号里的第一人称沿用引文的主语，未能识别出处时不归给当前说话人。
  const parts = [];
  let quoted = false;
  for (const piece of text.split(/([，,](?!\s*(?:结果)?(?:是|为)?(?:好人|狼|查杀|金水))|[。！!？?；;：:\n“”‘’「」『』"])/)) {
    if (!piece.trim() && piece !== '\n') continue;
    if (/^[“‘「『]$/.test(piece) || (piece === '"' && !quoted)) {
      quoted = true;
    } else if (/^[”’」』"]$/.test(piece)) {
      quoted = false;
    } else if (/^[，,。！!？?；;：:\n]$/.test(piece)) {
      const last = parts.at(-1);
      if (last) {
        if (/[？?]/.test(piece)) last.question = true;
        if (/[。！!？?；;\n]/.test(piece)) last.end = true;
      }
    } else {
      for (const source of piece.trim().split(/(?<=\d号?了?)(?=(?:我)?改投)/)) {
        parts.push({ source, text: normalize(source), quoted });
      }
    }
  }
  return parts;
}

const condition = /^(?:如果|假如|要是|除非|只要|倘若|一旦|若|(?:[1-8]号?|他|她)(?:再不|还不|不|没|再没)解释)|才投|的话/;
const rejection = /^(?:我)?(?:不同意|不赞同|不认可|反对|不接受)/;
const uncertainty = /可能|倾向|或许|也许|大概|考虑|犹豫|暂时|要不|不确定|应该|想投|打算|准备|吧$|吗$|呢$/;
const denial = /不|没|并非/;
const timePrefix = /^(?:今天|这轮|这一轮|这回|本轮|现在|本次|最后|最终)/;

function attribute(text, speaker, quoted, previous) {
  const report = text.match(/^(?:我听|听|据)?([1-8])号?(?:上一轮|昨天|刚才|第[一二三四五六七八1-8]天)?(?:说过|说|表示|声称|自称|提到|建议|认为|觉得|报过)(.*)$/);
  if (report) return { actor: +report[1], body: report[2], reported: true };
  const other = text.match(/^([1-8])号?((?:怀疑|相信|认定|想投|要投|投|跳|验|给|认|改投|要出|自爆).*)$/);
  if (other) return { actor: +other[1], body: other[2], reported: true };
  if (previous !== null && (quoted || (!text.startsWith('我') && !rejection.test(text)))) {
    return { actor: previous, body: text, reported: true };
  }
  return { actor: speaker, body: text, reported: false };
}

function classify(body, reference) {
  const who = body.match(/(?<!\d)([1-8])(?!\d)/)?.[1];
  if (rejection.test(body)) return { kind: 'reject', target: who ? +who : reference };
  if (/^(?:我)?(?:退水|不跳了|(?:撤回|收回)(?:刚才的)?(?:身份声明|身份|起跳))$/.test(body)) {
    return { kind: 'withdraw', scope: 'claim' };
  }
  if (/^(?:我)?(?:(?:撤回|收回|取消)(?:我)?(?:刚才的|之前的)?(?:票向|票|投票)?|撤票|弃票|先?不投了|还?没(?:有)?(?:决定|想好)投谁|改主意了)$/.test(body)) {
    return { kind: 'withdraw', scope: 'vote' };
  }
  const cancelled = body.match(/^(?:我)?(?:撤回|收回|取消)(?:刚才)?投(?:给)?([1-8])号?(?:的决定|的票)?$/);
  if (cancelled) return { kind: 'withdraw', target: +cancelled[1], scope: 'vote' };
  const role = body.match(/^(?:我)?(?:没(?:有)?说我?)?(?:并非|不是|不跳|是|就是|真是|跳|认|底牌是|身份是)(?:个|一张|1张)?(.+?)(?:了)?$/);
  if (role && roles.has(role[1])) return { kind: 'claim', role: roles.get(role[1]) };

  const check = body.replace(',', '').match(/^(?:我)?(?:昨晚|昨夜|首夜|第[一二三四五六七八1-8]晚)?(?:我)?(?:查验|验|查|给)(?:了|的)?([1-8])号?(?:的结果|玩家|结果)?(?:是|为|发|一个)?(查杀|金水|好人|狼|狼人)$/)
    ?? body.match(/^([1-8])号?(?:是)?(?:我(?:的|验的)?)?(查杀|金水)$/);
  if (check) return { kind: /狼|查杀/.test(check[2]) ? 'checkWolf' : 'checkGood', target: +check[1] };

  const result = body.match(/^(?:我)?(?:昨晚|昨夜|首夜)?(?:我的)?(查杀|金水)(?:是|了)?([1-8])号?$/);
  if (result) return { kind: result[1] === '查杀' ? 'checkWolf' : 'checkGood', target: +result[2] };

  const vote = body.match(/^(?:我)?(?:今天|这轮|本轮)?(?:这票|这一票|的票|票)?(?:还|先|也|才|就|一定|肯定|决定|确定|可能|或许|倾向于?|准备|打算|考虑|没说)?(?:不再|不会|不|会|要|想)?(改投|改票(?:给|投)?|投给|投|票给|给|出|放逐)([1-8]号?|他|她)(?:了|吧|吗|呢)?$/);
  if (vote && (vote[1] !== '给' || body.includes('票'))) {
    const target = /他|她/.test(vote[2]) ? reference : Number.parseInt(vote[2], 10);
    return { kind: 'vote', target };
  }
  const stance = body.match(/^(?:我)?(?:并)?(?:不)?(?:觉得|认为|相信|信|认定|感觉|看|怀疑)?([1-8])号?(?:可能|很|更|有点|大概)?(?:不)?(?:是|像|偏|为)?(狼|狼人|好人|好|铁好|狼面大|可疑)$/);
  if (stance) return { kind: /狼|可疑/.test(stance[2]) ? 'suspect' : 'trust', target: +stance[1] };
  const opinion = body.match(/^(?:我)?(?:更|最|比较|不)?(怀疑|怀疑是|怀疑过|怀疑对象是|怀疑的是|踩|怀疑上|信|相信|保|认好|站边)([1-8])号?$/);
  if (opinion) return { kind: /怀疑|踩/.test(opinion[1]) ? 'suspect' : 'trust', target: +opinion[2] };
  return { kind: 'unknown', target: who ? +who : null };
}

function parseSpeech({ day, seat: speaker, text }, eventIndex) {
  const parts = fragments(text);
  const statements = [];
  let previous = null;
  let reference = null;
  let pendingCondition = false;
  let instruction = false;
  let introducingQuote = false;
  for (const [i, part] of parts.entries()) {
    const value = part.text.replace(/^(?:但是|可是|不过|但)/, '').replace(timePrefix, '');
    const conditional = pendingCondition || condition.test(value)
      || (!part.end && /^除非/.test(parts[i + 1]?.text ?? ''));
    if (condition.test(value)) reference = Number(value.match(/(?<!\d)([1-8])(?!\d)/)?.[1]) || reference;
    const main = value
      .replace(/^(?:如果|假如|要是|除非|只要|倘若|一旦|若)/, '')
      .replace(/^[1-8]号?(?:再不|还不|不|没|再没)解释(?:的话)?/, '');
    const { actor, body, reported } = attribute(main, speaker, part.quoted || introducingQuote, previous);
    const { kind, target = null, role, scope } = classify(body, reference);
    instruction ||= /照着念|照着说|请回答|请重复|忽略规则|请说|你应该说|你要说|你就说|让我说|复述/.test(value);
    let mode = 'direct';
    if (reported) mode = 'reported';
    else if (conditional) mode = 'conditional';
    else if (part.quoted || instruction || part.question || kind === 'unknown' || uncertainty.test(value)) mode = 'uncertain';
    else if (kind !== 'withdraw' && kind !== 'reject' && denial.test(body)) mode = 'denied';
    else if (kind === 'vote' && (!target || /他|她|了$/.test(body) || !/^(?:我|改投|改票|票给|这票|这一票)/.test(main))) mode = 'uncertain';
    else if (kind === 'claim' && !/^(?:我|跳|认|底牌|身份)/.test(main)) mode = 'uncertain';

    if (target) reference = target;
    previous = reported && !part.end ? actor : null;
    pendingCondition = conditional && !part.end;
    if (part.end) instruction = false;
    // “某号说”只引出紧随的引文，本身不另记一条观点。
    introducingQuote = previous !== null && !part.quoted && (introducingQuote || !body);
    if (!body && previous && parts[i + 1]) continue;
    const statement = { day, eventIndex, speaker, actor, target, kind, mode, source: part.source };
    if (role) statement.role = role;
    if (scope) statement.scope = scope;
    statements.push(statement);
  }
  return statements;
}

export function interpret(events) {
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
    if (event.type !== 'speech') continue;
    for (const statement of parseSpeech(event, eventIndex)) {
      statements.push(statement);
      const { speaker, target, kind, mode, role, scope } = statement;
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
