import { isWolf } from './board.mjs';
import { wolfStatus } from './commitments.mjs';

const name = seat => seat + '号';
const names = seats => seats.map(name).join('、');
const check = row => row.kind === 'checkWolf' || row.kind === 'checkGood';
const describe = ({ actor, target, kind }) => name(actor) + ({
  claim: '认民',
  checkGood: '报' + name(target) + '金水', checkWolf: '报' + name(target) + '查杀',
  suspect: '怀疑' + name(target), trust: '相信' + name(target),
})[kind];

function proof(kind, rows, fact, full, short) {
  const eventIndices = [...new Set(rows.map(r => r.eventIndex))];
  return { kind, fact, eventIndices, text: [fact + '。' + full, fact + '。' + short] };
}

// 只使用本轮准许说出的重点。候选排序、票数和同分轮序都不能自行生成站边。
function focus(plan, view) {
  const { stance, target } = plan;
  if (!stance || stance.topicSeat !== target || !view.alive.includes(target) ||
      !['lean', 'attention'].includes(stance.strength) || stance.ties?.length) return;
  return target;
}

function declarations(evidence, self) {
  const current = new Map();
  for (const s of evidence.statements) {
    if (s.kind === 'claim' && s.role === 'SEER' && s.mode === 'direct' &&
        s.actor === s.speaker && s.actor !== self && evidence.claims[s.actor] === s.role) {
      current.set(s.actor, s);
    }
  }
  return [...current.values()];
}

// 同一份报验可以回答站边、对跳及如何处理被验者。只在有唯一对应关系时合并，
// 问某人报验不能顺带认定他跳过身份；认某人身份也不表示要跟他投票。
function dispute(q, questions, reports, priority) {
  const seat = q.about?.[0];
  if (q.aspect === 'treatment') return seat;
  if (q.aspect === 'alignment') {
    const own = reports.filter(r => r.actor === seat);
    return own.find(r => r.target === priority)?.target ?? own.at(-1)?.target;
  }
  if (q.aspect === 'counterclaim') {
    const related = questions?.filter(item => ['alignment', 'treatment'].includes(item.aspect)) ?? [];
    const targets = new Set(related.map(item => dispute(item, questions, reports, priority)).filter(Boolean));
    if (targets.size === 1) return [...targets][0];
  }
}

function identity(claims, plan, priority) {
  const seats = claims.map(c => c.actor);
  const group = names(seats);
  const several = seats.length > 1;
  const fact = group + (several ? '都' : '') + '自称预言家';
  if (plan.identity === 'SEER') {
    return proof('counterclaim', claims, fact, '本局只有一名预言家，我不认' + group + '的身份声明。',
      '我不认' + group + '的预言家身份。');
  }
  const focus = seats.includes(priority) ? '我先看' + name(priority) + '。' : '';
  return proof('counterclaim', claims, fact, (several ? '这些声明不能同时成立，我暂不站边。' :
    '别的对跳我还没核准，我暂不凭自述认' + group + '是真预。') + focus,
    (several ? '有对跳，我暂不站边。' : '对跳未核准，我暂不认定。') + focus);
}

// 分类汇总后的线索先还原顺序。范围和对被验者的处理必须核对同一份最新表态。
function positions(actor, signals, view) {
  return signals.filter(s => s.actor === actor && s.target !== view.selfSeat &&
    (check(s) || s.day === view.day && ['suspect', 'trust'].includes(s.kind)))
    .toSorted((a, b) => a.eventIndex - b.eventIndex);
}

function contraryPosition(own, latest) {
  const negative = s => s.kind === 'checkWolf' || s.kind === 'suspect';
  const other = own.findLast(s => s.target === latest.target && check(s) !== check(latest));
  return other && negative(other) !== negative(latest) ? other : undefined;
}

function scope(q, signals, priority, view, evidence, plan, sources) {
  const actors = q.about.toSorted((a, b) => a - b);
  const rows = [];
  let disputed = false;
  for (const actor of actors) {
    const own = positions(actor, signals, view);
    if (!own.length) {
      // 没有核准的范围明细时，只讨论提出者能否被排除，不替他填补提名。
      const stated = evidence.claims?.[actor] === 'VILLAGER' && evidence.statements.findLast(s =>
        s.kind === 'claim' && s.actor === actor && s.speaker === actor && s.role === 'VILLAGER' &&
        s.mode === 'direct' && Number.isInteger(s.eventIndex));
      if (!stated || !view.alive.includes(actor) || isWolf(view.role) || plan.reports?.some(c => c.seat === actor) ||
          wolfStatus(sources.estimate?.(actor)) !== null ||
          evidence.events.some(e => e.type === 'reveal' && e.seat === actor)) return;
      rows.push(stated);
      continue;
    }
    const latest = own.at(-1);
    const contrary = contraryPosition(own, latest);
    if (contrary) {
      rows.push(contrary);
      disputed = true;
    }
    rows.push(latest);
  }
  const fact = rows.map(describe).join('，');
  if (disputed && actors.length > 1) return;
  if (disputed) return proof('scope', rows, fact, '报验和眼下的判断不一致，我要先听解释再采纳这个范围。',
    '报验和判断不一致，我先保留意见。');
  const claims = rows.filter(r => r.kind === 'claim').map(s => s.actor);
  if (claims.length) {
    const other = rows.filter(check).map(s => s.actor);
    if (claims.length + other.length !== rows.length || other.length && plan.identity === 'SEER') return;
    const split = other.length ? names(other) + '的报验只作参考，' : '';
    const keep = '我不会凭自述排除' + names(claims) + '。';
    return proof('scope', rows, fact, split + '提范围不能自证，' + keep, split + keep);
  }
  const matches = rows.some(r => r.target === priority && ['checkWolf', 'suspect'].includes(r.kind));
  const direction = matches ? '我优先看' + name(priority) + '，' : '';
  return proof('scope', rows, fact, direction + '我只把这些当线索，不按这套范围排除其他人。',
    direction + '范围我不照搬。');
}

