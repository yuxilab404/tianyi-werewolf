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
const separators = /(【(?:身份声明|查验结果|用药记录|守护记录|开枪结果|回应质疑|回应提问|改票说明|票型核对|当前判断|判断依据|行动计划|改票条件|争票|追问|跟进)】|[，,](?!\s*(?:结果)?(?:是|为)?(?:好人|狼|查杀|金水))|[。！!？?；;：:\n“”‘’「」『』"'])/;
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
        // 栏目间沿用外层语境。紧邻闭引号时，最后一片正文仍在引号内。
        const from = scope;
        if (field || !last || last.end) scope = {};
        if (last) last.fieldBoundary = { from, to: scope };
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
        if (/[。！!？?；;]/.test(piece)) {
          last.end = true;
          // 闭引号外的句末也结束外层转述，内引号中的句末只管内层。
          if (!scope.parent && last.scope !== scope) {
            last.outerEnd = true;
            scope = {};
          }
        }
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

// 评价请求的宾语可以引出原话。只认紧邻发言名词或转述动词的来源，不把句首被问席当来源。
const speechSource = /(?:([1-9]\d*)号|他|她|有人|别人)(?:刚才|之前|昨天)?(?:(?:说|讲|提到)(?:过)?的?|(?:(?:说|讲)的|的)?(?:这|那)?(?:段|句)?(?:发言|原话|话|陈述|说法|报验|查验)(?:结果)?)(?:是|如下)?$/;
const evaluation = /(?:^|你们?|请|麻烦)(?:怎么看|如何看待|评价|点评)(?=.)/;
const ownTopic = /^(?:至于|说到|轮到|回到)我(?:自己|本人)?$/;

function quotedSource(text, part, next, speaker) {
  if (part.end || !next) return;
  const request = evaluation.test(text);
  if (!part.colon && !part.lineEnd && !request) return;
  const source = text.match(speechSource);
  if (!source && !request) return;
  // “甲对乙说”中，紧邻“说”的是受话人。先还原施事者，再决定是否引述他人。
  const prefix = source && text.slice(0, source.index);
  // 本人用席号作标题时仍是直接发言。“报某席查验”里的席号则是受验者。
  if (!request && Number(source?.[1]) === speaker && !prefix && /^\d+号发言$/.test(text)) return;
  if (source && /报$/.test(prefix) && /^\d+号查验(?:结果)?$/.test(source[0])) {
    if (!request && (/^(?:我)?报$/.test(prefix) ||
        Number(source[1]) === speaker && /(?:该|要)报$/.test(prefix))) return;
    const reporter = prefix.match(/([1-9]\d*)号(?:曾|刚才|当时)?报$/);
    return { actor: Number(reporter?.[1]) || null };
  }
  const sender = source && /^\d+号(?:说|讲|提到)/.test(source[0]) &&
    prefix.match(/(我|他|她|([1-9]\d*)号)(?:对|向|跟)$/);
  if (sender) {
    if (sender[1] === '我' && !request) return;
    return { actor: Number(sender[2]) || null };
  }
  // 只提到席号、并列来源或省略主语时，不能把随后的第一人称断言归给任一席。
  if (!source?.[1] || /\d号?[、和与及跟]$/.test(prefix)) return { actor: null };
  return { actor: +source[1] };
}

// 引文可连续包含多个栏目。未完句的条件约束下一栏，来源还可覆盖整份带栏目的引文。
function carrySource({ scope, fieldBoundary }, introduction) {
  if (!fieldBoundary) return;
  const { from, to } = fieldBoundary;
  if (from.pendingCondition) to.pendingCondition = true;
  const framing = from.report ? { actor: from.previous } : from.nonPersonal ? { actor: null } : undefined;
  const origin = (from === scope ? introduction : undefined) ?? from.reportedBlock ?? framing;
  if (!origin) return;
  to.reportedBlock = origin;
  to.previous = origin.actor;
  to.report = origin.actor !== null ? 'lead' : undefined;
  to.nonPersonal = origin.actor === null;
}

function attribute(text, speaker, scope, roles) {
  const report = text.match(/^(?:我听|听|据)?([1-9]\d*)号?(?:上一轮|昨天|刚才|第(?:[一二三四五六七八九十]+|\d+)天)?(?:说过|说|表示|声称|自称|提到|建议|认为|觉得|报过)(.*)$/);
  if (report) {
    const body = report[2].replace(/^(?:自己|他|她)/, '');
    return { actor: +report[1], body: roles.has(body) ? '是' + body : body, reported: true };
  }
  const other = text.match(/^([1-9]\d*)号?((?:怀疑|相信|认定|倾向|想投|要投|投|跳|验|给|认|改投|要出|自爆).*)$/);
  if (other) return { actor: +other[1], body: other[2], reported: true };
  const previous = scope.previous;
  if (previous && (scope.report || !text.startsWith('我') && !rejection.test(text))) {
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

// 引语既可能先交代来源，也可能在说完几个栏目后才给出来源。只给举证用的分句标注作用域。
// 冒号只拆分句子。说话人可以用“我澄清：”撤销查杀，也可以用它重申本人判断。
const illustration = /假定|假设|假使|设想|想象|试想|换位想|比如|例如|示例|例子|举例|打个比方|模仿|模拟|推演/u;
const quotation = /原话|原句|(?:说|讲)过?的(?!是)|复述|转述|引用|来自\d+号|(?:他|她|别人|某人|有人|\d+号)的(?:话|意思|说法|发言|报验)/u;
const retrospective = /^(?:这|那|此|刚才|前面|上面|以上|上述|上文|刚刚|前一|说的是)/u;
const deniedSpeech = /^(?:我)?(?:并)?(?:(?:从来?)?没(?:有)?|从未|不曾)(?:这么|这样)?(?:说|讲|表示|声称|承诺|提到|表述)过?$/u;
// 先取施事者，再解析受话人和修饰语。“我对他这样说”和“他对我这样说”的末尾相同。
const speechVerb = /(?:说|讲|表述)过?$/u;
const addressee = /(?:对|向|跟)(?:你|他|她|\d+号)$/u;
const manner = /(?:刚才|昨天|也|会|想|曾经|曾|才|还|这样|这么)+$/u;

function otherVoice(text) {
  if (!speechVerb.test(text)) return false;
  const phrase = text.replace(speechVerb, '');
  const actor = phrase.replace(manner, '').replace(addressee, '').replace(manner, '');
  if (/^(?:我|本人)$/u.test(actor)) return false;
  return /(?:他|她|有人|别人|某人|\d+号|让我|口气)$/u.test(actor) || /(?:这样|这么)$/u.test(phrase);
}

// 在引导词处判断否定，不能用句子中与设例无关的否定排除整个假设。
function opensExample({ text, colon }) {
  const cue = illustration.exec(text);
  if (!cue) return false;
  const before = text.slice(0, cue.index);
  const after = text.slice(cue.index + cue[0].length);
  // 所属短语把假设当成讨论对象。若后面直接引出正文，仍按引语核对。
  if (!colon && /(?:他|她|你|我|本人|别人|某人|\d+号)的$/u.test(before) &&
      !/^(?:是|如下)$/u.test(after)) return false;
  return !/(?:别|不|没|并非|无需|不必)(?:用|要|有|是|需要)?(?:再|在)?(?:做|作|说|举)?(?:个)?$/u.test(before) &&
    !/^(?:并)?不成立/u.test(after);
}

// 确认来源要求主语和谓语都指向本人。“这是我转述的原话”不能凭“我”字确认。
const confirmedBySpeaker = /^(?:这|那|以上|上述|刚才)(?:些|段|句|话|说的)*(?:就|正)?是(?:我(?:本人|自己)?|本人)(?:刚才|刚刚|之前)?(?:(?:说|讲)过?)?的(?:原话|原句)?$/u;

function citationFrames(parts, roles, speaker) {
  let block = [];
  let example = false;
  let introduced = false;
  for (const [i, part] of parts.entries()) {
    if (part.scope.parent) {
      if (part.outerEnd) introduced = false;
      continue;
    }
    const next = parts[i + 1];
    const text = part.text;
    if (ownTopic.test(text)) {
      example = false;
      introduced = false;
      block = [];
    }
    const demo = opensExample(part);
    const pointer = retrospective.test(text) || /^我(?:刚才|只|在)/u.test(text) && (part.end || !next);
    const confirmed = confirmedBySpeaker.test(text);
    const quote = quotation.test(text) && !confirmed && !/失实|误解|不准确|不成立/u.test(text);
    if (pointer && (demo || quote) && !part.question && !part.colon && (block.length || part.end)) {
      // 问句可以结束前面的假设，同时也可以是“以上原话”所指的一部分。
      for (const prior of block) prior.framed = true;
      block = [];
      part.framed = true;
      example = false;
      introduced = false;
      continue;
    }
    if (demo || /^(?:我)?(?:如果|假如|要是|倘若|若)(?:$|我(?:是|说|讲))/u.test(text)) example = true;
    const linked = deniedSpeech.test(text) || otherVoice(text) ||
      quote && (part.colon || /(?:是|如下|原话|说的|一句|念|一下|转述|复述)$/u.test(part.source)) || part.colon && /说话|复读/u.test(text);
    // 另起的有主引文有自己的来源。末尾对这段引文的说明不能追溯到先前本人的报验。
    if (next?.scope.parent === part.scope && (linked || quotedSource(text, part, next, speaker))) block = [];
    if (linked && !part.end && !next?.scope.parent) introduced = true;
    // 转述里的身份和下一句查验常属同一份报验，栏目和换行都不单独改变说话人。
    const extendsReport = (example || introduced) && part.end &&
      classify(text, null, speaker, part.field, roles, part.ballot).kind === 'claim';
    if (example || introduced) part.framed = true;
    block.push(part);
    if (part.end && !part.fieldBoundary && !extendsReport) {
      introduced = false;
      if (!demo) example = false;
    }
    if (part.question) {
      example = false;
      introduced = false;
    }
  }
}

function parseSpeech({ day, round, seat: speaker, text, lastWord, sheriff }, eventIndex, size, inspect) {
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  const parts = fragments(text, size, sheriff);
  if (inspect) citationFrames(parts, roles, speaker);
  const statements = [];
  for (const [i, part] of parts.entries()) {
    const { field, scope } = part;
    if (scope.parent && !Object.hasOwn(scope, 'quotedActor')) {
      scope.quotedActor = scope.parent.previous ?? scope.parent.quotedActor;
      // 紧接引导语的引号包住整段直引。已进入转述正文时，内引号不消费外层来源。
      if (scope.parent.report !== 'body') {
        scope.parent.previous = null;
        scope.parent.report = undefined;
        scope.parent.reportedBlock = undefined;
      }
    }
    let value = part.text.replace(/^(?:但是|可是|不过|但|那么)/, '').replace(timePrefix, '');
    if (!scope.parent && !scope.nonPersonal && ownTopic.test(value)) {
      scope.previous = null;
      scope.report = undefined;
      scope.reportedBlock = undefined;
    }
    if (size === twelveSeats.length) value = value.replace(/^(?:放逐|公投|白天|日间)(?:票|时)?(?=我)/, '');
    // “刚才投”中的“才”是时间词的一部分。仅在举证时消歧，保留原始估计的分句和审计。
    const startsCondition = conditionIntro.test(value) || !!inspect && value.startsWith('我') && conditionIntro.test(value.slice(1))
      || condition.test(inspect ? value.replace(/刚才/g, '刚刚') : value);
    if (startsCondition) scope.reference = Number(value.match(/(?<!\d)([1-9]\d*)(?!\d)/)?.[1]) || scope.reference;
    const main = value
      .replace(conditionIntro, '')
      .replace(/^[1-9]\d*号?(?:再不|还不|不|没|再没)解释(?:的话)?/, '');
    const next = parts[i + 1];
    const source = quotedSource(main, part, next, speaker);
    const { actor, body, reported } = source?.actor
      ? { actor: source.actor, body: '', reported: true }
      : attribute(main, speaker, scope, roles);
    const { kind, target = null, role, scope: subject, leaning } =
      classify(body, scope.reference ?? null, actor, field, roles, part.ballot);
    // 否认说过某句话时，后接的内容属于被否认的引文。只在核对公开依据时收紧范围。
    const deniedQuote = inspect && deniedSpeech.test(value);
    const lead = instruction.test(value) || indirect.test(value) || deniedQuote || source?.actor === null && !next.scope.parent;
    const introducing = reported && !body;
    if (part.lineEnd && !introducing && !lead && !(part.colon && startsCondition)) part.end = true;
    const conditional = scope.pendingCondition || startsCondition || field === '改票条件'
      || (kind === 'vote' && !part.end && next?.scope === scope && conditionIntro.test(next.text));
    // 明确否认自己说过的紧邻引语只能撤销同一主张，不能肯定其中的内容。
    if (deniedQuote && !part.end && next && actor === speaker && !reported && !conditional &&
        !scope.parent && !scope.nonPersonal && value.startsWith('我')) next.disavowed = true;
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
      || ['追问', '争票', '跟进', '票型核对', '判断依据', '回应质疑', '回应提问', '改票说明', '用药记录', '守护记录', '开枪结果'].includes(field)
      || field === '查验结果' && !['checkWolf', 'checkGood'].includes(kind) || (lastWord && vote)) mode = 'uncertain';
    else if (leaning) {
      tentative = !denial.test(body);
      mode = tentative ? 'uncertain' : 'denied';
    } else if (kind !== 'withdraw' && kind !== 'reject' && denial.test(body)) mode = 'denied';
    else if (kind !== 'withdraw' && uncertainty.test(value)) mode = 'uncertain';
    else if (kind === 'vote' && (!target || /了$/.test(body) || field !== '行动计划'
      && !/^(?:我|改投|改票|票给|票投|票我|这票|这一票)/.test(main))) mode = 'uncertain';
    else if (kind === 'claim' && field !== '身份声明' && !/^(?:我|跳|认|底牌|身份|[1-9]\d*号)/.test(main)) mode = 'uncertain';

    // 公开引用核对时复用完整分句、票种、归属和否定作用域。原始识别输出不增加字段。
    if (inspect && !(introducing && !part.end && next)) {
      const personal = actor === speaker && !reported && !conditional && !scope.parent && !scope.nonPersonal &&
        !directed && !part.question && field !== '追问' && field !== '争票';
      inspect({
        ...(part.disavowed && !conditional && !reported && !part.question && !denial.test(body) &&
          (actor === speaker || actor == null) && { mention: { kind, target, role, denied: true } }),
        body, ballot: part.ballot, actor, kind, mode, target, tentative, role, scope: subject,
        personal: personal && !part.framed,
        ...(personal && part.framed && { revokeOnly: true }),
      });
    }
    if (target) scope.reference = target;
    scope.previous = reported && !part.end ? actor : null;
    scope.pendingCondition = conditional && !part.end;
    scope.report = scope.previous && (scope.report || introducing) ? (introducing ? 'lead' : 'body') : undefined;
    const introduction = part.end ? undefined : introducing ? { actor } : lead ? { actor: null } : undefined;
    if (part.end) scope.nonPersonal = false;
    carrySource(part, introduction);
    if (part.end) scope.reportedBlock = undefined;
    if (introducing && scope.previous && next) continue;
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

export function citationClauses(event, size) {
  const clauses = [];
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  parseSpeech(event, 0, size, c => {
    if ((c.personal || c.revokeOnly) && (c.kind === 'unknown' || c.kind === 'vote' && c.mode === 'uncertain')) {
      c.mention = citationMention(c.body, c.actor, roles);
    }
    clauses.push(c);
  });
  return clauses;
}

// 对本人说法拆出否定的宾语，仍按原来的主张语法识别。这里只能阻止引用，
// 不能凭“没说要投”反推投票方向，或把多识别的报验加入原始证据表。
function citationMention(body, actor, roles) {
  if (/[吗呢吧]$/.test(body)) return;
  const text = body.replace(/^(?:我(?!的))?(?:刚才|之前|刚刚|现在|目前|已经|从来?|昨晚|昨夜|首夜|第(?:[一二三四五六七八九十]+|\d+)[晚夜])?(?:我(?!的))?(?:并(?!非))?/, '')
    .replace(/^([1-9]\d*号?)我(没(?:有)?|不再)(查验|验|查|报|投)过?(查杀|金水)?$/, '$2$3$1$4');
  const content = text
    .replace(/^(?:没(?:有)?|不再|并非|否认|不是我)(?:说过?|表示过?|承诺过?|讲过?)?(?:我(?!的)|自己)?/, '')
    .replace(/(^[1-9]\d*号?|^我的(?:查杀|金水)|^(?:查验|验|查|报|给)了?[1-9]\d*号?)(?:不是|并非)/, '$1是');
  const denied = content !== text;
  // 同一动作可以把受验席放在动词前后。归一化后仍要求整句符合单一主张。
  const normalized = content.replace(/^(?:报|发|给)(?:了|过)?(?=[1-9])/, '验')
    .replace(/^([1-9]\d*号?)是我(?:查验|验|报|发)的/, '验$1')
    .replace(/([1-9]\d*号?)发的/, '$1发')
    .replace(/^(?:报|发)(?=查杀|金水)/, '')
    .replace(/^(?:验|查验|查)过/, '验')
    .replace(/^(?:我的)?(查杀|金水)给/, '$1是')
    .replace(/(改投|改票)给?了?(?=[1-9])/, '$1');
  const mention = classify(normalized, null, actor, null, roles);
  if (denied && /^(?:验|查验|查|报)了?([1-9]\d*)号?$/.test(normalized)) {
    return { kind: 'check', target: mention.target, denied };
  }
  if (mention.kind === 'unknown') return;
  const changed = !denied && mention.kind === 'vote' && /^(?:这票|这一票|的票)?改(?:投|票)/.test(normalized);
  return { ...mention, denied, changed };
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
