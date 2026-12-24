import { isEight, isTwelve, seatsFor } from './board.mjs';
import { resolveBallot } from './consequences.mjs';
import { isExile } from './ballot-scope.mjs';

// 发言阶段还没有本席的投票契约。仅在已确认板型与票权后模拟下一次投票。
function windowFor(view, plan) {
  const { alive, pk, pkSeats, selfSeat } = view;
  if (view.counts && !isEight(view.counts) && !isTwelve(view.counts)) return;
  const seats = seatsFor(view.counts);
  const round = pk ? 2 : 1;
  if (plan.actionType !== 'DAY_SPEAK' || view.phase === 'night' || plan.self !== selfSeat ||
      !view.options?.some(o => o.actionType === 'DAY_SPEAK') ||
      !alive.includes(selfSeat) ||
      !alive.every(s => seats.includes(s)) || new Set(alive).size !== alive.length ||
      view.round != null && view.round !== round) return;
  if (pk && (!plan.defense || !pkSeats?.includes(selfSeat) || pkSeats.length < 2 ||
      !pkSeats.every(s => alive.includes(s)) || new Set(pkSeats).size !== pkSeats.length)) return;
  const targets = pk ? pkSeats : alive;
  const voters = pk ? alive.filter(s => !targets.includes(s)) : alive;
  return { round, targets, voters };
}

function listen(actor, view, plan, evidence, round) {
  const current = item => isExile(item) && item.day === view.day && item.actor === actor &&
    (item.round === round || round === 1 && item.round == null);
  const ballot = evidence.ballots.find(current);
  const first = view.pk && evidence.ballots.find(b => b.actor === actor && b.day === view.day && b.round === 1);
  const listener = { actor, asked: plan.questions?.some(q => q.actor === actor) ?? false,
    ...(first && { first: { target: first.target, eventIndex: first.eventIndex } }) };
  if (ballot) return { ...listener, state: 'cast', target: ballot.target, eventIndex: ballot.eventIndex };
  const personal = evidence.statements.filter(s => current(s) && s.speaker === actor && s.mode !== 'reported');
  // 直接质疑和表态投本席可同时存在，只有后者能参与票数假设。
  const challenge = evidence.signals.find(s => s.actor === actor && s.target === view.selfSeat &&
    ['suspect', 'checkWolf'].includes(s.kind) && personal.some(p => p.eventIndex === s.eventIndex &&
      p.mode === 'direct' && p.kind === s.kind && p.target === s.target));
  if (challenge) listener.challenge = { kind: challenge.kind, eventIndex: challenge.eventIndex };
  const mentions = personal.filter(s => s.kind === 'vote' || s.scope === 'vote');
  const recent = mentions.at(-1);
  const firm = evidence.announced[actor];
  const lean = evidence.tentative[actor];
  const position = mentions.findLast(s => s.kind === 'vote' && (s.mode === 'direct' && s.target === firm ||
    s.tentative && s.target === lean));
  const conditional = recent?.mode === 'conditional' && recent.kind === 'vote' && recent.target;
  if (conditional || position) {
    const { target, eventIndex } = conditional ? recent : position;
    const state = conditional ? 'conditional' : position.tentative ? 'tentative' : 'announced';
    return { ...listener, state, target, eventIndex };
  }
  if (recent?.scope === 'vote' && recent.mode === 'direct') {
    const prior = mentions.slice(0, -1).some(s => s.kind === 'vote' && (s.mode === 'direct' || s.tentative));
    return { ...listener, state: recent.kind === 'abstain' ? 'abstain' : prior ? 'withdrawn' : 'open',
      eventIndex: recent.eventIndex };
  }
  return { ...listener, state: 'unknown', spoke: evidence.events.some(e => e.type === 'speech' && !e.sheriff && !e.lastWord &&
    e.day === view.day && e.seat === actor && (e.round === round || round === 1 && e.round == null)) };
}

