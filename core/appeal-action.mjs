// 普通发言和放逐自辩共用。只读取已批准的本轮计划和公开举证表，假设与实投分离。
import { isExile } from './ballot-scope.mjs';
import { deliver } from './speech.mjs';
import { ballotStudy } from './appeal-ballots.mjs';

const list = x => x == null ? [] : [x].flat();
const roleFields = ['身份声明', '查验结果', '用药记录', '守护记录', '开枪结果'];
const available = item => item.state !== 'cast';
const current = plan => plan.fields.当前判断 ? '当前判断' : '行动计划';

// 报查杀的人不用再去核对自己的查杀，对跳双方也不能替自己作证。
export function witnesses({ point }) {
  const { kind, by, against, rival } = point ?? {};
  return kind === 'accused' ? [by] : kind === 'conflict' ? [by, against] : kind === 'rival' ? [rival] : [];
}

export function appealContext(view, plan, table, order, questions, listeners) {
  const { day, selfSeat: self, counts, round, pk, pkSeats, sheriffSeat, alive } = view;
  const targets = pk ? pkSeats : alive;
  const pending = order?.pending.slice(1) ?? [];
  const missed = table.events.filter(e => e.type === 'missedVote' && isExile(e) && e.day === day &&
    (e.round ?? 1) === round).map(e => e.seat);
  const contract = { counts, sheriffSeat, alive, pk, targets, missed, abstain: true };
  const { target } = plan;
  const subject = targets.includes(target) && target !== self && !plan.degraded &&
    (pk || ['attention', 'lean', 'pledge'].includes(plan.stance?.strength) && plan.stance.topicSeat === target);
  const refs = plan.stance?.evidenceRefs ?? [];
  const allowed = new Set(table.eventIndices);
  const provenance = refs.length && refs.every(i => allowed.has(i)) ? [...refs] : [];
  // 自辩时只允许引用本日台下听众的公开首投。不能把上一天的票当成今天的复投方向。
  if (pk) {
    for (const item of listeners) {
      if (item.first?.target === self && allowed.has(item.first.eventIndex)) provenance.push(item.first.eventIndex);
    }
  }
  const switchVote = table.ballots.find(b => b.actor === target && b.promised && b.target !== b.promised &&
    plan.point?.kind === 'switch' && b.eventIndex === plan.point.eventIndex &&
    b.promiseEventIndex === plan.point.promiseEventIndex && b.promised === plan.point.from &&
    b.target === plan.point.to && b.day === plan.point.day && b.round === plan.point.round);
  const audience = listeners.map(item => {
    const { actor } = item;
    const ballot = table.ballots.findLast(b => b.actor === actor && isExile(b) &&
      (b.day === day - 1 || pk && b.day === day && b.round === 1));
    const history = ballot && { target: ballot.target, eventIndex: ballot.eventIndex,
      runoff: !!pk && ballot.day === day };
    const concerns = questions.filter(q => q.actor === actor).map(({ id, topics, eventIndex }) =>
      ({ id, topics, eventIndex }));
    // 过往同场投法仅作兴趣假设。未询问的人也可能在意被点名或同轮投过的人。
    const involved = !!switchVote && ([switchVote.target, switchVote.promised].includes(actor) ||
      ballot?.day === switchVote.day && ballot.round === switchVote.round && ballot.target != null &&
      [target, switchVote.target, switchVote.promised].includes(ballot.target));
    return { ...item, ...(history && { history }), concerns, involved,
      canReply: order ? pending.includes(actor) : null,
      replyPosition: pending.indexOf(actor) < 0 ? null : pending.indexOf(actor) + 1 };
  });
  return { self, target, subject, listeners: audience, contract, pending, knownOrder: !!order, provenance, switchVote };
}

