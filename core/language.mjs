import { eightSeats, isSeatNumber, twelveSeats } from './board.mjs';
import { ballotTopic, exileWindow, markBallots } from './ballot-scope.mjs';
import { speechTokens, speechLines } from './seat-text.mjs';
import { claimRoles } from './speech-fields.mjs';
import { check, namedWithdrawal, revokesClaim, superseded } from './vote-origin.mjs';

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
  // 同一夜次的两种写法等长，归一后仍能用原文下标举证和撤回。
  return compact.replaceAll('首晚', '首夜').replace(/(?<![第上这零一二三四五六七八九十百千万两])[一二三四五六七八九](?![零一二三四五六七八九十百千万两张票旦定天轮次个])/g,
    n => String('零一二三四五六七八九'.indexOf(n)));
}

// 分句保留引号层级和栏目。引文中的句号只结束内层句子，不结束引述。
const pairs = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
const separators = /(【(?:身份声明|查验结果|用药记录|守护记录|开枪结果|回应质疑|回应提问|改票说明|票型核对|当前判断|判断依据|行动计划|改票条件|争票|追问|跟进)】|、(?=\s*(?:第[一二三四五六七八九十\d０-９]+[晚夜]|首[晚夜]|昨晚|昨夜|前晚|前夜))|[，,](?!\s*(?:结果)?(?:是|为)?(?:好人|狼|查杀|金水))|[。！!？?；;：:\n“”‘’「」『』"'])/;
function fragments(text, size, sheriff, day, round) {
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
    // 仅协议栏目可切换字段。自拟标题仍是一段有来源的文字，不能在换行后吞掉。
    if (piece.startsWith('【') && piece.endsWith('】') && separators.exec(piece)?.[0] === piece &&
        !(size === twelveSeats.length && ballotTopic(piece))) {
      if (!quotes.length) {
        // 栏目间沿用外层语境。紧邻闭引号时，最后一片正文仍在引号内。
        const from = scope;
        if (field || !last || last.end) scope = {};
        if (last) last.fieldBoundary = { from, to: scope };
        field = piece.slice(1, -1);
      }
    } else if (piece === quotes.at(-1)?.end) {
      scope.close = cursor;
      scope = quotes.pop().scope;
    } else if (pairs.has(piece)) {
      quotes.push({ end: pairs.get(piece), scope });
      scope = { parent: scope, open: offset };
    } else if (/^[、，,。！!？?；;：:\n]$/.test(piece)) {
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
  if (/撤回|收回/u.test(text)) bindWithdrawal(parts, text, size, day);
  markBallots(parts, sheriff);
  voteFrames(parts, day, round);
  return parts;
}

// 限定语只修饰票意。先解析封闭的日期、票轮和本人主语，剩余谓语仍交给原动作语法。
// 取发言当天而非查询窗口的日期，避免今天的回放把昨天的表态重新定性。
const voteTime = /^(?:(?:本|这)(?:局|盘|把|桌|轮|次)|这一轮|今[天日]|现在|当前|目前|最后|最终|(?:放逐|公投|白天|日间)票?(?=我|首|第|复|重|PK)|([昨明前后][天日]|[上下]一?轮)|第([一二三四五六七八九十\d]+)[天日]|D(\d+)|(首轮|首投|第[一1]轮)|(复投|重投|PK|第[二2]轮))(?:时)?/iu;
const qualifier = /^(?:但(?:是)?|可是|不过|那么)/u;
const voteCorrection = /^(?:我)?(?:现在)?(?:正式)?(?:更正|改口)(?:为|成)?(?=(?:改)?投)/u;
const voteProviso = /^(?:前提[是为]|条件是|除非)/u;
const limitation = /^(?:只|仅)(?:当|在|限于?)/u;
// “某席再不……，我投……”的前件可以有任意宾语。只约束票意，不能据此否定身份或报验。
const pendingAction = /^(?:[1-9]\d*号?|[他她你])再(?:不|没)(?!.*(?:也|都|无所谓|随便)).+/u;
const backwardTime = /^(?:[这那](?:句话?|票)?|刚才)?(?:说的|指的)?是/u;

function voteTimePrefix(text, day, round) {
  let body = text.replace(qualifier, '');
  let self = false, marked = false, outside = false;
  while (body) {
    if (!self && body.startsWith('我')) {
      self = true;
      body = body.slice(1);
    }
    const time = voteTime.exec(body);
    if (!time) break;
    const [, relative, ordinal, short, first, second] = time;
    const n = ordinal && (/^[一二三四五六七八九十]$/u.test(ordinal) ?
      '〇一二三四五六七八九十'.indexOf(ordinal) : Number(ordinal));
    outside ||= !!relative || !!ordinal && n !== day || !!short && Number(short) !== day ||
      !!first && round !== 1 || !!second && round !== 2;
    body = body.slice(time[0].length);
    marked = true;
  }
  if (voteCorrection.test(body)) {
    body = body.replace(voteCorrection, '');
    self = marked = true;
  }
  return { marked, outside, body: self ? '我' + body : body };
}

function voteFrames(parts, day, round = 1) {
  let outside = false, premise = false, pending = false;
  for (const [i, part] of parts.entries()) {
    const before = parts[i - 1];
    const linked = before && !before.end && !before.fieldBoundary && before.scope === part.scope &&
      (!before.lineEnd || before.colon);
    if (!linked) outside = premise = pending = false;
    const frame = voteTimePrefix(part.text, day, round);
    if (frame.marked) {
      part.voteBody = frame.body;
      // “明天，首投”是两个同时成立的限定词，已说完前一动作后才允许切换。
      outside = frame.outside || outside && before?.voteBody === '';
    }
    part.offRound = outside;
    part.voteHead = conditionIntro.test(frame.body.replace(/^我/u, '')) || voteProviso.test(frame.body);
    premise ||= part.voteHead;
    if (pendingAction.test(frame.body)) pending = part.voteHead = true;
    part.pendingAction = pending;
    part.votePremise = premise;
    if (!before || before.scope !== part.scope || before.fieldBoundary || part.question) continue;
    const text = part.text.replace(qualifier, '');
    // “除非……，否则我改投”可以是另一句改票预案，独立的“前提是”直接限制前一票。
    if (voteProviso.test(text) && (!text.startsWith('除非') || !before.end || !parts[i + 1] || part.end)) {
      before.proviso = true;
    }
    const pointer = backwardTime.exec(text);
    if (pointer && !before.scope.parent) {
      const tail = voteTimePrefix(text.slice(pointer[0].length), day, round);
      if (tail.outside && /^(?:的?(?:预案|计划|票))?$/u.test(tail.body)) before.offRound = true;
    }
  }
}

function pastVote(body) {
  return body.match(/^(?:我)?(?:上一轮|上轮|昨天|昨日|刚才)?(?:我)?(?:已经|已)?(?:投给了|投了|投过)([1-9]\d*)号?$/)
    ?? body.match(/^(?:我)?(?:上一轮|上轮|昨天|昨日|刚才|已经|已)(?:我)?(?:投给?|出)([1-9]\d*)号?$/);
}

// 模型仍读完整原文。日期、轮次或票种不符时，核对每个候选的原文区间。
export function exileAnchor({ text, sheriff, day, round, afterVote }, size) {
  if (sheriff || afterVote) return () => false;
  const parts = fragments(text, size, sheriff, day, round);
  for (const p of parts) {
    if (!p.scope.parent && pastVote(p.voteBody ?? p.text)) p.offRound = true;
  }
  if (!parts.some(part => part.ballot || part.offRound)) return;
  const tokens = speechTokens(text, size).filter(t => t.target);
  return (target, [start, end]) => parts.some(p =>
    !p.scope.parent && !p.ballot && !p.offRound && p.start <= start && end <= p.endOffset) &&
    tokens.some(t => t.target === target && t.start >= start && t.end <= end);
}

const conditionIntro = /^(?:我是说)?(?:如果|假如|假设|要是|除非|只要|倘若|一旦|若|只有|否则|不然)/;
const condition = /^(?:[1-9]\d*号?|他|她)(?:再不|还不|不|没|再没)解释|才投|的话/;
const rejection = /^(?:我)?(?:不同意|不赞同|不认可|反对|不接受)/;
const uncertainty = /可能|倾向|或许|也许|大概|考虑|犹豫|暂时|要不|不确定|应该|想投|打算|准备|吧$|吗$|呢$/;
const denial = /不|没|并非/;
const timePrefix = /^(?:今天|这轮|这一轮|这回|本轮|现在|当前|目前|本次|最后|最终)/;
const instruction = /照着念|照着说|跟我念|跟我说|请你?(?:回答|重复|说)|忽略规则|你(?:应该|要|就)说|让我说|复述|引用|转述|听我说|听好了|建议大家|全体注意|^(?:请)?(?:别|不要)(?:再)?(?:说|讲|重复)$/;
const indirect = /^(?:上轮|上一轮|昨天|刚才|我没(?:有)?说|(?:你|他|她|有人|别人)(?:表示|说过?|提到))$/;
const address = /^(?:各位|大家|你们|你|[1-9]\d*号)$/;

// 评价请求的宾语可以引出原话。只认紧邻发言名词或转述动词的来源，不把句首被问席当来源。
const speechSource = /(?:([1-9]\d*)号|他|她|有人|别人)(?:刚才|之前|昨天)?(?:(?:说|讲|提到|写|拟)(?:过)?的?|(?:(?:说|讲)的|的)?(?:这|那)?(?:段|句)?(?:发言(?:记录|原文|稿)?|原话|话|台词|陈述|说法|意思|身份声明|报告|报验|查验)(?:结果)?)(?:是|如下)?$/;
const evaluation = /(?:^|你们?|请|麻烦)(?:怎么看|如何看待|评价|点评)(?=.)/;
const clauseBody = text => text.replace(qualifier, '').replace(timePrefix, '');
const ownTopic = /^(?:至于|说到|轮到|回到|说回)我(?:自己|本人)?$/;

// 先拆数量宾语，再从谓语前辨认说话人和受话人。“请你重复”和“我重复”不能共用主语。
// 数量只约束没有引号的连续句，独立引号仍按自身的起止位置处理。
const utterance = /(?:以下|下面|接下来)?(?:这|那)?([一二两三四五六七八九十]|\d{1,2})?(句|段)(?:话|发言)?$/u;
const speaking = /(?:说|讲|问|念|提到|自述|声明|声称|表示|表述|重复|申辩|自辩|辩解)(?:了|过)?(?:的(?:是)?)?$/u;
const requestVerb = /^(?:[1-9]\d*号)?(?:请|麻烦|劳烦|你|大家|跟着?我|照着?|按着?).*(?:重复|复读|跟读|朗读|念|读)(?:下|[一两\d](?:下|遍|次))?$/u;

function sentenceCount(object) {
  const n = object?.[1];
  return object?.[2] === '句' && n && (Number(n) || '〇一二三四五六七八九十'.indexOf(n.replace('两', '二')));
}

function speakerLead(text, speaker) {
  const object = utterance.exec(text);
  const phrase = object ? text.slice(0, object.index) : text;
  const verb = speaking.exec(phrase);
  if (!verb) return;
  const subject = senderOf(phrase.slice(0, verb.index).replace(/^(?:据|我?听)/u, ''));
  const who = speechActor(subject, speaker);
  if (who === 'unknown') {
    // 谓语明确但修饰语过长时，另有他席或第三人称主语仍然不能按本人自述处理。
    if (/(?:[1-9]\d*号|他|她|别人|有人|某人|谁)/u.test(subject) ||
        speechDenial(text) || denial.test(subject) || futureTime.test(subject) ||
        /人|大家/u.test(subject) && !subject.startsWith('本人')) return { actor: null };
    return;
  }
  if (who === 'self') return verb[0].startsWith('问') ? { actor: null } : { self: true };
  return { actor: Number.parseInt(subject, 10) || null, sentences: sentenceCount(object) };
}

function quotedSource(text, part, next, speaker) {
  if (part.end || !next) return;
  const label = /^【([^【】]+)】(.*)$/u.exec(text);
  if (label) text = label[2] || label[1];
  const request = evaluation.test(text);
  const lead = speakerLead(text, speaker);
  if (lead && !request) return lead.self ? undefined : lead;
  const source = text.match(speechSource);
  // “某席这段话是……”引出原话，逗号与冒号不改变主语。仅提到某席的发言不转移归属。
  if (!part.colon && !part.lineEnd && !part.fieldBoundary && !request &&
      !(source?.index === 0 && /(?:是|如下)$/u.test(text))) return;
  if (!source && !request) {
    // 标题只写席号时按该席归属。另有未解的文字时，冒号或换行仍可引出他人的稿件，
    // 不猜具体说话人。逗号前的称呼和“我回应某号”都不转移归属。
    if (replyTo.test(clauseBody(text))) return;
    if (speechActor(text, speaker) === 'other') return { actor: Number.parseInt(text, 10) || null };
    const other = text.match(/[1-9]\d*号|他|她|别人|有人|某人/gu)?.some(w => speechActor(w, speaker) === 'other');
    if (other && (part.colon || part.lineEnd && part.fieldBoundary)) return { actor: null };
    return;
  }
  // “甲对乙说”中，紧邻“说”的是受话人。先还原施事者，再决定是否引述他人。
  const prefix = source && text.slice(0, source.index);
  // 本人用席号作标题时仍是直接发言。“报某席查验”里的席号则是受验者。
  if (!request && Number(source?.[1]) === speaker && !prefix && /^\d+号的?(?:发言(?:记录|原文)?|查验结果|身份声明)$/u.test(text)) return;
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
  if (from.disputed) to.disputed = true;
  if (from.planned) to.planned = true;
  const framing = from.report ? { actor: from.previous } : from.nonPersonal ? { actor: null } : undefined;
  const origin = (from === scope ? introduction : undefined) ?? from.reportedBlock ?? framing;
  if (!origin) return;
  to.reportedBlock = origin;
  to.sentences = from.sentences;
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

// 只解释发言人使用的夜次，不把夜号当席号，也不用当前回放日替发言人补齐未来结果。
function datedEntry(text, day) {
  const hit = /^(?:我)?(首夜|[昨前][晚夜]|第([一二三四五六七八九十〇\d]+)[夜晚])(.*)$/u.exec(text);
  if (!hit) return;
  const [, when, number, body] = hit;
  const digit = v => '〇一二三四五六七八九'.indexOf(v);
  const night = when === '首夜' ? 1 : when.startsWith('昨') ? day : when.startsWith('前') ? day - 1 :
    /^[1-9]\d*$/u.test(number) ? Number(number) : /^十[一二三四五六七八九]?$/u.test(number)
      ? 10 + digit(number.slice(1)) : number.length === 1 ? digit(number) : null;
  return { body, night, past: Number.isSafeInteger(day) && night > 0 && night <= day };
}

// 允许夜次单独作相邻分句的时间状语。“从某天早上往前数一夜”到达当天白昼之前的夜晚。
function precedingNight(text, day) {
  const when = datedEntry(text, day);
  if (when && !when.body) return when;
  const offset = /^(?:从)?([今昨])[天日](?:早上|早晨|清晨)(?:往|向)前数([一二两三四五六七八九1-9])夜$/u.exec(text);
  if (!offset) return;
  const count = Number(offset[2]) || '〇一二三四五六七八九'.indexOf(offset[2].replace('两', '二'));
  const night = day - Number(offset[1] === '昨') - count + 1;
  return { night, past: Number.isSafeInteger(day) && night > 0 && night <= day };
}

const verdict = (target, result) => ({
  kind: /狼|查杀/u.test(result) ? 'checkWolf' : 'checkGood', target: Number(target),
});

// 每个条目绑定一个明确夜次，不能跨越引号、栏目或句末借用另一条的目标和结果。
function nightList(parts, start, day, size, guard, label) {
  const pending = [];
  const nights = new Set();
  for (let i = start; i < parts.length; i++) {
    const row = parts[i];
    const entry = datedEntry(row.text, day);
    if (!entry?.past || row.scope !== parts[start].scope || row.question || nights.has(entry.night)) return;
    nights.add(entry.night);
    if (guard) {
      const match = /^守(?:护)?了?([1-9]\d*)号$/u.exec(entry.body);
      if (entry.body !== '空守' && !(match && isSeatNumber(Number(match[1]), size))) return;
    } else {
      const hit = /^([1-9]\d*)号(?:是|为)?(金水|查杀|狼人|狼|好人)$/u.exec(entry.body);
      if (!hit || !isSeatNumber(Number(hit[1]), size) || !label && !/金水|查杀/u.test(hit[2])) return;
      pending.push([row, verdict(hit[1], hit[2])]);
    }
    if (row.end || row.lineEnd || row.fieldBoundary || i === parts.length - 1) return pending;
  }
}

// 省略动作时，只由完整标题和连续清单共同给出语义。保留原分句和偏移，
// 后续仍逐条检查来源、条件、否认与撤销。守卫记录仅支持自称，不构造夜间事实。
function markNightLists(parts, speaker, day, size, roles) {
  for (const [i, part] of parts.entries()) {
    if (!datedEntry(part.text, day)) continue;
    const before = parts[i - 1];
    const opening = i === 1 && !before.end && !before.lineEnd && !before.fieldBoundary &&
      !before.scope.parent && before.scope === part.scope && (!before.field || before.field === '身份声明');
    const intro = opening && before.colon && roles.has('守卫') && /^(?:我|([1-9]\d*)号)报守卫$/u.exec(before.text);
    const guard = intro && (!intro[1] || Number(intro[1]) === speaker);
    const claim = opening && heldRole(before.text, roles) === 'SEER';
    const label = part.field === '查验结果' && (!before || before.fieldBoundary) ||
      before && !before.end && /^(?:我的)?(?:累计查验(?:结果)?|查验结果|确定查验)$/u.test(before.text);
    if (!guard && !label && !claim) continue;
    const rows = nightList(parts, i, day, size, guard, label);
    if (!rows) continue;
    if (guard) before.nightAction = { kind: 'claim', role: roles.get('守卫') };
    for (const [row, act] of rows) row.nightAction = act;
  }
}

const correction = /^(?:我)?(?:现在)?(?:正式)?(?:更正|改口)(?:一下)?$/u;
const futureTime = /^(?:我)?(?:今[晚夜]|[明后][晚夜天日]|下[一1][晚夜])/u;
const planLabel = /^(?:我)?(?:接下来)?(?:警徽流|拟验|验人计划|计划(?:验人)?|准备验|打算验)$/u;
function plannedChecks(text) {
  const label = text.replace(futureTime, '');
  return !!text && (!label || planLabel.test(label));
}
const disputedChecks = /^(?:(?:我)?(?:否认|不曾|并非|没(?:有)?|不)(?:更正|改口|(?:刚才|前面|上面)?(?:这|那)?(?:条|次|个|句|段)?(?:话|说法|表述|(?:报验|查验)(?:结果)?))?|(?:他|她|别人|有人|\d+号)(?:说我?)?(?:更正|改口))$/u;

// 一段中可以先回忆别局、再回到本局。只在同一引号层内传播叙述背景。
// 后置的“这句”只限制相邻一句，不取消本局其他报验。
const elsewhere = /(?:上|前)(?:[一1]?(?:盘|局|把|桌)|[一1]场)|(?:过去|之前|上次)那(?:盘|局|把|桌|场)/u;
const here = /^(?:但|不过|现在)?(?:说回|回到|换回)?(?:本|这(?:一|1)?)(?:盘|局|把|桌|场)/u;
const ownTurn = (value, before) => ownTopic.test(value) ||
  before?.end && /^(?:说回|回到|换回)/u.test(value) && here.test(value);
const manuscript = /(?:抄|摘录|转写|照搬).*(?:话|段|句)|(?:话|段|句).*(?:抄|摘录|转写)|(?:明天|明日|下[一1]?轮|准备|打算).*(?:报|讲|说|念|轮到我)|(?:照|按|以).*(?:稿|口吻|语气).*(?:说|念|读|讲)|(?:替|帮|给)我(?:写|拟|整理)的|(?:文稿|稿子|拟稿|念稿|读稿)$/u;
const reaffirm = /^我(?:本人)?(?:现在)?正式(?:重申|确认|追认)/u;

// 栏目标题可以加引号、方括号。标题本身不提供说话人，沿用标题前的领属或转述关系。
// 不把标题和正文拼回原文，保留模型锚点以及引号内外各自的句界。
const reportField = /^(?:身份声明|查验结果)$/u;
function reportOwner(part, next, speaker) {
  if (!next || part.end) return;
  const label = part.fieldBoundary ? next.field : next.scope.parent === part.scope && next.text;
  if (!reportField.test(label)) return;
  const header = { colon: true };
  return quotedSource(part.text, header, next, speaker) ??
    (part.text.endsWith('的') ? quotedSource(part.text + label, header, next, speaker) : undefined);
}

// “我昨天说”和“昨天我说”共用一个施事者和时点。日期只传给同句的报验，
// 回忆中的退水、否认或撤回不能充当本轮动作。无法还原原发言日时不采信相对夜次。
function selfSpeech(text) {
  const match = /^(?:我([昨前][天日]|上[一1]?轮|之前|当时)|([昨前][天日]|上[一1]?轮|之前|当时)我)(?:就|曾经|已经)?(.*)$/u.exec(text);
  if (match) return { time: match[1] ?? match[2], body: match[3] };
}

function reportedDay(value, day) {
  const lead = selfSpeech(value);
  if (!lead || speaking.exec(lead.body)?.index !== 0 && !/^(?:报|报验)过?了?(?:的(?:是)?)?$/u.test(lead.body)) return;
  return /^[昨前]/u.test(lead.time) ? day - (lead.time.startsWith('昨') ? 1 : 2) : 0;
}

function reportFrames(parts, roles, speaker, day) {
  let outside = false;
  let draft = false;
  let owner, leftField;
  for (const [i, part] of parts.entries()) {
    if (part.scope.parent) continue;
    const text = part.text;
    const current = here.test(text);
    // 说回本人后，转述末尾的栏目不再限制本人的新话题。新栏有独立的 scope。
    const before = parts[i - 1];
    if (before?.end && before.scope === part.scope && (before.framed || before.reportOwner || before.draft) &&
        ownTurn(clauseBody(text), before)) leftField = part.scope;
    if (leftField === part.scope) part.field = undefined;
    if (current) outside = false;
    if (current || ownTopic.test(clauseBody(text))) {
      draft = false;
      owner = undefined;
    }
    const old = elsewhere.exec(text);
    const abroad = affirmativeCue(part, old);
    if (abroad) {
      // 转折词独立于指代，先判定局次是对前文的补充还是下文的背景。
      const reference = text.replace(qualifier, '');
      const subject = /^(.*?)(?:说|讲|指)的是$/u.exec(text.slice(0, old.index).replace(qualifier, ''))?.[1];
      // 本人明确补充上一句的局次。开篇、别人谈起上局，或已给出上局的具体内容时仍是新话题。
      const back = /^(?:这|那|刚才|上句|前句|说的是|以上)/u.test(reference) ||
        i > 0 && !part.question && subject && speechActor(senderOf(subject), speaker) === 'self' &&
        /^(?:的事(?:情)?)?$/u.test(text.slice(old.index + old[0].length));
      if (back) {
        for (let j = i - 1; j >= 0 && !parts[j].scope.parent; j--) {
          parts[j].outside = true;
          if (!reference.startsWith('以上') && parts[j - 1]?.end) break;
        }
      }
      outside = !back;
    }
    // 栏目切换不能把未说完的计划、否认或稿件变成实际行动。独立句恢复本人语境，
    // 唯一的连续结构是身份声明紧跟其查验，和引文跨栏的边界一致。
    const value = clauseBody(text);
    if (before?.scope === part.scope && !before.end && !before.fieldBoundary && !current && !ownTopic.test(value)) {
      part.reportDay = reportedDay(clauseBody(before.text), day) ?? before.reportDay;
    }
    const next = parts[i + 1];
    const demo = illustrationCue(text);
    const heading = part.colon || part.fieldBoundary;
    const standalone = demo && !part.end && /^(?:我(?:本人)?|本人)?(?:只|仅)?(?:是)?(?:在)?$/u.test(text.slice(0, demo.index)) &&
      /^(?:说)?$/u.test(text.slice(demo.index + demo[0].length));
    draft ||= affirmativeCue(part, manuscript.exec(text)) ||
      heading && (disputedChecks.test(value) || plannedChecks(value) || rejection.test(value)) ||
      affirmativeCue(part, demo) && (heading || standalone);
    part.reportOwner = owner;
    owner = reportOwner(part, next, speaker) ?? owner;
    part.outside = outside || abroad;
    if (abroad && old.index === 0) part.prefix = old[0];
    // 未来时态也能直接修饰验人动作。仅标题可延伸到后续条目，整句拟验不阻断下一句回顾。
    const futureCheck = (futureTime.test(value) || part.field === '行动计划') && /验|查|金水/u.test(value);
    part.draft = draft || futureCheck;
    // 冒号后完整的直引已经包住了稿件，外层另起一句不属于这份稿件。
    const directQuote = part.colon && next?.scope.parent === part.scope && !reportField.test(next.text);
    if ((draft || owner) && (directQuote || part.end && !continuesClaim(part, next, speaker, roles))) {
      draft = false;
      owner = undefined;
    }
  }
}

// 引文默认不属于说话人。只接受单条完整、带本人主语的报验及引号外本人
// 明确认领为本局查验的组合。复述、认同发言内容、多个引文都不能转让归属。
function adoptedReport(parts) {
  const quotes = parts.filter(p => p.scope.parent);
  if (quotes.length !== 1) return;
  const [quote] = quotes;
  const i = parts.indexOf(quote);
  if (!quote.text.includes('我') || quote.question || quote.scope.parent.parent ||
      parts.some(p => p.outside || p.question || p.field || conditionIntro.test(clauseBody(p.text)))) return;
  const lead = parts.slice(0, i).map(p => p.text).join('');
  if (lead && !/^(?:他|她|你|你们|[1-9]\d*号)(?:昨天|之前|刚才)?(?:说|提到|转述|整理|写|记录)(?:过|的(?:是)?)?$/u.test(lead)) return;
  // 追认日未必是转述发生日。相对夜次缺少可靠的原始日期，不能按今天换算。
  if (/^(?:我)?[昨前][晚夜]/u.test(quote.text) && /昨天|之前/u.test(lead)) return;
  const rest = parts.slice(i + 1).map(p => p.text).join('')
    .replace(/^是(?:他|她|你|你们|[1-9]\d*号)(?:替|帮)我(?:整理|写)的/u, '');
  const own = /^(?:本局(?:我|本人)|(?:我本人|我|本人)本局)的?查验(?:结果)?$/u;
  const binding = /^我(?:现在)?(?:正式)?(?:认领|追认|确认)(?:为|是)(.+)$/u.exec(rest);
  const confirm = /^这(?:就)?是(.+)我(?:现在)?(?:正式)?(?:确认|追认)$/u.exec(rest);
  if (own.test(binding?.[1] ?? confirm?.[1] ?? '')) return quote;
}

function amendedReport(body) {
  const change = /^([1-9]\d*)号(?:不是|并非)(查杀|金水),(?:而)?是(查杀|金水)$/u.exec(body) ??
    /^([1-9]\d*)号(?:的)?(查杀|金水)改(?:成|为)(查杀|金水)$/u.exec(body);
  if (change && change[2] !== change[3]) {
    return { previous: verdict(change[1], change[2]), current: verdict(change[1], change[3]) };
  }
}

// “验出”和“验出来”强调结果，仍须有完整的受验席和阵营。
// 受验席前置时必须明示本人是验人者。两种语序还原到同一动作，只改读法，不改原文。
function reportForm(text) {
  const local = text.startsWith('我') ? '我' + text.slice(1).replace(here, '') : text;
  const dated = datedEntry(local);
  const body = dated?.body ?? local;
  const prefix = local.slice(0, local.length - body.length);
  const inverse = /^([1-9]\d*号)是我((?:查验|查|验)(?:出来?)?)的(.+)$/u.exec(body);
  const result = inverse ? '我' + inverse[2] + inverse[1] + '是' + inverse[3] : body;
  const predicate = result.replace(/^(我?(?:查验|验|查))出来?(?=[1-9])/u, '$1');
  return prefix + (prefix.startsWith('我') ? predicate.replace(/^的(?=查杀|金水)/u, '') : predicate);
}

function reportedResult(body) {
  const check = body.replace(',', '').match(/^(?:我)?(?:[昨前][晚夜]|首夜|第(?:[一二三四五六七八九十]+|\d+)[晚夜])?(?:我)?(?:查验|验|查|给)(?:了|的)?([1-9]\d*)号?(?:的结果|玩家|结果)?(?:是|为|发|一个)?(查杀|金水|好人|狼|狼人)$/)
    ?? body.match(/^([1-9]\d*)号?(?:是)?(?:我(?:的|验的)?)?(查杀|金水)$/);
  if (check) return verdict(check[1], check[2]);

  const result = body.match(/^(?:我)?(?:[昨前][晚夜]|首夜)?(?:我的)?(查杀|金水)(?:是|了)?([1-9]\d*)号?$/);
  if (result) return verdict(result[2], result[1]);
}

// “我说……的话”能作撤回的宾语，也可能是假设。只有撤回谓语和完整报验
// 都能独立还原时才解除“的话”的歧义。保留整个分句，避免模型把宾语当成重报。
function withdrawalObject(text) {
  return /^(?:我)?(?:撤回|收回)(.+?)了?$/u.exec(text)?.[1] ??
    /^(.+?)(?:我)?(?:撤回|收回|作废)了?$/u.exec(text)?.[1];
}

function withdrawnResult(object, size, day) {
  if (!object) return;
  const content = object.replace(/^(?:我)?(?:刚才|刚刚|之前)的?/u, '')
    .replace(/^我?(?:说|讲|报)过?的?/u, '')
    .replace(/(?:的话|的?[这那]句(?:话)?|的说法)$/u, '');
  const form = reportForm(content);
  const date = datedEntry(form, day);
  if (date && !date.past) return;
  const result = reportedResult(date?.body ?? form);
  if (!result || !isSeatNumber(result.target, size)) return;
  return { kind: 'withdraw', scope: 'check', target: result.target, report: result.kind,
    ...(date && { night: date.night }) };
}

// 先拆第一人称、领属短语和系词，最后用本局角色词表匹配整个表语。
// “预言家的金水”不能只取开头的职业名。这里不改写原文、锚点或分句范围。
function heldRole(text, roles) {
  const owner = /^(?:我(?:本人|自己)?|本人)/u.exec(text);
  if (!owner) return;
  const rest = text.slice(owner[0].length).replace(here, '');
  const pair = /^(.*?)(?:才|就|真)?是(?:个|[一1]张)?真?(.+?)牌?$/u.exec(rest);
  if (!pair) return;
  const [, subject, name] = pair;
  const card = subject === '这里' ? '' : subject.replace(/^(?:拿|抽)到?的/u, '');
  if (card && !/^的?(?:这[一1]?张)?(?:身份牌?|角色牌?|底牌|牌)$/u.test(card)) return;
  return roles.get(name);
}

function quotedWithdrawal(content, size, day) {
  const report = withdrawnResult(content, size, day);
  if (report) return report;
  if (!content.startsWith('我') || denial.test(content) || uncertainty.test(content)) return;
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  const act = classify(content, null, null, null, roles, null, size, day);
  if (act.kind === 'claim') return { kind: 'withdraw', scope: 'claim', role: act.role };
  if (act.kind === 'vote' && isSeatNumber(act.target, size)) return { kind: 'withdraw', scope: 'vote', target: act.target };
}

// 撤回谓语紧跟直引时，宾语由引号界定，不能把谓语单独读成撤票。
// 只合并一条完整的主张，保留含引号的原文区间，供模型核对撤回前后的同席提及。
function bindWithdrawal(parts, text, size, day) {
  for (let i = 0; i < parts.length; i++) {
    const quote = parts[i], lead = parts[i - 1], tail = parts[i + 1];
    const { parent, open, close } = quote.scope;
    if (!parent || parent.parent) continue;
    const prefix = lead?.scope === parent && !lead.end && !lead.fieldBoundary &&
      /^(?:我)?(?:撤回|收回)(?:我?(?:刚才|刚刚|之前)?(?:说|讲|报)过?的?)?$/u.test(clauseBody(lead.text));
    const suffix = tail?.scope === parent && !quote.outerEnd && !quote.fieldBoundary &&
      /^(?:[这那]句(?:话)?)?我?(?:撤回|收回|作废)了?$/u.test(tail.text) && parts[i + 2]?.scope.parent !== parent;
    if (!prefix && !suffix) continue;
    const single = close && !(lead?.endOffset > open || tail?.start < close);
    const action = single && !quote.question && quotedWithdrawal(quote.text, size, day);
    if (!action) {
      (prefix ? lead : tail).unbound = true;
      continue;
    }
    const start = prefix ? lead.start : open, endOffset = prefix ? close : tail.endOffset;
    const source = text.slice(start, endOffset);
    const last = prefix ? { ...quote, end: quote.outerEnd } : tail;
    if (prefix) i--;
    parts.splice(i, 2, { ...last, scope: parent, start, endOffset,
      source, text: normalize(source, size), withdrawal: action });
  }
}

// 指示语须与紧前一条本人报验的话题、方向相符。不能从引语、条件、跨席或另一段中借用目标。
function recentWithdrawal(object, prior) {
  if (prior?.mode !== 'direct' || prior.actor !== prior.speaker) return;
  const noun = object?.replace(/^(?:[这那](?:一|1)?[条句]|(?:我)?刚(?:才|刚)(?:说|报)?的)/u, '');
  if (!object || noun === object) return;
  if (noun === '话' && prior.kind === 'claim') return { kind: 'withdraw', scope: 'claim', role: prior.role };
  if (!check(prior.kind) || object.startsWith('刚才的') && noun !== '话') return;
  const named = namedWithdrawal(noun);
  if (noun !== '话' && (named?.scope !== 'check' || named.report && named.report !== prior.kind)) return;
  return { kind: 'withdraw', scope: 'check', target: prior.target, report: prior.kind,
    ...(prior.night && { night: prior.night }) };
}

// 区分查验发生的夜次和公布结果的日期。只有明确撤回查验时才消耗时间词。
function reportWithdrawal(object, day, size) {
  if (/^预言家的?身份(?:声明)?(?:和|及|与)(?:全部|所有)(?:查验|报验)(?:结果)?$/u.test(object)) {
    return { scope: 'claim', role: 'SEER' };
  }
  const date = datedEntry(object, day);
  if (date && !date.past) return;
  const noun = (date?.body ?? object).replace(/^的/u, '')
    .replace(/^(?:昨天|昨日|今天|今日)(?:公布|公开|宣布|报)的/u, '')
    .replace(/^(?:全部|所有)/u, '');
  const subject = namedSubject(noun, size) ??
    (date && /^(?:旧|原)?结果$/u.test(noun) ? { scope: 'check' } : undefined);
  if (subject?.scope === 'check') return { ...subject, ...(date && { night: date.night }) };
}

function classify(body, reference, actor, field, roles, ballot, size, day) {
  if (field === '身份声明' && roles.has(body)) return { kind: 'claim', role: roles.get(body) };
  if (field === '行动计划' && /^(?:自票|这票给我自己)$/.test(body) && actor) return { kind: 'vote', target: actor };
  if (field === '行动计划' && /^(?:投)?[1-9]\d*号?$/.test(body)) {
    return { kind: 'vote', target: Number(body.match(/[1-9]\d*/)[0]) };
  }
  if (/^(?:我)?(?:弃票|选择弃票)$/.test(body)) return { kind: 'abstain', scope: 'vote' };
  const past = pastVote(body);
  if (past) return { kind: 'pastVote', target: +past[1] };
  const who = body.match(/(?<!\d)([1-9]\d*)(?!\d)/)?.[1];
  if (rejection.test(body)) return { kind: 'reject', target: who ? +who : reference };
  if (ballot && /^(?:我)?(?:退水|退选)(?:了)?$/.test(body)) return { kind: 'withdraw', scope: 'sheriff' };
  if (/^(?:我)?(?:退水|不跳了)$/.test(body)) return { kind: 'withdraw', scope: 'claim' };
  const retracted = /^(?:我)?(?:撤回|收回|取消)(?:我)?(?:刚才的|之前的)?(.+?)了?$/u.exec(body);
  if (retracted) {
    const object = retracted[1];
    const subject = namedSubject(object, size) ?? reportWithdrawal(object, day, size);
    if (['claim', 'check', 'vote'].includes(subject?.scope)) return { kind: 'withdraw', ...subject };
    const named = /^(.+?)的?(?:身份声明|身份|声明|起跳)$/u.exec(object);
    if (named && roles.has(named[1])) return { kind: 'withdraw', scope: 'claim', role: roles.get(named[1]) };
  }
  if (/^(?:我)?(?:(?:撤回|收回|取消)(?:我)?(?:刚才的|之前的)?(?:(?:[这那]一?张?)?(?:票向|票|投票|倾向))?|撤票|还?没定票|先?不投了|还?没(?:有)?(?:决定|想好)投谁|改主意了)$/.test(body)) {
    return { kind: 'withdraw', scope: 'vote' };
  }
  const cancelled = body.match(/^(?:我)?(?:撤回|收回|取消)(?:刚才)?投(?:给)?([1-9]\d*)号?(?:的决定|的票|的承诺)?$/);
  if (cancelled) return { kind: 'withdraw', target: +cancelled[1], scope: 'vote' };
  // 本人强调“才是”和“就是”时仍在自报。只在句首主语之后消歧，
  // “刚才是”中的时间词、条件票的“才”和原文位置都不能改写。
  const identity = body.replace(/^我才是/u, '我就是');
  const numbered = identity.match(/^(?:我(?:就?是|不是))?([1-9]\d*)号(.+)$/);
  if (numbered && +numbered[1] === actor && roles.has(numbered[2])) {
    return { kind: 'claim', role: roles.get(numbered[2]) };
  }
  const role = identity.match(/^(?:我)?(?:没(?:有)?说我?)?(?:并非|不是|不跳|是|就是|真是|跳|认|底牌是|身份是)(?:个|一张|1张)?(.+?)(?:了)?$/);
  if (role && roles.has(role[1])) return { kind: 'claim', role: roles.get(role[1]) };

  const held = heldRole(body, roles);
  if (held) return { kind: 'claim', role: held, held: true };

  const guess = body.match(/^(?:我)?(?:猜|猜测|推测|觉得|认为|怀疑)?([1-9]\d*)号?(?:可能|大概)?(?:是|像)(.+)$/);
  if (guess && roles.has(guess[2]) && roles.get(guess[2]) !== 'WOLF') {
    return { kind: 'roleGuess', target: +guess[1], role: roles.get(guess[2]) };
  }

  const result = reportedResult(body);
  if (result) return result;

  // 只把带本人主语或明确票向、单一座位的倾向用于预测。
  const leaning = body.match(/^(?:我(?:今天|这轮|本轮|目前|当前)?(?:这票|这一票|的票)?|这(?:一)?票|票)(?:不再|不|更|比较)?倾向于?(?:改投|投给?|出|放逐)([1-9]\d*)号?$/);
  if (leaning) return { kind: 'vote', target: +leaning[1], leaning: true };
  // 宾语前置时，须同时有唯一席位、本人主语和明确的投票谓语。
  const focused = /^([1-9]\d*)号(?:才|就)?是我(?:今天|这轮|本轮)?(?:要|决定|确定)(?:投给?|出|放逐)的$/u.exec(body);
  if (focused) return { kind: 'vote', target: +focused[1], focused: true };
  const vote = body.match(/^(?:我)?(?:今天|这轮|本轮)?(?:这票|这一票|的票|票我?)?(?:还|先|也|才|就|一定|肯定|决定|确定|可能|或许|倾向于?|准备|打算|考虑|没说)?(?:不再|不会|不|会|要|想)?(改投|改票(?:给|投)?|投给|投|票给|给|放在|出|放逐)([1-9]\d*号?|他|她)(?:了|吧|吗|呢)?$/);
  if (vote && (!['给', '放在'].includes(vote[1]) || body.includes('票'))) {
    const target = /他|她/.test(vote[2]) ? reference : Number.parseInt(vote[2], 10);
    return { kind: 'vote', target, redirect: vote[1].startsWith('改') };
  }
  const stance = body.match(/^(?:我)?(?:并)?(?:不)?(?:觉得|认为|相信|信|认定|感觉|看|怀疑)?([1-9]\d*)号?(?:可能|很|更|有点|大概)?(?:不)?(?:是|像|偏|为)?(狼|狼人|好人|好|铁好|狼面大|可疑)$/);
  if (stance) return { kind: /狼|可疑/.test(stance[2]) ? 'suspect' : 'trust', target: +stance[1] };
  // 句首时间已由 clauseBody 处理。主语后的本轮时间词只修饰立场，不把“怀疑过”当成本轮判断。
  const predicate = body.startsWith('我') ? body.slice(1).replace(timePrefix, '') : body;
  const opinion = predicate.match(/^(?:更|最|比较|不再|不)?(怀疑|怀疑是|怀疑对象是|怀疑的是|踩|怀疑上|信|相信|保|认好|站边)([1-9]\d*)号?$/);
  if (opinion) return { kind: /怀疑|踩/.test(opinion[1]) ? 'suspect' : 'trust', target: +opinion[2] };
  return { kind: 'unknown', target: who ? +who : null };
}

// 引语既可能先交代来源，也可能在说完几个栏目后才给出来源。只给举证用的分句标注作用域。
// 冒号只拆分句子。说话人可以用“我澄清：”撤销查杀，也可以用它重申本人判断。
const readingPrefix = /^(?:我(?:本人)?|本人)?(?:刚刚|刚才)?(?:[只仅]是?)?(准备|打算|计划|要|先|想|来)?在?/u;
const illustration = /演示|假定|假设|假使|设想|想象|试想|换位(?:想|思考)|比如|例如|[示设正反]例|例子|举(?:1?个)?例|打(?:[1一]?个)?比方|模仿|模拟|推演|^(?:我|本人)?(?:准备|打算|计划|要)?假(?:跳|扮|装)$/u;
// 名词本身未必引出设例。核对是否在给出一份样稿或说明原话的性质，
// 讨论某人的模板或评价样稿的质量时，保留相邻的独立本人陈述。
function illustrationCue(text) {
  const cue = illustration.exec(text);
  if (cue) return cue;
  const noun = /(?:样例|范例|例句|范本|模板|示范)(?:而已)?$/u.exec(text);
  if (!noun) return;
  const lead = text.slice(0, noun.index).replace(/[1一]?[个份段句条]$/u, '');
  if (!lead || /(?:是|属于|纯属)(?:(?:我|他|她|你|[1-9]\d*号)的)?$/u.test(lead)) return noun;
  const predicate = clauseBody(lead).replace(readingPrefix, '').replace(timePrefix, '').replace(/^(?:先|再|来)/u, '');
  const address = /^(?:送|发)?给(?:大家|你们?|[1-9]\d*号)/u.exec(predicate);
  const action = predicate.slice(address?.[0].length ?? 0);
  if ((address && !action) || /^(?:举|说|讲|写|拟|念|发|读|抄|提供|做|作)了?$/u.test(action)) return noun;
}

const quotation = /原话|原句|(?:说|讲)过?的(?!是)|复述|转述|引用|来自\d+号|(?:他|她|别人|某人|有人|\d+号)的(?:话|意思|说法|发言|报验)/u;
// 只在明确说“一句”时缩小范围。多句、数量不明或夹有修饰语时仍核对整个引述。
const retrospective = /^(?:这|這|那|此|我?刚才|前面|上面|以上|上述|上文|我?刚刚|前|上|说的|原话|原句)(?:这|那)?((?:1|一)?句)?/u;
// 否认词和言说动作必须相邻。前置的程度词或时间词不能把否认变成本人报验。
// 仅“这句话”“这样”等直接回指修饰前文。省略回指时仍把下一句当作宾语。
function speechDenial(text) {
  const tail = utterance.exec(text);
  const content = tail ? text.slice(0, tail.index) : text;
  const marker = /(?:(?:从来?)?没(?:有)?|从未|不曾|不是|否认|怎么可能)(?:在)?(这么|这样)?(?:说|讲|表示|声称|承诺|提到|表述)过?$/u.exec(content);
  if (!marker) return;
  const prefix = content.slice(0, marker.index);
  const pointer = prefix.endsWith('我') && utterance.exec(prefix.slice(0, -1))?.index === 0;
  if (prefix && !pointer && (!prefix.startsWith('我') || /他|她|你|谁|[1-9]\d*号/u.test(prefix))) return;
  return { back: !!(marker[1] || tail && /^[这那]/u.test(tail[0]) || pointer) };
}
// 先取施事者，再解析受话人和修饰语。“我对他这样说”和“他对我这样说”的末尾相同。
const speechVerb = /所?(?:说|讲|表示|表述)过?$/u;
const addressee = /(?:对|向|跟)(?:我|你|他|她|大家|你们|\d+号)$/u;
// 独立的回应引导语只指定听众。冒号和逗号都不提供说话人。
const replyTo = /^(?:我)?(?:回应|回答|回复|答复|回)(?:\d+号?[、和与及跟])*\d+号$/u;
const manner = /(?:刚才|刚刚|之前|当时|昨天|在?警[上下]|也|会|想|曾经|曾|才|还|亲口|这样|这么)+$/u;

function senderOf(phrase) {
  return phrase.replace(timePrefix, '').replace(manner, '').replace(addressee, '').replace(manner, '');
}

function speechActor(actor, speaker) {
  if (/^(?:我(?:本人|自己)?|本人)$/u.test(actor) || actor === speaker + '号') return 'self';
  if (/^(?:你|他|她|有人|别人|某人|\d+号)$/u.test(actor)) return 'other';
  return 'unknown';
}

// 明确的转述、设例和引文已按作用域处理。剩余分句里，称呼或提及别席不自动转移下一句的主语。
// 只有省略主语、冒号引出原话，或前件以尚未判清用途的另一席作宾语时，才保留来源疑问。
function unresolvedSource(before, body, speaker, size) {
  if (!before?.unresolved || before.end || before.fieldBoundary || replyTo.test(clauseBody(before.text))) return false;
  if (!before.colon && address.test(before.text) && body.startsWith('我')) return false;
  if (speakerLead(before.text, speaker)?.self) return false;
  const words = speechTokens(before.source, size);
  const other = t => t.target && t.target !== speaker;
  if (before.colon || !body.startsWith('我')) return words.some(other);
  const last = words.at(-1)?.c === '号' ? words.at(-2) : words.at(-1);
  return !!last && !!other(last);
}

function otherVoice({ text, colon }, speaker) {
  if (!speechVerb.test(text)) return false;
  const phrase = text.replace(speechVerb, '');
  const sender = selfSpeech(text) ? '我' : senderOf(phrase);
  const actor = speechActor(sender, speaker);
  if (actor !== 'unknown') return actor === 'other';
  return colon && !/^(?:我|本人)/u.test(sender) ||
    /(?:他|她|有人|别人|某人|\d+号|让我|口气)$/u.test(sender) || /(?:这样|这么)$/u.test(phrase);
}

// 在引导词处判断否定，不能用句子中与设例无关的否定排除整个假设。
function affirmativeCue({ text, colon }, cue, identifying = false) {
  if (!cue) return false;
  const before = text.slice(0, cue.index);
  const after = text.slice(cue.index + cue[0].length);
  // 所属短语把假设当成讨论对象。若后面直接引出正文，仍按引语核对。
  if (!colon && !identifying && /(?:他|她|你|我|本人|别人|某人|\d+号)的$/u.test(before) &&
      !/^(?:是|如下)$/u.test(after)) return false;
  return !/(?:别|不|没|并非|无需|不必|拒绝)(?:用|要|有|是|需要)?(?:再|在)?(?:做|作|说|举)?(?:个)?$/u.test(before) &&
    !/^(?:并)?不成立/u.test(after);
}

// 后置说明先拆出所指、系词和来源。只有断言来源时才回看前文，问句和对原话的评价没有归属效力。
const attributionVerb = /不是|并非|是|属于|来自|出自|纯属/u;
// 单独的“话”须有领属结构。“实话”等评价或强调不提供说话人。
const speechNoun = /(?:原话|原句|(?<=的)话|发言|说法|意思|报验|查验结果)$/u;
const relay = /复述|转述|引用|模仿|模拟/u;
const quoteCue = text => quotation.test(text) && !/失实|误解|不准确|不成立/u.test(text);

// 先确定“说的”指向本人，再独立判断后半句是否确认内容。归属明确本身不授权。
// 所指不明时只限制之前的身份自述，不给玩家记一次撤回或新增声明。
function selfComment(clause, size) {
  const { body, actor } = clause;
  const voice = /(?:说|讲)过?的/u.exec(body);
  if (!voice || speechActor(senderOf(body.slice(0, voice.index)), actor) !== 'self') return;
  const phrase = body.slice(voice.index + voice[0].length);
  // 只有说话人，没有后置评价。原话归属已经由 attribution 核对。
  if (!phrase) return 'attribution';
  // 先拆名词主语和评价，再按和撤回相同的完整宾语核对话题与对象。
  // 并列主语不能只取第一个名词。“没变”也不增加一条此前没有的表态。
  const denied = /(?:都|全)?(?:是(?:假|错)的|不属实|有误|不准确|错了)$/u.exec(phrase);
  const verdict = denied ?? /(?:都|一直|确实)?(?:是(?:真|真实|对)的|属实|没(?:有)?(?:变|变化|错)|不变)$/u.exec(phrase);
  if (!verdict) return 'uncertain';
  const noun = phrase.slice(0, verdict.index);
  const named = namedSubject(noun, size);
  if (!denied && (named || !noun || noun === '话' || noun === '内容')) return 'confirmed';
  if (denied && named) clause.mention = { kind: 'withdraw', ...named };
  return 'uncertain';
}

function attribution(part, speaker, continuation, next, roles, previous, pointer = retrospective.exec(part.text)) {
  const { text } = part;
  // 反问指向话的来源，和要求别人评价一条已给出的报验不同。
  if (part.question && previous && !previous.end && !previous.fieldBoundary &&
      /^(?:[这那].*)?谁(?:说|讲|告诉|问)|^(?:你|你们)(?:是)?(?:[这那]么听|问的是[这那])/u.test(text)) {
    return { single: true, exclude: true, disclaimed: true };
  }
  if (part.colon || part.question || /[吗呢吧]$|是否|是不是/u.test(text)) return;
  // 时间前缀限定后面的条件，不回指刚才的独立声明。
  if (conditionIntro.test(clauseBody(text))) return;
  if (speechDenial(text)?.back ||
      pointer && /^(?:是|只是)(?:我(?:的)?|本人(?:的)?)?(?:(?:明天|明日|下[一1]?轮)的)?(?:发言稿|提问|问题)$/u.test(text.slice(pointer[0].length))) {
    return { single: true, exclude: true, disclaimed: true };
  }
  const selfReport = /^(?:我(?:只|在)|(?:只|仅仅?)(?:是|作|为))/u.test(text) && (part.end || !next);
  // 以来源谓语为界，前面的数量、程度和语气修饰语不参与人称判断。
  // 更正同一段的来源时可以直接接“某人说的”，新话题则必须重新匹配引述语法。
  const description = text.slice(pointer?.[0].length ?? 0).replace(/(?:啊|呀|啦|哦|没错)$/u, '');
  const verb = attributionVerb.exec(description);
  if (!pointer && !selfReport && !continuation && verb?.index !== 0) return;
  const predicate = verb ? description.slice(verb.index + verb[0].length) : description;
  const negative = verb?.[0] === '不是' || verb?.[0] === '并非';
  const single = pointer ? !!pointer[1] : !!continuation?.single ||
    selfReport && previous && !previous.end && !previous.fieldBoundary;
  // 转述的施事者不等于原话的作者。否认自己在转述，也不能据此肯定原话来自他人。
  const cue = relay.exec(text) ?? illustrationCue(text);
  if (cue) {
    // 没有回指对象且还未收句时，设例词引出下文。
    if (!pointer && !continuation && next && !part.end) return;
    return { single, exclude: !negative && affirmativeCue(part, cue, !!verb) };
  }
  const phrase = predicate.replace(speechNoun, '');
  const owner = phrase.replace(/的$/u, '');
  const origin = verb?.[0] === '来自' || verb?.[0] === '出自';
  if (!origin && owner === predicate) {
    // 句尾有未识别的成分时，仍保留原有的引述限制，不能凭解析失败放行。
    if (verb && quoteCue(predicate)) return { single, exclude: true };
    return;
  }
  const sender = owner.replace(speechVerb, '').replace(/(?:报|写)过?$/u, '');
  const subject = senderOf(sender);
  const actor = speechActor(subject, speaker);
  // “的话”也可以结束条件从句。没有回指时，须能找到说话人或引述动作，才据此撤销前文。
  if (!pointer && !continuation && !origin && !part.end && next && predicate.endsWith('的话') &&
      sender === owner && actor === 'unknown' && !roles.has(subject) &&
      !/\d+号|(?:人|位|玩家|牌手|队友|对手|警长|本人)$/u.test(subject)) return;
  if (!origin && actor === 'unknown' && phrase === predicate && sender === owner) return;
  // 明确否认他人来源保留已有依据。来源不清的引文不能授权公开。
  const confirms = actor === 'self' ? !negative : actor === 'other' && negative;
  return { single, exclude: !confirms };
}

// 引述的身份可带出下一句查验，但没有引号或连续栏目时，另起一句的显式撤回独立核对。
function continuesClaim(part, next, speaker, roles) {
  if (!next || part.question ||
      classify(clauseBody(part.text), null, speaker, part.field, roles, part.ballot).kind !== 'claim') return false;
  return classify(clauseBody(next.text), null, speaker, next.field, roles, next.ballot).kind !== 'withdraw';
}

// 只认本人或省略主语的完整反话，另有主语、否定或宾语时不能否决前文。
const irony = /^(?:才怪[啊呢]?|(?:我)?(?:刚才)?(?:是)?(?:假?装|骗(?:你们?|大家)|瞎说|编)的)$/u;

function citationFrames(parts, roles, speaker) {
  let block = [];
  let example = false;
  let introduced = false;
  let continuation;
  for (const [i, part] of parts.entries()) {
    if (part.scope.parent) {
      // 独立引号是新的引述范围。嵌在设例中的引号仍受外层条件约束。
      if (parts[i - 1]?.end) block = [];
      continuation = undefined;
      if (part.outerEnd || part.end && !parts[i + 1]?.scope.parent) example = introduced = false;
      continue;
    }
    const next = parts[i + 1];
    const text = part.text;
    if (ownTopic.test(clauseBody(text)) || here.test(text) && parts[i - 1]?.end) {
      example = false;
      introduced = false;
      block = [];
    }
    const demo = affirmativeCue(part, illustrationCue(text));
    // 独立的反讽尾语只修饰上一分句。已用于界定原话，不能再当作无宾语的撤回。
    part.irony = block.length > 0 && block.at(-1).scope === part.scope && !block.at(-1).fieldBoundary &&
      !part.question && irony.test(clauseBody(text));
    const source = part.irony ? { single: true, exclude: true } : attribution(part, speaker, continuation, next, roles, block.at(-1));
    if (source && (block.length || part.end || !next)) {
      if (source.exclude) {
        // 分句内收尾的反讽或举例直接修饰紧前动作。跨句追溯仍交给引用核对，
        // 不凭可能指向整段的来源说明清空此前的估计。
        const previous = block.at(-1);
        if ((part.irony || demo || source.disclaimed) && previous && previous.scope === part.scope &&
            (source.disclaimed || !previous.end && !previous.fieldBoundary && !previous.lineEnd)) previous.disclaimed = true;
        // “那句”只指最后一句。“以上”可以跨栏目、句号和插入的提问。
        let content = false;
        for (let j = block.length - 1; j >= 0; j--) {
          block[j].framed = block[j].nonAssertion = true;
          if (part.irony) break;
          content ||= !block[j].question;
          // “这是举例”可说明新开的身份栏。“以上”仍可追溯到更早的栏目。
          if (block[j - 1]?.end && (source.single && content ||
              block[j - 1].fieldBoundary && block[j].field === '身份声明' && /^[这那]是/u.test(text))) break;
        }
      }
      // “不是甲说的，是乙说的”共享同一个指代范围。
      continuation = source;
      part.framed = true;
      // 同一句设例或转述的正文仍可能在逗号后。句末才结束这个范围。
      // 单句回指已经指定了被说明的原话，逗号后的本人更正应独立核对。
      example = source.exclude && demo && !source.single && !part.end;
      introduced = source.exclude && relay.test(text) && !part.end && !next?.scope.parent;
      continue;
    }
    if (continuation) block = [];
    continuation = undefined;
    if (demo || /^(?:我)?(?:如果|假如|要是|倘若|若)(?:$|我(?:是|说|讲))/u.test(text)) example = true;
    const linked = quotedSource(text, part, next, speaker) || speechDenial(text) ||
      otherVoice(part, speaker) || affirmativeCue(part, relay.exec(text)) ||
      quoteCue(text) && (part.colon || /(?:是|如下|原话|说的|一句|念|一下|转述|复述)$/u.test(part.source)) ||
      part.colon && /说话|复读/u.test(text);
    // 另起的有主引文有自己的来源。末尾对这段引文的说明不能追溯到先前本人的报验。
    if (!part.end && next && linked) block = [];
    if (linked && !part.end && !next?.scope.parent) introduced = true;
    // 转述里的身份和下一句查验常属同一份报验，栏目和换行都不单独改变说话人。
    const extendsReport = (example || introduced) && part.end && continuesClaim(part, next, speaker, roles);
    // 引述可在下一行或下一栏结束，来源由逐句归属处理。举例和已指明的引文不构成本人表态。
    if (example) part.nonAssertion = true;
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

function namedSubject(object, size) {
  const directed = /^(?:对|给|向)([1-9]\d*)号的(.+)$/u.exec(object);
  if (!directed) return namedWithdrawal(object);
  if (!isSeatNumber(+directed[1], size)) return;
  const action = namedWithdrawal(directed[2]);
  if (action && action.scope !== 'claim') return { ...action, target: +directed[1] };
}

// 后置撤回的主语是被收回的主张，和“我觉得……”中的评价者是两种句法成分。
// 只解析指向本人或前一句的名词短语。省略宾语时交给同席时间线，不能跨席猜测。
function cancelledSubject(value, roles, size) {
  const predicate = /不算(?:数)?了?$/u.exec(value);
  if (!predicate) return;
  const subject = value.slice(0, predicate.index);
  const reference = retrospective.exec(subject);
  if (reference?.[1] && reference[0].length === subject.length) return { scope: 'previous' };
  const phrase = /^(我|本人)?(刚才|刚刚|前面|之前|上轮|昨天)?(我|本人)?(.*)$/u.exec(subject);
  if (!phrase || !(phrase[1] || phrase[2] || phrase[3])) return;
  const noun = phrase[4].replace(/^自己/u, '');
  // 明示的宾语优先，特别是报验。它也是一种发言，但并不泛指上一句。
  const object = noun.replace(/^的/u, '');
  // 介词引出的席号是报验、投票等主张的对象。不能把“某人的”当成“我给某人的”。
  const content = object.replace(/^(?:认|报|说|声明|跳|自称)过?的?/u, '');
  const named = namedSubject(object, size) ?? namedSubject(content, size);
  if (named) return named;
  const role = roles.get(content);
  if (role) return { scope: 'claim', role };
  const pointer = noun.replace(/的?话$/u, '').replace(/^(?:说|讲)过?的/u, '');
  const local = retrospective.exec(pointer);
  if (local?.[1] && local[0].length === pointer.length ||
      speechNoun.test(noun) && !noun.replace(speechNoun, '').replace(/的$/u, '').replace(speechVerb, '')) {
    return { scope: 'previous' };
  }
}

const roleStatement = ({ kind, scope }) => check(kind) || scope === 'check' || kind === 'claim' || scope === 'claim';

// 显式的票名词可独立指向本轮承诺。泛指的决定或原话只回看本段本人票意，
// 插入语可以跨过，任何新陈述、引语或栏目都会切断回指。
const pause = /^(?:[哎诶嗯啊呃啧]+)?(?:等一?下|等等|打住|算了|(?:我|又)?(?:觉得|感觉)?不对了?)?$/u;
function voteUndo(body, previous) {
  const object = /^(?:(?:我)?把)?(.+?)(?:撤回|撤掉|收回|取消|作废|不算数?)来?了?$/u.exec(body)?.[1] ??
    /^(?:我)?(?:撤回|收回|取消)(.+)$/u.exec(body)?.[1];
  const noun = object?.replace(/^(?:我本人|我)?(?:刚才|刚刚|之前)?的?/u, '');
  if (noun && /^(?:[这那]一?张?)?(?:票|投票|票向|投票决定|投票承诺)$/u.test(noun)) {
    return { kind: 'withdraw', scope: 'vote' };
  }
  if (previous && (noun && /^(?:[这那上]一?(?:句(?:话)?|个决定))$/u.test(noun) ||
      /^(?:就)?当我没(?:有)?说过?$/u.test(body))) {
    return { kind: 'withdraw', scope: 'vote', target: previous };
  }
}

// 后置条件、时间回指或反问仍可限制逗号前的判断。
function assertedOpinion(part, tail, read) {
  if (part.framed || part.outside || part.draft || part.offRound || part.proviso) return false;
  if (part.end || part.fieldBoundary || tail?.scope !== part.scope) return true;
  if (tail.question || tail.voteHead || tail.offRound || tail.pendingAction) return false;
  // 允许理由或下一项独立动作。未判明的后件可能是在否认、回忆或转述前件。
  return tail.text.startsWith('因为') || read(tail.text).kind !== 'unknown';
}

// 先区分介绍下文和回指上文，按说话人、宾语和肯否核对这段话是否仍可举证。
// 无法还原具体来源时只暂停对紧邻身份和查验的引用，不给别人记一次声明或撤回。
const contentNoun = /(?:台词|脚本|对白|剧本|旁白|文案|发言稿|稿件?|场景|情景|原话|原句|原文|引文|引语)(?:是|如下|而已)?$/u;
const otherGame = /(?:上|前|另|别)[1一]?[个场次盘局]?(?:游戏|对局|比赛)/u;
const statementPointer = /(?:[这那前上此][1一]?(?:句|段)话?|[这那]话|[这那]样|[这那]么)/u;

function disowned(text, reference) {
  // “我否认这句话”和“这句话我否认”只是宾语位置不同。听众否认、本人否认撤销均不生效。
  const head = text.slice(0, reference.index);
  const tail = text.slice(reference.index + reference[0].length);
  if (tail && head && !retrospective.test(head)) return false;
  const predicate = (tail || head).replace(/^(?:我|本人)?(?:现在|正式|已经|要|先|把|将)*/u, '');
  return /^(?:否认|撤销|不(?:再)?(?:承认|认可|接受|认同|作数))了?$/u.test(predicate) ||
    /^(?:只?是)?(?:我|本人)?(?:捏造|虚构|编造|杜撰|[胡瞎]?编)的?$/u.test(predicate);
}

const staged = /^(?:跟(?:着?(?:[1-9]\d*号|他|她))?跳|假跳|跟读|试读|复读|作参考)/u;

// 读稿动作与稿件必须同时成立。先辨认施事，再检查动宾关系。
// “把”可以提前宾语。过去的经历若已独立成句，不替下一句指定来源。
const scriptObject = /^(?:发言稿|稿(?:件|子)?|课文|脚本|范文|留言|台词|原文|对白|原话|语气|口气|口吻|发言)$/u;
const readingAction = /(?:照着?[读念]|[跟试复朗][读念]|[读念]|[转复]述|引用|过(?=[一两\d]遍)|演(?:示|练)?)(过)?(?:[一两\d](?:下|遍|次))?/u;
const assignedReading = /^被(?:[1-9]\d*号|他|她|大家)?(?:要求|安排|指示|叫|请)(?:我)?/u;
function scriptReading(text) {
  const body = clauseBody(text).replace(/^轮到(?=我)/u, '').replace(readingPrefix, '')
    .replace(assignedReading, '')
    .replace(/^(?:替|帮|给)(?:大家|各位|你们?|他|她|[1-9]\d*号|新人)/u, '').replace(/了$/u, '');
  const action = readingAction.exec(body);
  if (!action) return;
  const rest = body.slice(action.index + action[0].length);
  if (action.index && (!body.startsWith('把') || rest)) return;
  const argument = action.index ? body.slice(1, action.index) : rest;
  const object = argument.replace(/^(?:[1-9]\d*号|你|他|她|别人|起跳|发言|说话)的?/u, '')
    .replace(/^[这那一1][份段篇句条个]/u, '');
  if (scriptObject.test(argument) || scriptObject.test(object) || speechSource.exec(argument)?.index === 0) {
    return action[1] ? 'past' : 'lead';
  }
}

// 引导语只有动作和原话来源，正文尚未出现。“6号的话”在这里是转述的宾语，
// 不能按条件句尾的“的话”丢掉来源，也不能把已经转述完的具体内容延伸到下一句。
function narrationDirection(verb, part, previous, object) {
  const script = scriptReading(verb) === 'lead';
  const source = speechSource.exec(verb);
  const [prefix, planned] = readingPrefix.exec(verb);
  // 动作的次数与后文指定的句数分开处理。
  const predicate = verb.slice(prefix.length, source?.index);
  const assigned = assignedReading.exec(predicate);
  const action = predicate.slice(assigned?.[0].length ?? 0)
    .replace(/(?:了|过)?(?:[一两\d](?:下|遍|次))?(?:的|而已|罢了)?$/u, '');
  // 转述动词可以引出新的引文。只有明确回指才能让它修饰上一句。
  // “把”前置的稿件与后置的稿件同样遵守回指和预告，不能看到稿件就认定是下文。
  const reporting = relay.exec(action);
  const reading = reporting ? null : staged.exec(action) ?? readingAction.exec(action);
  const cue = reporting ?? reading ?? illustrationCue(action);
  if (!script && cue?.[0] !== action) return;
  // 明确回指和无宾语的跟读说明修饰刚才的声明。预告、冒号或另起的转述引出下文。
  if (!planned && !assigned && !part.colon && previous && (previous.kind === 'claim' || check(previous.kind)) &&
      (reading && !script && !source && !object || object && retrospective.test(object[0]) || /刚才|刚刚|[只仅]/u.test(prefix))) return -1;
  return 1;
}

function contextDirection(part, speaker, hasPrevious) {
  const { text, question, end, review } = part;
  if (part.scope.parent || review?.kind !== 'unknown' || review.mode === 'conditional') return;
  const reference = statementPointer.exec(text);
  if (question) {
    // 追问为何这样说或评价例子时，不能把问句前半截独立举证。
    if (/^(?:我)?这[个种]/u.test(text) && illustrationCue(text) ||
        reference && speaking.test(text) && speakerLead(text, speaker)?.actor !== undefined) return -1;
    return;
  }
  if (review.personal && reference && disowned(text, reference)) return -1;
  // 开篇独立的示例说明和跟读请求会给出下一句的来源。前文已有主张时，
  // “这是举例”仍由原来的后置说明处理，不把限制送到下一句。
  if (end && !denial.test(text)) {
    if (requestVerb.test(text)) return 1;
    const cue = !hasPrevious && illustrationCue(text);
    if (cue && cue.index + cue[0].length === text.length &&
        /^(?:这|我)?(?:只|仅)?是?$/u.test(text.slice(0, cue.index))) return 1;
  }
  // 已确定归属的原话有自己的肯否和回指范围，不能再次解释为新引述。
  if (part.framed || denial.test(text)) return;
  if (end && scriptReading(text) === 'past') return;
  const source = end && speechSource.exec(text);
  const context = otherGame.exec(text);
  const noun = context ?? contentNoun.exec(text) ?? (Number(source?.[1]) === speaker ? null : source);
  if (noun && affirmativeCue(part, noun, true)) {
    const head = text.slice(0, noun.index);
    if (hasPrevious && retrospective.test(text) && (end || reference)) return -1;
    if (context || attributionVerb.test(head) || !head || /(?:[个段份篇句条种]|的|号|是)$/u.test(head)) return 1;
  }
  // 句号不补全缺少正文的引语。“他讲过。”和“他讲过我投5号。”含义不同。
  if (end && speakerLead(text, speaker)?.actor !== undefined) return 1;
}

function reviewContexts(parts, speaker) {
  const asserted = part => part?.review?.personal && part.review.mode === 'direct' &&
    (part.review.kind === 'claim' || check(part.review.kind));
  // 持牌句可能已被本人自述核验拦下。句子仍在引文内，紧跟的报验须沿用其来源。
  const framedSeer = part => part?.review?.kind === 'claim' && part.review.role === 'SEER' &&
    part.review.mode === 'uncertain' && !part.question;
  for (const [at, part] of parts.entries()) {
    const before = parts[at - 1];
    let next = at + 1;
    // 称呼不改变被引用者，也不能解除前一句的限制。
    if (parts[next] && !parts[next].end && address.test(parts[next].text)) next++;
    const after = parts[next];
    const previous = asserted(before), following = asserted(after) || framedSeer(after);
    if (!previous && !following) continue;
    const direction = contextDirection(part, speaker, previous);
    if (!direction || !(direction > 0 ? following : previous)) continue;
    const target = direction > 0 ? after : before;
    if (target.scope.parent || direction > 0 && here.test(target.text)) continue;
    if (direction < 0 && part.question && (target.end || target.fieldBoundary)) continue;
    target.review.unendorsed = true;
    // 引述预言家身份后连续给出查验时，两句受同一来源限制。
    if (direction > 0 && target.review.kind === 'claim' && target.review.role === 'SEER') {
      for (let j = next + 1; asserted(parts[j]) && check(parts[j].review.kind) && !here.test(parts[j].text); j++) {
        parts[j].review.unendorsed = true;
      }
    }
  }
}

// 对上文和下文的归属说明共用说话人、肯否及设例判定。转折词不改变所指。
// 只限制紧邻的身份或查验，不能把“下句不是我说的”当作撤销本人的旧声明。
const prospective = /^(?:以下|下面|接下来|下文)/u;
function reportFrame(part, speaker, roles, previous) {
  const text = part.text.replace(qualifier, '');
  const ahead = prospective.exec(text);
  const pointer = ahead ?? retrospective.exec(text);
  if (pointer && (ahead || !part.colon)) {
    const source = attribution({ ...part, text, colon: false }, speaker, null, null, roles, previous, pointer);
    if (source?.exclude) {
      const subject = text.split(attributionVerb, 1)[0];
      return { direction: ahead ? 1 : -1, object: utterance.exec(subject) };
    }
    // 宾语前置时，指代短语后的“我跟读的”仍是对该段原话的说明。
    if (!ahead && pointer[1]) {
      const predicate = text.slice(pointer[0].length).replace(/^话/u, '');
      if (predicate.endsWith('的') && narrationDirection(predicate, part, previous) < 0) return { direction: -1 };
    }
  }
  if (denial.test(text) || /别(?!人)|勿|停止|禁止|无需|拒绝/u.test(text)) return;
  const object = utterance.exec(text);
  const verb = object ? text.slice(0, object.index) : text;
  const direction = narrationDirection(verb, part, previous, object);
  if (direction || requestVerb.test(verb) && !(part.end && object && retrospective.test(object[0])) ||
      part.framed && object && relay.test(verb)) return { direction: direction ?? 1, object };
}

// 只有核对完旧的归属、回指和撤销后，才给连续报验附加引用限制。这里不修改
// personal、mode 或撤销宾语，不能让跟读提示妨碍本人收回旧查杀。
function restrictReportUse(parts, speaker, day, roles) {
  let remaining = 0;
  let linked = false;
  for (const [i, part] of parts.entries()) {
    const c = part.review;
    const text = part.text;
    if (part.scope.parent || ownTopic.test(clauseBody(text)) || here.test(text)) {
      remaining = 0;
      linked = false;
      continue;
    }
    // 明确句数约束正文，问句和非报验句也占一句。引号和明确切回本人优先。
    if (!remaining && c?.kind === 'unknown' && !part.question) {
      const previous = parts[i - 1]?.review;
      const frame = reportFrame(part, speaker, roles, previous);
      if (frame?.direction < 0) {
        if (previous && (previous.kind === 'claim' || check(previous.kind))) previous.unendorsed = true;
        linked = false;
        continue;
      }
      if (frame) {
        remaining = sentenceCount(frame.object) || 0;
        linked = !remaining;
        continue;
      }
    }
    const checkable = c?.personal && c.mode === 'direct';
    if (remaining > 0) {
      if (checkable && (check(c.kind) || c.kind === 'claim')) c.unendorsed = true;
      if (part.end) remaining--;
      continue;
    }
    // 未说句数时，条件身份和带来源的身份只延伸到相邻查验。未完的插入语、
    // 称呼和单独夜次不切断联系。独立句、撤回和另一个人的报验均结束该范围。
    if (!c || part.question) linked = false;
    else if (c.kind === 'claim') {
      if (linked && checkable) c.unendorsed = true;
      linked = c.role === 'SEER' && (linked || c.unendorsed || c.mode === 'conditional' || part.framed);
    } else if (linked && check(c.kind) && c.actor === speaker && c.mode !== 'reported' && c.mode !== 'denied') {
      // 独立重申无须在动词后断句。明确跟读句数未耗完时仍按上面的范围处理。
      const previous = parts[i - 1];
      if (checkable && previous?.end && previous.scope === part.scope && reaffirm.test(text)) linked = false;
      else if (checkable) c.unendorsed = true;
    } else if (linked) {
      linked = c.kind === 'unknown' && !part.end && !c.mention && !c.comment &&
        (address.test(text) || !!precedingNight(text, day) || !c.target && !text.includes('我'));
    }
  }
}

// 新自述沿用原有引述与条件范围。相邻的引语标题或试读说明也可能独立成句。
// 同句未解的前件和后件可能修饰自述，只接受已知称呼、当局时间和可独立解析的动作。
function assertedCard(part, before, next, speaker, read) {
  if (part.framed) return false;
  const adjacent = p => p?.scope === part.scope && !p.question;
  const reading = p => adjacent(p) && staged.test(p.text.replace(readingPrefix, ''));
  if (reading(before) || reading(next)) return false;
  if (adjacent(before)) {
    const lead = clauseBody(before.text);
    if (before.end && (speechSource.test(lead) || instruction.test(lead) || speechDenial(lead) ||
        speakerLead(lead, speaker)?.actor !== undefined || contentNoun.test(lead) ||
        affirmativeCue(before, illustrationCue(before.text)))) return false;
    if (!before.end && before.unresolved && lead.replace(here, '') && !replyTo.test(lead) &&
        !address.test(lead) && !speakerLead(lead, speaker)?.self) return false;
  }
  if (part.end || part.lineEnd || part.fieldBoundary || next?.scope !== part.scope) return true;
  return !next.question && (next.nightAction || read(clauseBody(next.text)).kind !== 'unknown');
}

// 新增句式只接收独立、无条件的整段撤回。先确认主语和谓语，再把每个完整宾语
// 交回既有的身份、报验和票向语法。未解的并列项、题头、引文或条件一律保留原解析。
function standaloneWithdrawal(parts, roles, size, day) {
  if (parts.length !== 1) return parts;
  const [p] = parts;
  if (p.field || p.scope.parent || p.ballot || p.offRound || p.question || p.colon || p.withdrawal ||
      p.framed || p.draft || p.outside || condition.test(p.text) || denial.test(p.text)) return parts;
  // 发布日和近指由下游按原文重建。改写语序或拆掉动词会丢失时间范围。
  if (/[昨今][天日]|刚[才刚]|之前|先前|[这那][一1]?[句条]/u.test(p.text)) return parts;
  const head = /^(?:我(?:本人|自己)?|本人)?(?:现在)?(?:正式|只)?(?:撤回|收回|撤销|取消)了?(.+?)了?$/u.exec(p.text);
  const tail = /^(?:(?:我|本人)?(?:把|将))?(.+?)(?:我|本人)?(?:都|全部|[1一](?:并|起))?(?:撤回|收回|撤销|取消|作废)了?$/u.exec(p.text);
  const object = head?.[1] ?? tail?.[1];
  if (!object) return parts;
  const split = /(以及|和|与|及|、)/u;
  const names = object.split(split), tokens = p.source.split(split);
  if (names.length !== tokens.length) return parts;
  let start = p.start;
  const result = [];
  for (let i = 0; i < names.length; i += 2) {
    const name = names[i].replace(/^(?:我(?:本人|自己)?|本人|自己)?的?/u, '')
      .replace(/^(?:说|讲|报|发布|公布)过?的/u, '').replace(/的(?:表态|说法|发言)$/u, '')
      .replace(/^(对|给|向)([1-9]\d*号)(?:发|报)的/u, '$1$2的')
      .replace(/^(?:投票|票向)(?:意向|决定|承诺)$/u, '票向')
      .replace(/^(?:[这那]一?)?([1-9]\d*号)[这那]一?张?票$/u, '给$1的票');
    if (!name) return parts;
    const action = withdrawnResult(name, size, day) ??
      classify('我撤回' + name, null, null, null, roles, null, size, day);
    if (action.kind !== 'withdraw' || action.target && !isSeatNumber(action.target, size)) return parts;
    const source = tokens[i], endOffset = start + source.length;
    result.push({ ...p, start, endOffset, source, text: normalize(source, size), withdrawal: action, standalone: true });
    start = endOffset + (tokens[i + 1]?.length ?? 0);
  }
  return result;
}

function parseSpeech({ day, round, seat: speaker, text, lastWord, sheriff, afterVote }, eventIndex, size, inspect, anchors) {
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  let parts = fragments(text, size, sheriff, day, round);
  markNightLists(parts, speaker, day, size, roles);
  const containsReport = /验|查|金水|撤回|收回|取消/u.test(text);
  citationFrames(parts, roles, speaker);
  reportFrames(parts, roles, speaker, day);
  const adopted = containsReport && adoptedReport(parts);
  if (/撤回|收回|撤销|取消|作废/u.test(text)) parts = standaloneWithdrawal(parts, roles, size, day);
  const statements = [];
  let previousVote;
  for (const [i, part] of parts.entries()) {
    const { field, scope } = part;
    if (parts[i - 1]?.fieldBoundary || parts[i - 1]?.scope !== scope) previousVote = undefined;
    if (scope.parent && !Object.hasOwn(scope, 'quotedActor')) {
      scope.quotedActor = scope.parent.previous ?? scope.parent.quotedActor;
      // 紧接引导语的引号包住整段直引。已进入转述正文时，内引号不消费外层来源。
      if (scope.parent.report !== 'body') {
        scope.parent.previous = null;
        scope.parent.report = undefined;
        scope.parent.reportedBlock = undefined;
      }
    }
    let value = clauseBody(part.text);
    const before = parts[i - 1];
    if (!scope.parent && (!scope.nonPersonal || before?.end) && ownTurn(value, before)) {
      scope.nonPersonal = false;
      scope.sentences = undefined;
      scope.previous = null;
      scope.report = undefined;
      scope.reportedBlock = undefined;
    }
    if (size === twelveSeats.length) value = value.replace(/^(?:放逐|公投|白天|日间)(?:票|时)?(?=我)/, '');
    // “刚才投”中的“才”是时间词的一部分。仅在举证时消歧，保留原始估计的分句和审计。
    let cancellation = inspect && cancelledSubject(value, roles, size);
    // 引用时额外核对完整独立句里的“撤销”。只接纳点名目标与方向的报验，
    // 不把未解的宾语扩大到整席声明，也不更改原估计。
    if (inspect && !cancellation && !field && (part.end || !parts[i + 1]) &&
        (!before || before.end && before.review?.personal && !contextDirection(before, speaker, false))) {
      const object = /^(?:我|本人)?撤销(.+?)了?$/u.exec(value)?.[1];
      const named = object && namedSubject(object, size);
      if (named?.scope === 'check' && named.target && named.report) cancellation = named;
    }
    const object = containsReport && withdrawalObject(value);
    const withdrawal = part.withdrawal || object && (withdrawnResult(object, size, day) ||
      recentWithdrawal(object, statements.at(-1)));
    const startsCondition = conditionIntro.test(value) || !!inspect && value.startsWith('我') && conditionIntro.test(value.slice(1))
      || !cancellation && !withdrawal && condition.test(inspect ? value.replace(/刚才/g, '刚刚') : value);
    if (startsCondition) scope.reference = Number(value.match(/(?<!\d)([1-9]\d*)(?!\d)/)?.[1]) || scope.reference;
    const main = value
      .replace(conditionIntro, '')
      .replace(/^[1-9]\d*号?(?:再不|还不|不|没|再没)解释(?:的话)?/, '');
    const next = parts[i + 1];
    const source = quotedSource(main, part, next, speaker);
    if (source?.sentences > 1 && !next.scope.parent) scope.sentences = source.sentences;
    let { actor, body, reported } = part === adopted
      ? { actor: speaker, body: main, reported: false } : source?.actor
      ? { actor: source.actor, body: '', reported: true }
      : attribute(main, speaker, scope, roles);
    const linked = before?.scope === scope && !before.end && !before.fieldBoundary && !before.lineEnd;
    const amendment = amendedReport(body);
    const replacement = linked && correction.test(before.text) && amendment?.current;
    const local = part.prefix && body.startsWith(part.prefix) ? body.slice(part.prefix.length) : body.replace(here, '');
    const wording = /验|查杀|金水/u.test(body) ? local.replace(reaffirm, '') : local;
    // 补全语序只用于整段唯一的本人主张。新句式的上下文还不足以区分转述和设例。
    const datedLead = parts.length === 2 && part.reportDay > 0 && datedEntry(wording, part.reportDay)?.past;
    const isolated = (parts.length === 1 || datedLead) && !scope.parent && !reported && !part.framed &&
      !part.outside && !part.draft && !part.question && (!field || reportField.test(field));
    const declaration = isolated ? reportForm(wording) : wording;
    const read = text => classify(text, scope.reference ?? null, actor, field, roles, part.ballot, size, day);
    const candidate = part.unbound ? { kind: 'unknown' } : part.nightAction || replacement || withdrawal || read(declaration);
    // 只对身份和查验去掉局次提示，不能因此把其他局的票向识别成本局承诺。
    let act = declaration !== body && !roleStatement(candidate) ? read(body) : candidate;
    if (act.kind === 'unknown' && part.voteBody && !part.offRound && body === main && !reported) {
      const current = read(part.voteBody);
      if (current.kind === 'vote' || current.scope === 'vote' || current.kind === 'pastVote') act = current;
    }
    const undoVote = act.kind === 'unknown' && !part.framed && voteUndo(body, previousVote);
    if (undoVote) act = undoVote;
    const { kind, target = null, role, scope: subject, report, leaning } = act;
    const checking = check(kind);
    const statementOfRole = roleStatement(act);
    const framedRole = act.held && !assertedCard(part, before, next, speaker, read) ||
      part.outside || part.draft || part.reportOwner || part.unbound ||
      part.reportDay != null && (!checking || part.reportDay <= 0) || kind === 'claim' && field === '行动计划';
    if (statementOfRole && part.reportOwner && !reported) {
      actor = part.reportOwner.actor;
      reported = actor != null;
    }
    const anchorDay = part.reportDay ?? day;
    const dated = checking && (datedEntry(declaration, anchorDay) ||
      linked && !before.framed && !before.outside && precedingNight(before.text, anchorDay));
    const endorsed = checking && part === adopted && dated?.past;
    // 计划标题可覆盖多项。单独说将验谁不妨碍紧接着回顾昨晚的结果。
    if (part.colon && disputedChecks.test(value) ||
        kind === 'claim' && role === 'SEER' && !reported && denial.test(body)) scope.disputed = true;
    if (plannedChecks(value)) scope.planned = true;
    const planned = checking && (field === '行动计划' || dated && !dated.past || scope.disputed ||
      scope.planned && (!dated || part.nightAction || before?.colon));
    // 否认的宾语不能成为新主张。是否停用此前说法，仍只在公开举证时核对。
    const deniedQuote = speechDenial(selfSpeech(value)?.body ?? value);
    const reading = instruction.test(value) || requestVerb.test(value);
    const lead = reading || indirect.test(value) || !!deniedQuote || source?.actor === null && !next.scope.parent;
    const introducing = reported && !body;
    if (part.lineEnd && !introducing && !lead && !(part.colon && startsCondition)) part.end = true;
    const vote = kind === 'vote' || subject === 'vote';
    // 句尾条件既可限制报验和身份，也可限制承诺和撤回。
    const tail = !part.end && !part.fieldBoundary && next?.scope === scope && clauseBody(next.text);
    // 只在本句内向前限定。“如果…就…”有独立的发言要求时，条件约束它自己的后件。
    const consequenceSpeech = tail && /(?:就|那么)(.+)$/u.exec(tail);
    const tailCondition = tail && (limitation.test(tail) || conditionIntro.test(tail) &&
      !(consequenceSpeech && speaking.test(consequenceSpeech[1])));
    // “我撤回，如果……，我投……”另起条件票。并列前件仍然共同限制前一主张。
    const qualified = statementOfRole || kind === 'withdraw';
    const consequence = parts[i + 2];
    const follows = qualified && (part.proviso || tailCondition) &&
      !next.end && !next.fieldBoundary && consequence?.scope === scope;
    const separateVote = follows && ['vote', 'abstain'].includes(read(consequence.text.replace(conditionIntro, '')).kind);
    const sharedCondition = scope.pendingCondition || startsCondition || field === '改票条件' || vote && part.votePremise
      || (kind === 'vote' || qualified && !separateVote) && (part.proviso || tailCondition);
    const conditional = sharedCondition || vote && part.pendingAction;
    // 明确否认自己说过的紧邻引语只能撤销同一主张，不能肯定其中的内容。
    if (deniedQuote && !deniedQuote.back && !selfSpeech(value) && !framedRole && !part.end && next && actor === speaker && !reported && !conditional &&
        !scope.parent && !scope.nonPersonal && value.startsWith('我')) next.disavowed = true;
    // 请求复读一整段直引时，引号已界定正文。只给标题加引号仍要核对后面的正文。
    scope.nonPersonal ||= lead && !(reading && part.colon && next?.scope.parent === scope && !reportField.test(next.text));
    const directed = !main.includes('我') && before?.scope === scope && !before.end && address.test(before.text);
    if (part.colon && next && !next.scope.parent && !source && otherVoice(part, speaker)) scope.voteQuote = true;
    const blockedVote = vote && (afterVote || scope.voteQuote || part.nonAssertion || part.offRound || part.outside || part.draft ||
      /(?:不|不会|不再)改(?:票|投)/u.test(body));
    // 依据栏只接纳本人明确表述的立场。转述和附条件的内容保留原归属。
    const opinion = kind === 'suspect' || kind === 'trust';
    const basis = opinion && body.startsWith('我');
    part.unresolved = kind === 'unknown' && !part.framed && !ownTopic.test(value) &&
      !scope.parent && !reported && !conditional;
    // 未说明来源的前件约束整句，插入称呼或比较对象不能解除它。
    const dependentOpinion = linked && before.pendingOpinion;
    part.pendingOpinion = dependentOpinion || kind === 'reject' || part.unresolved && !replyTo.test(value) &&
      (part.colon || !address.test(value) && !/^比起[1-9]\d*号$/u.test(value));
    const blockedOpinion = opinion && (dependentOpinion || !assertedOpinion(part, next, read));
    let mode = 'direct';
    let tentative = false;
    if (reported) mode = 'reported';
    else if (conditional) mode = 'conditional';
    else if (blockedVote || blockedOpinion || planned || (part.nightAction || dated || subject === 'check' || subject === 'claim' ||
      statementOfRole && part.disclaimed || kind === 'claim' && (denial.test(body) || part.nonAssertion)) && part.framed ||
      statementOfRole && framedRole ||
      scope.parent && !endorsed || scope.nonPersonal || directed || part.question || kind === 'unknown'
      || kind === 'roleGuess' || kind === 'vote' && /他|她/.test(body)
      || ['追问', '争票', '跟进', '票型核对', '回应质疑', '回应提问', '改票说明', '用药记录', '守护记录', '开枪结果'].includes(field)
      || field === '判断依据' && !basis || field === '查验结果' && !checking && subject !== 'check' || (lastWord && vote)) mode = 'uncertain';
    else if (leaning) {
      tentative = !denial.test(body);
      mode = tentative ? 'uncertain' : 'denied';
    } else if (kind !== 'withdraw' && kind !== 'reject' && !replacement && denial.test(body)) mode = 'denied';
    else if (kind !== 'withdraw' && uncertainty.test(value)) mode = 'uncertain';
    else if (kind === 'vote' && (!target || /了$/.test(body) || !act.focused && field !== '行动计划'
      && !/^(?:我|改投|改票|票给|票投|票我|这票|这一票)/.test(part.voteBody ?? main))) mode = 'uncertain';
    else if (kind === 'claim' && !act.held && field !== '身份声明' && !/^(?:我|跳|认|底牌|身份|[1-9]\d*号)/.test(declaration)) mode = 'uncertain';

    const night = mode === 'direct' && (dated?.night ?? act.night);
    const amend = correction.test(value) && actor === speaker && !reported && !conditional && !scope.parent &&
      !scope.nonPersonal && !framedRole && !part.question && !part.framed && !field;
    // “更正”只有在后面紧跟完整的本人报验时才指明对象。改席时按夜次，
    // 没有夜次则仍只限原目标。分句保持原有顺序和出处，供模型和举证复查。
    if (checking && mode === 'direct' && actor === speaker && isSeatNumber(target, size) &&
        before?.amend && !part.framed && !scope.parent && !before.fieldBoundary) {
      const undo = { kind: 'withdraw', mode: 'direct', scope: 'check', target: night ? null : target,
        ...(night && { night }) };
      Object.assign(before.amend, undo);
      if (before.review) Object.assign(before.review, undo, { personal: true });
    }
    // 公开引用核对时复用完整分句、票种、归属和否定作用域。原始识别输出不增加字段。
    if (inspect && !(introducing && !part.end && next)) {
      // 逗号后的票意可能受前一分句制约。前件没有辨明时，仍保留原始判断供推理，
      // 但不把后件单独拿给他人举证。句末、独立栏目和引号层级隔离这个约束。
      const dependent = before?.scope === scope && !before.end && !before.fieldBoundary &&
        before.unresolved && before.voteBody !== '' && (vote || kind === 'unknown' && body.includes('票'));
      const own = actor === speaker && !framedRole && !reported &&
        !conditional && (!scope.parent || endorsed) && !scope.nonPersonal && !part.question &&
        field !== '追问' && field !== '争票';
      const personal = own && !directed;
      // “本人席号，身份”允许模型识别省略自述。仍按原标准核对公开引用。
      const selfRole = own && directed && before.text === speaker + '号' && !part.framed && roles.get(body);
      part.review = {
        ...(selfRole && { selfRole }),
        // 有明确更正引导词时才接受新方向。单独否认旧结果只停用同席同向的引用。
        ...(personal && !part.framed && !scope.planned && !scope.disputed && !field &&
          kind === 'unknown' && amendment && { mention: { ...amendment.previous, denied: true } }),
        ...(personal && !part.framed && kind === 'unknown' && cancellation &&
          { mention: { kind: 'withdraw', ...cancellation } }),
        ...((undoVote || part.standalone && subject === 'vote') && mode === 'direct' && { mention: act }),
        ...((part.voteHead || startsCondition && kind === 'unknown') && { voteHead: true }),
        ...(kind === 'vote' && (act.redirect || voteCorrection.test(value)) && { redirect: true }),
        ...(part.disavowed && kind !== 'withdraw' && !conditional && !reported && !part.question && !denial.test(body) &&
          (actor === speaker || actor == null) && { mention: { kind, target, role, denied: true } }),
        body, ...(night && { night }), ballot: part.ballot, actor, kind, mode, target, tentative, role, scope: subject, report,
        ...(kind === 'claim' && { introduced: unresolvedSource(before, body, speaker, size) }),
        start: part.start, end: part.endOffset, field,
        personal: personal && !blockedVote && !amend && !part.framed, dependent: !!dependent,
        // 别人的撤回、退水和否认连旧主张也不能替本人撤销。
        ...(personal && part.framed && !part.irony && subject !== 'check' && subject !== 'claim' && { revokeOnly: true }),
      };
      // 反问尾句、后置条件仍可约束未被动作语法识别的否认。断句后不借用前一夜次。
      const tag = tail && /^(?:(是|对)不\1|(?:是|对|没错)(?:吗|吧|么))$/u.test(tail);
      inspect(part.review, linked && before, part.proviso || tailCondition || tag);
    }
    if (reported || mode === 'conditional' || scope.parent || scope.nonPersonal || part.framed || part.question ||
        part.ballot || part.offRound || part.outside || part.draft || directed) previousVote = undefined;
    else if (kind === 'vote' && (mode === 'direct' || tentative)) previousVote = target;
    else if (kind !== 'unknown' || !pause.test(body)) {
      // 省略号前的半句只给后面的撤销提供对象，不能单独确认为承诺。
      const interrupted = kind === 'unknown' && /^(.+?)\.{3,}(.*)$/u.exec(body);
      const head = interrupted && pause.test(interrupted[2]) && read(interrupted[1]);
      previousVote = head?.kind === 'vote' && !denial.test(interrupted[1]) ? head.target : undefined;
    }
    if (target) scope.reference = target;
    const continuing = part.end && scope.sentences > 1;
    if (continuing) scope.sentences--;
    scope.previous = reported && (!part.end || continuing) ? actor : null;
    scope.pendingCondition = sharedCondition && !part.end;
    scope.report = scope.previous && (scope.report || introducing) ? (introducing ? 'lead' : 'body') : undefined;
    const introduction = part.end ? undefined : introducing ? { actor } : lead ? { actor: null } : undefined;
    if (part.end) {
      scope.planned = scope.disputed = scope.voteQuote = false;
      if (!continuing) scope.nonPersonal = false;
    }
    // 未加栏目的第一句也可引出带栏目的后文。仅限有标题且没有明示句数的引述；
    // 正常收句、闭引号和本人切回话题都会清除来源。
    if (introduction && (part.colon || part.lineEnd) && !part.fieldBoundary && !next?.scope.parent &&
        !source?.sentences) scope.reportedBlock = introduction;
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
    if (report) statement.report = report;
    if (night) statement.night = night;
    if (tentative) statement.tentative = true;
    if (anchors && actor === speaker && kind === 'claim' && mode === 'direct') {
      anchors.push({ role, start: part.start, end: part.endOffset });
    }
    if (amend) part.amend = statement;
    statements.push(statement);
  }
  if (inspect) {
    reviewContexts(parts, speaker);
    restrictReportUse(parts, speaker, day, roles);
  }
  return statements;
}

// 引用核对可能把原解析的一条声明改判为假设。用原解析对应的文本位置连接两次读取，
// 不把原文或核对状态写回识别输出。
export function declarationAnchors(event, size) {
  const anchors = [];
  parseSpeech(event, 0, size, undefined, anchors);
  return anchors;
}

export function citationClauses(event, size) {
  const clauses = [];
  const roles = claimRoles(size).includes('GUARD') ? guardRoles : basicRoles;
  parseSpeech(event, 0, size, (c, before, qualified) => {
    const question = /[吗呢吧么]$/u.test(c.body);
    if ((c.personal || c.revokeOnly) && (c.kind === 'unknown' || c.kind === 'vote' && c.mode === 'uncertain')) {
      const direction = c.kind === 'unknown' && c.personal && !c.dependent && ballotMention(c.body);
      // 规整第一人称和问句语气只用于核对否认，不能补成新身份、票意或报验。
      const object = (question ? c.body.slice(0, -1) : c.body).replace(/^本人/u, '我');
      const mention = direction || citationMention(object, c.actor, roles);
      if (object === c.body || deniedReport(mention)) c.mention ??= mention;
      if (c.kind === 'unknown' && !c.mention) c.comment = selfComment(c, size);
      // 本人否认的宾语必须能独立还原成声明。否定其他人或其他信息不撤销本人的身份。
      // 将它交给统一的撤销时间线，跟前一条主张是否在同一段发言无关。
      if (c.kind === 'unknown' && !c.mention && denial.test(c.body)) {
        const act = classify(c.body.replace(denial, ''), null, c.actor, c.field, roles, c.ballot);
        if (act.kind === 'claim') c.mention = { ...act, denied: true };
      }
      // 语气、时态助词不改变撤销对象。复用原动作语法，只能收回引用，不能新增主张。
      if (c.kind === 'unknown' && !c.mention && c.body.endsWith('了')) {
        const act = classify(c.body.slice(0, -1), null, c.actor, c.field, roles, c.ballot);
        if (act.kind === 'withdraw' && act.scope === 'claim') c.mention = act;
      }
    }
    if (deniedReport(c.mention)) {
      // “我没说过『某夜……』”和直接否认沿用同一夜次口径。后置引述、设例、
      // 反问和无效夜次都不能替本人改口，也不能让模型把这一处补成新报验。
      const date = datedEntry(c.body.replace(/^本人/u, '我'), event.day) ||
        before && !before.framed && !before.outside && precedingNight(before.text, event.day);
      if (c.revokeOnly || qualified || question || date && !date.past) {
        c.personal = false;
        delete c.mention;
      } else if (date) Object.assign(c, { scope: 'check', night: date.night });
    }
    // 仅用原有角色词表标出整段模型可能指向的分句，不在这里认定身份声明。
    for (const [word, role] of roles) if (c.body.includes(word)) (c.namedRoles ??= new Set()).add(role);
    clauses.push(c);
  });
  return clauses;
}

// 同一次发言可以先声明、退水、再举例。逐分句核实当前生效的那次声明，
// 不能让另一处文字相同的主张代为授权。遇到归属不明的上下文只收紧公开引用。
export function declarationUse(clauses, at) {
  const claim = clauses[at];
  if (!claim) return 'blocked';
  const before = clauses[at - 1];
  // 有出处的复述或设例不改变本人的立场。本人说完又否认则连旧声明也不能沿用。
  if (claim.revokeOnly || claim.mode === 'conditional' || claim.mode === 'reported' ||
      before?.kind === 'unknown' && !claim.field && quoteCue(before.body)) return 'framed';
  if (!claim.personal || claim.mode !== 'direct' || claim.introduced || claim.unendorsed) return 'blocked';
  // 下一项可独立核实的主张或明确转向其他席位，结束省略主语的连续表述。
  // 未解分句可能修正前文。不能靠再次出现相同角色名才辨认出回指。
  for (const next of clauses.slice(at + 1)) {
    if (!next.personal || next.field !== claim.field || next.kind !== 'unknown') break;
    if (retrospective.exec(next.body)?.[1] && (next.target || denial.test(next.body))) return 'blocked';
    if (next.target || next.mention) break;
    // 本人的后续评价统一由公开时间线核对，不能在这里跳过已指明的宾语。
    if (next.comment) continue;
    if (quoteCue(next.body)) return 'blocked';
    if (!denial.test(next.body)) continue;
    // 否定夜间信息、技能或意向不等于撤回身份。系词省略宾语才沿用上句主张。
    const verb = attributionVerb.exec(next.body);
    if (verb && verb.index + verb[0].length === next.body.length) return 'blocked';
    break;
  }
  return 'confirmed';
}

// 以票作主语、席号作唯一宾语，区分原方向、改向和否定。否定改向不能反推本人投谁。
// 非标准改向只使旧方向失效，不授权新承诺或新预测。普通票型论证没有这个谓宾结构。
const ballotSubject = /^(?:我的?|这(?:一)?)?票(?:还|先|暂时|暂|就|也|肯定|一定|决定|确定|准备|打算)?(?:会|要|想)?/u;
const placement = /^(不再|不会|不|没)?(?:(改|转|换)(?:成|为|到|给|投给?)|(?:搁|放|落|压|押|挂|投|扔|丢)(?:在|到|给|向)?|给|归|在|指向|偏向|倾向于?)([1-9]\d*)号?$/u;

function ballotMention(body) {
  const subject = ballotSubject.exec(body);
  if (!subject) return;
  const match = placement.exec(body.slice(subject[0].length));
  if (!match) return;
  const [, denied, redirect, seat] = match;
  if (denied && redirect) return;
  return { kind: 'vote', target: +seat, denied: !!denied, changed: !denied, forecast: !denied && !redirect };
}

// 模型独立识别的票向可以进入争票推演。回到原始席号所在分句检查作用域，
// 不从同一事件里的另一处提及借用主语，也不因此产生公开票意或改票证据。
export function permitsForecast(event, size, target, anchor) {
  if (!Array.isArray(anchor) || event?.type !== 'speech' || event.sheriff || event.lastWord) return false;
  const [start, end] = anchor;
  const tokens = speechTokens(event.text, size).filter(t => t.target);
  if (!tokens.some(t => t.target === target && t.start === start &&
      (t.end === end || t.end + 1 === end && event.text[t.end] === '号'))) return false;
  const clauses = citationClauses(event, size);
  const at = clauses.findIndex(c => c.start <= start && end <= c.end);
  const c = clauses[at];
  if (!c?.personal || c.dependent || c.actor !== event.seat || c.ballot || c.mention?.denied ||
      c.field && !['当前判断', '行动计划'].includes(c.field)) return false;
  if (superseded(event, clauses, at, target)) return false;
  if (c.kind === 'vote') return c.target === target && (c.mode === 'direct' || c.tentative);
  return c.kind === 'unknown' && c.mention?.forecast === true && c.mention.target === target &&
    tokens.filter(t => t.start >= c.start && t.end <= c.end).length === 1;
}

const deniedReport = mention => mention?.denied && (check(mention.kind) || mention.kind === 'check');

// 对本人说法拆出否定的宾语，仍按原来的主张语法识别。这里只能阻止引用，
// 不能凭“没说要投”反推投票方向，或把多识别的报验加入原始证据表。
function citationMention(body, actor, roles) {
  const text = body.replace(/^(?:我(?!的))?(?:刚才|之前|刚刚|现在|目前|已经|从来?|[昨前][晚夜]|首夜|第(?:[一二三四五六七八九十]+|\d+)[晚夜])?(?:我(?!的))?(?:并(?!非))?/, '')
    .replace(/^([1-9]\d*号?)我(没(?:有)?|不再)(查验|验|查|报|发|投)过?(查杀|金水)?$/, '$2$3$1$4');
  const action = text.replace(/^(?:没(?:有)?|(?:未|不曾)(?=验|查|报|给|向|发)|不再|并非|否认|不是我)(?:说过?|表示过?|承诺过?|讲过?)?(?:我(?!的)|自己)?/, '');
  // “给某席发过某结果”和“给某席发的不是某结果”分别否定动作和宾语。
  // 只接纳单一受验席、单一结果和一处否定。不能通过消去双重否定新增报验。
  const delivery = /^(?:给|向)([1-9]\d*)号?(?:发|报)(?:过|了)?(?:的(不是|并非))?(?:[1一][张个])?(查杀|金水)$/u.exec(action);
  if (delivery) {
    const [, target, copula, result] = delivery;
    const deniedAction = action !== text;
    if (deniedAction !== Boolean(copula)) return { ...verdict(target, result), denied: true };
  }
  const content = action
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
  // 缺少结果时只认查验动作。“没给某席”省略的可能是票，不能先把“给”换成“验”。
  if (denied && /^(?:验|查验|查|报)[了过]?[1-9]\d*号?$/.test(content)) {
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
  const window = exileWindow();
  for (const [eventIndex, event] of events.entries()) {
    if (window.advance(event)) intents = {};
    if (window.closed.has(event.seat)) delete intents[event.seat];
    if (event.type !== 'speech') continue;
    for (const statement of parseSpeech(event, eventIndex, size)) {
      if ([statement.actor, statement.target].some(s => s != null && !isSeatNumber(s, size))) continue;
      statements.push(statement);
      if (statement.ballot) continue;
      const { speaker, target, kind, mode, role, scope } = statement;
      if (window.closed.has(speaker) && (kind === 'vote' || scope === 'vote')) continue;
      if (statement.tentative) delete intents[speaker];
      if (mode === 'direct') {
        if (kind === 'vote') intents[speaker] = target;
        if (kind === 'claim') claims[speaker] = role;
        if (scope === 'vote' && (!target || target === intents[speaker])) delete intents[speaker];
      }
      if (mode === 'denied') {
        if (kind === 'vote' && intents[speaker] === target) delete intents[speaker];
      }
      if (revokesClaim(statement, claims[speaker])) delete claims[speaker];
    }
  }
  return { statements, intents, claims };
}