// 实投固定。公开定向和首投延续仅是假设；条件票、倾向和无表态者仍可投向任何一方。
function assumptions(view, plan, listeners, targets, sources) {
  const cast = {}, assumed = {};
  for (const { actor, state, target, first } of listeners) {
    if (state === 'cast') cast[actor] = target;
    else {
      const direction = state === 'announced' ? target : state === 'unknown' ? first?.target : null;
      if (targets.includes(direction) && sources.prediction?.(actor) === direction) assumed[actor] = direction;
    }
  }
  // 只模拟本席也按当前方向行动的分支，不据此创建承诺。
  if (!view.pk) assumed[view.selfSeat] = plan.target;
  return { cast, assumed };
}

// 找一组其他人投法完全相同、只改变听众一票的对照，结果仅表示有这种机会。
// 未定票先尝试集中给主张目标或其竞争者，找到见证即停，不用分支数估算概率。
function opportunity(view, window, listener, target, { cast, assumed }) {
  const { voters, targets } = window;
  const { actor } = listener;
  const ballots = { ...cast, ...assumed };
  delete ballots[actor];
  const unknown = voters.filter(s => s !== actor && !Object.hasOwn(ballots, s));
  const simulate = choice => resolveBallot({ alive: view.alive, targets, pk: view.pk,
    counts: view.counts, sheriffSeat: view.sheriffSeat,
    ballots: { ...ballots, [actor]: choice } });
  const alternative = assumed[actor] ?? listener.target;
  const rivals = targets.includes(alternative) && alternative !== target ? [alternative] :
    targets.filter(s => s !== target && s !== actor);
  for (const rival of rivals) {
    for (let n = 0; n <= unknown.length; n++) {
      unknown.forEach((s, i) => { ballots[s] = i < n ? target : rival; });
      const after = simulate(target);
      if (!after.leaders.includes(target)) continue;
      const before = simulate(rival);
      if (before.exile === target || before.leaders.includes(target) && after.exile !== target) continue;
      return { rival, otherVotes: ballots, before, after };
    }
  }
}

function priority({ state, target, first, asked, challenge }, self) {
  if (state === 'conditional') return 0;
  if (state === 'open' || state === 'withdrawn' || state === 'tentative') return 1;
  if (first?.target === self || asked || challenge) return 2;
  if (target === self) return 3;
  return state === 'unknown' && !first ? 4 : 5;
}

function request(view, plan, listener, voters, listeners) {
  const { actor, first } = listener;
  const { target } = plan;
  if (view.pk) {
    const prior = first?.target === view.selfSeat ? '首投你投了我，' : '';
    return [`${actor}号，${prior}请对照自辩再考虑复投${target}号。`,
      `${actor}号，请考虑复投${target}号。`];
  }
  if (plan.stance.strength === 'pledge') {
    const short = `${actor}号，请一起投${target}号。`;
    // 只引用同轮仍有效的本人公开表态。即使多票合流能过半，也要保留每一票的条件。
    const supporters = listeners.filter(l => l.state === 'announced' && l.target === target && l.actor !== target);
    const majority = Math.floor(voters.length / 2) + 1;
    if (view.sheriffSeat == null && supporters.length >= majority - 2) {
      const others = supporters.slice(0, majority - 2).map(l => `${l.actor}号`).join('、');
      const group = others ? `你我和${others}` : '咱俩';
      return [`${short}若${group}都投${target}号，${voters.length}票里就占${majority}票。`, short];
    }
    return [`${actor}号，若你认可我的判断，请一起投${target}号。`, short];
  }
  const basis = { switch: `核对${target}号的表态和实投`, rival: '比较两人的身份说法',
    accused: `核对针对${target}号的查杀`, conflict: '核对两份相反的报验' }[plan.point?.kind];
  return basis ? [`${actor}号，请先${basis}，再考虑投${target}号。`] :
    [`${actor}号，若你也有同样的疑点，请考虑投${target}号。`];
}