// 条件请求必须指向已有的公开方向和依据，不能新增身份、技能披露或承诺。
export function approveRequests(ctx, approved) {
  if (!ctx?.subject || !approved.fields.判断依据 || !approved.fields[current(approved)] ||
      approved.required.includes('争票') || approved.answers?.some(a => a.field === '争票')) return approved;
  const runoff = ctx.contract.pk && approved.defense;
  if (!runoff && !['lean', 'pledge'].includes(approved.stance?.strength)) return approved;
  const { listeners, target, switchVote, provenance } = ctx;
  const supported = switchVote && provenance.includes(switchVote.eventIndex) &&
    provenance.includes(switchVote.promiseEventIndex);
  if (!provenance.length || !runoff && approved.point?.kind === 'switch' && !supported) return approved;
  const variants = list(approved.fields.争票);
  const directed = [];
  const own = runoff || approved.stance?.strength === 'pledge' ? [] : witnesses(approved);
  for (const { actor, state, target: vote, concerns, involved, first } of listeners) {
    if (actor === target || own.includes(actor) || state === 'cast' || state === 'announced' && vote === target) continue;
    if (runoff && (first?.target !== ctx.self || !provenance.includes(first.eventIndex))) continue;
    const focus = supported ? `请对照${target}号的表态和实投，若改票理由不充分` : '若你核过这条依据也有同样疑点';
    const refs = concerns.map(c => c.eventIndex);
    const text = runoff ? `${actor}号，首投你投了我。若原先的疑点已经解开，请考虑复投${target}号。` :
      `${actor}号，${focus}，请考虑投${target}号。`;
    if (variants.includes(text)) continue;
    directed.push({ actor, variant: variants.length, refs, involved });
    variants.push(text);
  }
  if (!directed.length) return approved;
  const needs = [...new Set([...(approved.dependsOn?.争票 ?? []), current(approved), '判断依据'])];
  return { ...approved, fields: { ...approved.fields, 争票: variants },
    dependsOn: { ...approved.dependsOn, 争票: needs }, directed };
}

// 从既有批准句取子集，保留原依赖并重映射答案下标。没有任何原始发言可作插槽。
function subset(approved, keys, fixed) {
  const keep = new Set(approved.required);
  for (const key of keys) if (approved.fields[key]) keep.add(key);
  for (const key of keep) for (const dep of approved.dependsOn?.[key] ?? []) keep.add(dep);
  const fields = {}, dependsOn = {};
  for (const key of keep) {
    fields[key] = fixed.has(key) ? [list(approved.fields[key])[fixed.get(key)]] : approved.fields[key];
    if (approved.dependsOn?.[key]) dependsOn[key] = approved.dependsOn[key];
  }
  const answers = (approved.answers ?? []).filter(a => keep.has(a.field)).map(a => {
    if (!fixed.has(a.field)) return a;
    const remap = xs => xs.includes(fixed.get(a.field)) ? [0] : [];
    return { ...a, variants: remap(a.variants), ...(a.named && { named: remap(a.named) }) };
  });
  const priority = [...new Set([...keys, ...approved.priority ?? []])].filter(k => keep.has(k));
  const { actionType, self, target, required } = approved;
  return { actionType, self, target, required, fields, priority, dependsOn, answers };
}

function coverage(plan, selected) {
  return (plan.answers ?? []).filter(a => selected.some(s =>
    s.field === a.field && a.variants.includes(s.variant)));
}

