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

// 只撤回本人提到的主张。否定须修饰撤回本身，不能用前半句的否定替代。
function cancellation(clause, previous) {
  const { body, kind, mention } = clause;
  if (mention?.kind === 'withdraw' && mention.scope === 'claim' && !mention.denied) return { topic: 'claim' };
  if (mention?.denied && ['vote', 'check', 'checkWolf', 'checkGood', 'claim', 'suspect', 'trust'].includes(mention.kind)) {
    return { topic: topic(mention.kind), target: mention.target, role: mention.role,
      kind: check(mention.kind) || topic(mention.kind) === 'stance' ? mention.kind : undefined };
  }
  // 未获确认的新票向只能排除其他旧方向，不能用来指称失约。
  if (mention?.changed) return { topic: 'vote', except: mention.target };
  if (kind !== 'unknown' && kind !== 'withdraw') return;
  // 后置否定须能确定是本人的哪次主张，后续与前置撤回共用对象和话题核对。
  // 评议别人的身份、说某事不算依据，都不能收回本人的声明。
  const explicit = revision.exec(body);
  const action = explicit ?? /不算(?:数)?了?$/u.exec(body);
  if (!action) return;
  const subject = body.slice(0, action.index);
  if (!explicit && (!/^(?:我|本人)/u.test(subject) || /\d|你|他|她|别人/u.test(subject))) return;
  if (/(?:不(?:会|是|再|要|能|想)?|没(?:有)?|并非|无需)(?:说过?|要|想|打算|我)*$/u.test(subject) ||
      /是否|[吗呢吧]$/u.test(body)) return;
  if (/^(?:请|让|建议|希望|麻烦|你|他|她|别人|有人)|^\d+号的/u.test(subject) ||
      /(?:\d+号|你|他|她|别人|有人)(?:本人|自己|刚才|已经|想|要|打算)*$/u.test(subject)) return;
  if (/提问|问题|追问/u.test(body)) return;
  if (/身份|起跳/u.test(body)) return { topic: 'claim' };
  const scope = objects(body);
  if (/报验|查验|查杀|金水|验人/u.test(body)) {
    const wolf = body.includes('查杀'), good = body.includes('金水');
    return { topic: 'check', ...scope, kind: wolf === good ? undefined : wolf ? 'checkWolf' : 'checkGood' };
  }
  if (/怀疑|质疑|指控|评价/u.test(body)) return { topic: 'stance', ...scope };
  if (/票|投/u.test(body)) return { topic: 'vote', ...scope };
  if (previous && !scope.targets && /(?:刚才|这|那|上)(?:一)?句/u.test(body)) return previous;
  if (explicit) return { topic: 'all', ...scope };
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