// evidence 来自本轮 citationTable，signals 由 assessmentsFor 核对本人、直接表态和来源。
// 不回读原始模型输出或本席的私密信息。公开重点和这条线一致也不代表它导致了选人。
export function claimPosition(q, plan, evidence, signals, view, sources = {}) {
  if (!view || plan.actionType !== 'DAY_SPEAK' || plan.defense || view.pk ||
      plan.self !== view.selfSeat || q.about?.includes(plan.self)) return;
  const priority = focus(plan, view);
  if (q.aspect === 'scope' || q.aspect === 'frameworks') {
    // 单问与并问涉及同一个人时可以合答，前提是两个发言者都得到独立评价。
    if (q.aspect === 'scope') {
      const pair = plan.questions?.find(item => item.aspect === 'frameworks' &&
        item.about.includes(q.about[0]) && !item.about.includes(plan.self));
      if (pair) {
        const answer = scope(pair, signals, priority, view, evidence, plan, sources);
        if (answer) return answer;
      }
    }
    return scope(q, signals, priority, view, evidence, plan, sources);
  }
  if (!['alignment', 'counterclaim', 'treatment'].includes(q.aspect) || view.counts?.SEER !== 1) return;
  const claims = declarations(evidence, plan.self);
  const seats = claims.map(c => c.actor);
  const reports = signals.filter(s => check(s) && s.target !== plan.self && s.actor !== plan.self);
  const target = dispute(q, plan.questions, reports, priority);
  const rows = reports.filter(r => r.target === target);
  const asksRole = q.aspect === 'counterclaim' || q.aspect === 'alignment' && seats.includes(q.about[0]);
  if (evidence.events.some(e => e.type === 'reveal' &&
      (e.role === 'SEER' || e.seat === target || seats.includes(e.seat) || rows.some(r => r.actor === e.seat)))) return;
  if (!rows.length || plan.identity === 'SEER' || plan.reports?.some(c => c.seat === target)) {
    if (asksRole && seats.length) return identity(claims, plan, priority);
    return;
  }
  if (q.aspect === 'counterclaim' && !seats.length) return;
  const actors = rows.map(r => r.actor);
  const linked = seats.some(s => actors.includes(s));
  if (q.aspect === 'counterclaim' && !linked) return identity(claims, plan, priority);
  const role = !linked ? '' : seats.length === 1 ? '我只核到' + names(seats) + '跳预，' : names(seats) + '都跳预，';
  const fact = role + rows.map(describe).join('，');
  const conflict = rows.some(r => r.kind !== rows[0].kind);
  const hit = rows[0].kind === 'checkWolf';
  const { stance } = plan;
  const driver = conflict ? 'conflict' : 'accused';
  const shared = stance?.basis && stance.drivers.includes(driver) && stance.evidenceRefs.length &&
    stance.evidenceRefs.every(i => rows.some(r => r.eventIndex === i)) &&
    (conflict ? stance.reportTarget === target : hit && plan.target === target && actors.includes(plan.point?.by));
  // 另一人报验本席也会削弱单方报验的说服力，由回应质疑栏目处理，不在此复述。
  const disputed = seats.length > 1 || rows.length > 1 || signals.some(r => check(r) && !actors.includes(r.actor));
  const single = linked && !disputed && !contraryPosition(positions(actors[0], signals, view), rows[0]);
  const take = single && hit && shared && priority === target && !isWolf(view.role) &&
    stance.strength === 'lean' && wolfStatus(sources.estimate?.(target)) === null;
  const secondary = !hit && !conflict && priority && priority !== target && view.alive.includes(target) &&
    !isWolf(view.role) && wolfStatus(sources.estimate?.(target)) === null;
  const order = priority === target || actors.includes(priority) ? '我先看' + name(priority) + '。' :
    secondary ? '我暂不优先排查' + name(target) + '。' : '';
  const rivalry = linked && seats.length > 1 ? '有对跳，' : '';
  const side = conflict ? '报验冲突，我暂不站边。' :
    disputed ? '我暂不站边。' : '我暂不认定' + name(actors[0]) + '是真预。';
  const [full, short] = conflict ? ['我不拿其中一份报验给' + name(target) + '定性。', name(target) + '待定。'] :
    hit ? ['查杀只当线索，不能就此认' + name(target) + '是狼。', '查杀只当线索。'] :
      ['我不凭金水把' + name(target) + '排除在外。', '不凭金水排除' + name(target) + '。'];
  const opinion = take ? '我暂按' + name(actors[0]) + '这条线排查，没认定他是真预。' + order + full :
    side + order + full;
  const brief = take ? '我暂按这条线排查，不认铁预。' + order : side + order + short;
  const result = proof('claim-position', [...(linked ? claims : []), ...rows], fact,
    rivalry + opinion, rivalry + brief);
  if (shared) result.shared = true;
  return result;
}