const same = (a, other) => a.id === other.id && a.topic === other.topic && a.actor === other.actor;
function alternatives(approved, ctx, limit, baseline) {
  const original = deliver(baseline ?? approved, limit).delivery.selected;
  const hard = new Map(original.filter(s => roleFields.includes(s.field) || s.field === '改票说明')
    .map(s => [s.field, s.variant]));
  const protectedAnswers = coverage(approved, original);
  const essentials = [...hard.keys(), current(approved)];
  // 实际发言不能为了提高试算分丢掉已送达的理由、质疑回应、改票条件和后续解释。
  // 离线消融可以另测只报方向的文案。答复核对仍用完整的原问题和实发变体。
  const retained = baseline ? original.map(s => s.field).filter(k => !['争票', '追问'].includes(k)) : [];
  if (baseline) {
    // 原来放不下的选用项仍保留依赖与舍弃记录。不能因新文案让出空间而扩大身份披露。
    for (const field of Object.keys(baseline.fields)) {
      if (field === '争票' || field === '追问' || roleFields.includes(field)) continue;
      essentials.push(field);
    }
  }
  const results = new Map();
  function offer(kind, actors, keys, variant) {
    const fixed = new Map(hard);
    if (variant != null) fixed.set('争票', variant);
    const includeProbe = baseline && kind === 'appeal' && approved.outreach?.inquiry?.kind === 'switch' &&
      ctx.pending.includes(ctx.target) && approved.fields.追问;
    const plan = subset(approved, [...essentials, ...keys, ...(includeProbe ? ['追问'] : [])], fixed);
    if (baseline) {
      plan.priority = [...new Set([...baseline.priority, ...keys])].filter(k => plan.fields[k]);
    }
    const { text, delivery } = deliver(plan, limit);
    const delivered = new Set(delivery.selected.map(s => s.field));
    if (!delivered.has(current(approved)) || keys.some(k => !delivered.has(k)) || retained.some(k => !delivered.has(k)) ||
        [...hard.keys()].some(k => !delivered.has(k))) return;
    const answers = coverage(plan, delivery.selected);
    const admissible = protectedAnswers.every(a => answers.some(b => same(a, b)));
    const covered = answers.filter(a => !a.withheld).map(a => ({ id: a.id, actor: a.actor, topic: a.topic }));
    const evidence = delivered.has('判断依据') && ctx.provenance.length > 0;
    // 排版后相同的文案只能形成一个行动。合答对象取真正送达的答案，
    // 不能只取生成该候选时恰好遍历到的那一席。
    const answered = ctx.listeners.filter(l => available(l) && covered.some(a => a.actor === l.actor)).map(l => l.actor);
    if (kind === 'clarify' || kind === 'generic' && answered.length) {
      kind = 'clarify';
      actors = answered;
    }
    const previous = results.get(text);
    if (previous && (previous.admissible || !admissible)) return;
    results.set(text, { kind, actor: actors[0] ?? null, actors, text, delivery, plan, admissible, covered, evidence });
  }
  offer('generic', [], []);
  const reason = approved.fields.判断依据 ? ['判断依据'] : [];
  const replies = [...new Set(protectedAnswers.map(a => a.field))];
  const basis = [...new Set([...replies, ...reason])];
  if (approved.fields.改票条件) basis.push('改票条件');
  const defense = ctx.listeners.filter(l => available(l) && (l.pressure || l.challenge || l.history?.target === ctx.self));
  const challenged = defense.filter(l => l.actor !== ctx.target &&
    approved.challenges?.some(c => c.actor === l.actor)).map(l => l.actor);
  if (challenged.length && approved.fields.回应质疑) offer('defend', challenged, ['回应质疑', ...replies]);
  for (const l of ctx.listeners.filter(available)) {
    const fields = protectedAnswers.filter(a => a.actor === l.actor && !a.withheld).map(a => a.field);
    if (fields.length) offer('clarify', [l.actor], [...new Set([...fields, ...replies, ...reason])]);
  }
  const inquiry = approved.outreach?.inquiry;
  if (ctx.pending.includes(inquiry?.actor) && inquiry.target === ctx.target &&
      approved.fields.追问 && !approved.continuity?.suppressProbe) {
    offer('question', [inquiry.actor], ['追问', ...basis]);
  }
  if (!ctx.subject || !approved.fields.争票) return results.values();
  const audience = approved.outreach?.selection?.actors ?? list(approved.outreach?.audience);
  const eligible = s => s !== ctx.target && ctx.listeners.some(l => available(l) && l.actor === s);
  for (const [variant] of list(approved.fields.争票).entries()) {
    const extra = approved.directed?.find(d => d.variant === variant);
    const actors = extra ? [extra.actor] : audience;
    if (!actors.length || !actors.every(eligible)) continue;
    const keys = ['争票', ...basis];
    offer('appeal', actors, keys, variant);
    if (keys.includes('改票条件')) offer('appeal', actors, keys.filter(k => k !== '改票条件'), variant);
  }
  return results.values();
}