function inquiryFor(view, plan, evidence, round, focus) {
  const { speaking, selfSeat, day } = view;
  if (speaking?.complete !== true || speaking.pending?.[0] !== selfSeat ||
      new Set(speaking.pending).size !== speaking.pending.length ||
      speaking.day != null && speaking.day !== day || speaking.round != null && speaking.round !== round ||
      plan.continuity?.suppressProbe || plan.stance?.strength === 'pledge') return;
  const pending = speaking.pending.slice(1).filter(actor => actor !== selfSeat && view.alive.includes(actor) &&
    !speaking.spoken?.includes(actor) && (!view.pk || view.pkSeats.includes(actor)) &&
    !evidence.events.some(e => e.type === 'speech' && !e.sheriff && e.day === day && e.seat === actor &&
      !e.lastWord && (e.round === round || e.round == null)));
  const seen = inquiry => plan.continuity?.inquiries?.some(p =>
    ['actor', 'kind', 'target', 'day', 'round'].every(k => p[k] === inquiry[k]));
  const { target, point } = plan;
  if (focus && point?.kind === 'switch' && pending.includes(target)) {
    const ballot = evidence.ballots.find(b => b.actor === target && b.eventIndex === point.eventIndex &&
      b.promised && b.promised !== b.target && b.promised === point.from && b.target === point.to &&
      [1, 2].includes(b.round) && b.day === point.day);
    if (ballot) {
      const inquiry = { actor: target, kind: 'switch', target, day: ballot.day, round: ballot.round,
        eventIndex: ballot.eventIndex, from: ballot.promised, to: ballot.target };
      const when = `第${ballot.day}天${ballot.round === 1 ? '首投' : '复投'}`;
      const actual = ballot.target ? `改投${ballot.target}号` : '弃票';
      if (!seen(inquiry)) return { inquiry, probe: [
        `${target}号，${when}你说投${ballot.promised}号，后来为什么${actual}？当时有新信息吗？`,
        `${target}号，${when}说投${ballot.promised}号，为什么${actual}？`] };
    }
  }
  for (const actor of pending) {
    if (focus && actor === target) continue;
    const inquiry = { actor, kind: focus ? 'comparison' : 'suspicion', target: focus ? target : null };
    if (seen(inquiry)) continue;
    const ask = focus ? `你怎么看${target}号` : '你最怀疑谁';
    return { inquiry, probe: [`${actor}号，${ask}？哪条信息让你这么判断？`, `${actor}号，${ask}？依据呢？`] };
  }
}

export function appealFor(view, plan, evidence, sources = {}) {
  const window = windowFor(view, plan);
  if (!window || !evidence.ballots || !evidence.statements) return {};
  const { round, targets, voters } = window;
  // 本轮若已经有不合契约的票，不能靠模拟补齐或省略。
  if (evidence.ballots.some(b => b.day === view.day && b.round === round &&
      (!voters.includes(b.actor) || b.actor === view.selfSeat || b.target !== null && !targets.includes(b.target)))) {
    return { skipped: 'ballot-conflict' };
  }
  const listeners = voters.filter(s => s !== view.selfSeat).map(actor => {
    const item = listen(actor, view, plan, evidence, round);
    if (item.target === view.selfSeat && item.state !== 'cast') item.pressure = item.state;
    return item;
  });
  const result = { listeners };
  const { target, stance } = plan;
  const eligible = targets.includes(target) && target !== view.selfSeat &&
    (view.pk || (stance?.topicSeat === undefined || stance.topicSeat === target) &&
      (stance?.strength !== 'pledge' || stance.pledge === undefined || stance.pledge === target));
  const focus = eligible && (view.pk || ['attention', 'lean', 'pledge'].includes(stance?.strength));
  Object.assign(result, inquiryFor(view, plan, evidence, round, focus));
  if (!eligible || !view.pk && !['lean', 'pledge'].includes(stance?.strength)) return result;
  if (isTwelve(view.counts) && view.sheriffSeat !== null && !view.alive.includes(view.sheriffSeat)) return result;
  const scenario = assumptions(view, plan, listeners, targets, sources);
  result.scenario = scenario;
  const candidates = listeners.filter(l => l.actor !== target && l.state !== 'cast' &&
    !(l.state === 'announced' && l.target === target) &&
    !(l.state === 'unknown' && l.first?.target === target));
  for (const listener of candidates) {
    const swing = opportunity(view, window, listener, target, scenario);
    if (swing) listener.opportunity = swing;
  }
  result.candidates = candidates.map(l => l.actor);
  const rank = listener => priority(listener, view.selfSeat);
  const best = candidates.filter(l => l.opportunity).sort((a, b) => rank(a) - rank(b) || a.actor - b.actor)[0];
  if (best) {
    result.audience = best.actor;
    result.appeal = request(view, plan, best, voters, listeners);
  }
  return result;
}
