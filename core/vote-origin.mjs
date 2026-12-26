import { isExile } from './ballot-scope.mjs';

const revision = /撤回|收回|作废|取消|更正|改口|说错|口误|反话|玩笑|才怪|排除/u;
export const revises = text => revision.test(text.replace(/\s/gu, ''));

export const check = kind => kind === 'checkGood' || kind === 'checkWolf';
export const topic = kind => check(kind) ? 'check' : kind === 'abstain' ? 'vote' :
  kind === 'suspect' || kind === 'trust' ? 'stance' : kind;

// 未分类分句里的第一个数字可能是夜次、票轮或数量。席号已经由原解析器按板型归一化。
// 只认有席号标志或动作明确指向的宾语。没说清对象时停用该人的相关依据。
function objects(body) {
  const seats = new Set();
  for (const item of body.matchAll(/[1-9]\d*/g)) {
    const before = body.slice(0, item.index);
    const after = body.slice(item.index + item[0].length);
    if (after.startsWith('号') || !/^[晚夜天日轮次张人]/.test(after) &&
        /(?:对|给|验|查|投|出|查杀|金水|怀疑|信|相信|验了|查了|投了)$/.test(before)) seats.add(+item[0]);
  }
  return seats.size ? { targets: seats } : {};
}
export function refers(change, seat) {
  return change.targets ? change.targets.has(seat) : !change.target || change.target === seat;
}

// 有明确话题时，按宾语限制撤销范围。不能用刚才另一句的主张填空。
const topics = new Map([
  ['claim', ['身份', '身份声明', '起跳']],
  ['check', ['报验', '查验', '查验结果', '查杀', '金水', '验人']],
  ['stance', ['怀疑', '质疑', '指控', '评价']],
  ['vote', ['投票', '票向', '票', '投']],
]);

function subjectScope(scope, object) {
  if (scope !== 'check') return { scope };
  const wolf = object.includes('查杀'), good = object.includes('金水');
  return { scope, report: wolf === good ? undefined : wolf ? 'checkWolf' : 'checkGood' };
}

export function namedWithdrawal(object) {
  for (const [scope, words] of topics) if (words.includes(object)) return subjectScope(scope, object);
}

// 明确撤回某个身份只影响对应的有效声明。泛指撤回身份或退水时没有 role。
export function revokesClaim(act, role) {
  return act.scope === 'claim' && act.mode === 'direct' && (!act.role || act.role === role) ||
    act.kind === 'claim' && act.mode === 'denied' && act.role === role;
}

// “刚才的查验”只回看同一段发言中已报的结果，不能清空此前发言中的各夜记录。
export function nearWithdrawal(act) {
  if (act.scope !== 'check') return false;
  const text = (act.source ?? act.body ?? '').replace(/\s/gu, '');
  return text.includes('刚才的') ||
    /^(?:我)?(?:撤回|收回)?(?:[这那][一1]?[条句]|我?刚[才刚](?:说|报)?的)/u.test(text);
}

// 撤回“昨天公布的查验”指向公开发言的日期，和“昨夜的查验”不同。
// 这个限定只在重建时使用，不将公布日或发言日填入 night。
export function publicationDay(act) {
  const text = (act.source ?? act.body ?? '').replace(/\s/gu, '');
  const date = /(?:撤回|取消|收回)(?:我)?([昨今])[天日](?:公布|公开|宣布|报)的/u.exec(text);
  if (date) return act.day - Number(date[1] === '昨');
}

export const revokesReport = (act, kind, target) => act.mode === 'direct' && act.scope === 'check' &&
  (!act.target || act.target === target) && (!act.report || act.report === kind);