// 反应参数是可替换的压力测试假设。没有后续发言权仍可能改票，
// 只有顺位核实且尚待发言的听众可以继续向下一席传递理由。
function response(candidate, ctx, { receptivity, rebuttal }) {
  const { kind, actors, actor, evidence, covered } = candidate;
  const { target, pending, self, listeners, knownOrder } = ctx;
  const questioned = kind === 'question';
  const position = pending.indexOf(actor), rival = pending.indexOf(target);
  const canCounter = knownOrder ? rival >= 0 : null;
  const voter = l => l.actor !== target && available(l);
  const follower = position < 0 ? undefined : pending.slice(position + 1)
    .map(s => listeners.find(l => l.actor === s)).find(l => l && voter(l) && !actors.includes(l.actor));
  const informed = l => l.concerns.some(c => covered.some(a => a.actor === l.actor &&
    c.id === a.id && c.topics.includes(a.topic)));
  // 对方末位答复时，先说过的听众仍可听完改票，但不再替他传播。
  const interested = listeners.find(l => voter(l) && (informed(l) || l.involved));
  const primary = questioned && actor === target ? follower ?? interested : listeners.find(l => l.actor === actor);
  const direct = questioned ? primary && voter(primary) ? [primary.actor] : [] :
    actors.filter(s => listeners.some(l => l.actor === s && voter(l)));
  const responses = [];
  for (const listener of listeners.filter(voter)) {
    const answers = informed(listener);
    const addressed = direct.includes(listener.actor);
    if (!answers && !addressed) continue;
    // 同一席只生成一项行动。既被回答又被争取，以明确请求为方向；
    // 合答中的其他席只模拟撤下投本席的票，不自动跟投。
    const action = addressed ? kind : 'clarify';
    const interest = +answers * .26 + +(listener.involved && evidence) * .15;
    const openness = { announced: .4, conditional: .95, tentative: .85, abstain: .45,
      open: 1, withdrawn: .9, unknown: .7, mentioned: .55 }[listener.state] ?? .6;
    const base = { defend: .12, clarify: .20, appeal: .20, question: .15 }[action];
    const respond = base + interest + (evidence ? .18 : 0);
    const heardAt = pending.indexOf(listener.actor);
    const challenging = rival < 0 ? knownOrder ? 0 : .5 : heardAt < 0 || rival > heardAt ? 1 : .45;
    const push = (evidence || answers ? .05 : .24) + challenging * (action === 'question' ? .16 : .28);
    const counter = Math.min(.95, rebuttal * push);
    const accept = Math.min(1, receptivity * openness * respond) * (1 - counter);
    responses.push({ actor: listener.actor, action, accept, counter, answers,
      destination: action === 'appeal' || action === 'question' ? target : null,
      rebuttalAfterAudience: canCounter === null || heardAt < 0 ? null : rival > heardAt,
      reply: listener.canReply, concern: answers ? 'question' : listener.involved ? 'prior-ballot' : 'unknown' });
  }
  // 多席已直接参与计票，不再额外加一张跟票。顶层保留主听众的边际值供复核，
  // 组合分支按 responses 的每席边际分别构造。
  const main = responses.find(r => r.actor === primary?.actor) ?? responses[0];
  const relay = responses.length === 1 && follower && main.actor !== follower.actor && evidence ? .35 : 0;
  return { accept: 0, counter: 0, destination: target, ...main, actors: direct, responses, relay,
    ...(relay && { follower: follower.actor }), canCounter };
}

function unchanged(approved, limit, reason) {
  const { actionType, self, target, required, fields, priority, dependsOn, answers } = approved;
  const plan = { actionType, self, target, required, fields, priority, dependsOn, answers };
  const delivered = deliver(plan, limit);
  return { plan, ...delivered, selected: { kind: 'original', actor: null, reason },
    listeners: [], candidates: [] };
}

export function compareSpeechActions(ctx, approved, limit, options = {}) {
  const { samples = 64, seed = 19, receptivity = 1, rebuttal = 1 } = options;
  if (![receptivity, rebuttal].every(x => Number.isFinite(x) && x >= 0 && x <= 5)) {
    throw new Error('无效的反应假设');
  }
  if (!ctx) return unchanged(approved, limit, 'unknown-contract');
  if (!ctx.subject) return unchanged(approved, limit, 'no-approved-direction');
  const { self, target, listeners, contract } = ctx;
  const { ownFollow = { attention: .35, lean: .75 }[approved.stance?.strength] ?? 1 } = options;
  const study = ballotStudy(contract, self, target, listeners, { samples, seed, ownFollow });
  const candidates = [];
  let best;
  for (const candidate of alternatives(approved, ctx, limit, options.baseline)) {
    const { plan, delivery, ...row } = candidate;
    const prediction = response(row, ctx, { receptivity, rebuttal });
    const score = study(prediction);
    const result = { ...row, prediction, ...score };
    candidates.push(result);
    if (row.admissible && (!best || score.gain > best.selected.gain + 1e-10)) {
      best = { selected: result, plan, delivery, text: row.text };
    }
  }
  if (!best) return unchanged(approved, limit, 'no-alternative');
  return { ...best, candidates, listeners, model: { samples, seed, ownFollow, receptivity, rebuttal, target } };
}