// 只撤回本人提到的主张。否定须修饰撤回本身，不能用前半句的否定替代。
function cancellation(clause, previous) {
  const { body, kind, mention } = clause;
  if (kind === 'withdraw' && clause.scope === 'check' && clause.mode === 'direct') {
    return { topic: 'check', target: clause.target, kind: clause.report };
  }
  if (kind === 'withdraw' && clause.scope === 'claim' && clause.role && clause.mode === 'direct') {
    return { topic: 'claim', role: clause.role };
  }
  if (mention?.kind === 'withdraw' && !mention.denied) {
    if (mention.scope === 'previous') return previous;
    if (topics.has(mention.scope)) {
      return { topic: mention.scope, role: mention.role, kind: mention.report, target: mention.target };
    }
  }
  if (mention?.denied && ['vote', 'check', 'checkWolf', 'checkGood', 'claim', 'suspect', 'trust'].includes(mention.kind)) {
    return { topic: topic(mention.kind), target: mention.target, role: mention.role,
      kind: check(mention.kind) || topic(mention.kind) === 'stance' ? mention.kind : undefined };
  }
  // 未获确认的新票向只能排除其他旧方向，不能用来指称失约。
  if (mention?.changed) return { topic: 'vote', except: mention.target };
  if (kind !== 'unknown' && kind !== 'withdraw') return;
  const action = revision.exec(body);
  if (!action) return;
  const subject = body.slice(0, action.index);
  if (/(?:不(?:会|是|再|要|能|想)?|没(?:有)?|并非|无需)(?:说过?|要|想|打算|我)*$/u.test(subject) ||
      /是否|[吗呢吧]$/u.test(body)) return;
  if (/^(?:请|让|建议|希望|麻烦|你|他|她|别人|有人)|^\d+号的/u.test(subject) ||
      /(?:\d+号|你|他|她|别人|有人)(?:本人|自己|刚才|已经|想|要|打算)*$/u.test(subject)) return;
  if (/提问|问题|追问/u.test(body)) return;
  const scope = objects(body);
  for (const [name, words] of topics) {
    if (!words.some(word => body.includes(word))) continue;
    if (name === 'claim') return { topic: name };
    return { topic: name, ...scope, kind: subjectScope(name, body).report };
  }
  if (previous && !scope.targets && /(?:刚才|这|那|上)(?:一)?句/u.test(body)) return previous;
  return { topic: 'all', ...scope };
}

// 两个消费方按同样的分句顺序解释“上一句”。引文可以收紧举证，不能提供新方向。
export function reviewClause(clause, previous) {
  if (!clause.personal && !clause.revokeOnly && !clause.mention?.denied) return;
  const change = cancellation(clause, previous);
  const { kind, target } = clause.mention ?? clause;
  // 改向既撤销先前的票，也能成为下一句回指的对象，不能把“这句话作废”扩大到全部主张。
  if (clause.mention?.changed) return { change, subject: { topic: 'vote', target } };
  if (!change && (clause.mode === 'direct' || clause.tentative || check(kind) && clause.mention) &&
      ['check', 'vote', 'claim', 'stance'].includes(topic(kind))) {
    return { subject: { topic: topic(kind), target, role: clause.role } };
  }
  return { change };
}

export const currentVote = (event, clause) => !event.sheriff && !event.lastWord && isExile(clause) &&
  !/昨天|昨日|上(?:一)?轮|第.+天/u.test(clause.body);

export const concerns = (change, target) => refers(change, target) && (!change.except || change.except !== target);

// 模型锚点只对这次提及生效。后续本人重新表态需要自己的锚点。
export function superseded(event, clauses, at, target) {
  let previous = { topic: 'vote', target };
  for (const part of clauses.slice(at + 1)) {
    const review = reviewClause(part, previous);
    previous = review?.subject;
    if (!review || !currentVote(event, part)) continue;
    if (review.change) {
      if (part.mention?.changed) return true;
      if (['all', 'vote'].includes(review.change.topic) && concerns(review.change, target)) return true;
      continue;
    }
    if (!part.personal) continue;
    if (part.kind === 'withdraw' && part.scope === 'vote' || part.kind === 'vote' && part.mode === 'denied') {
      if (!part.target || part.target === target) return true;
      continue;
    }
    if (part.kind === 'vote' || part.scope === 'vote' || part.mention?.kind === 'vote') return true;
  }
  return false;
}
