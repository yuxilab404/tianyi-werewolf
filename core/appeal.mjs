import { isEight, isTwelve, seatsFor } from './board.mjs';
import { chooseAppeal } from './appeal-outcome.mjs';
import { isExile } from './ballot-scope.mjs';
import { witnesses } from './appeal-action.mjs';
import { defenseAppeal } from './defense-appeal.mjs';
import { comparisonBallots } from './stance-evidence.mjs';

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
  if (pk && (!plan.defense || !pkSeats?.includes(selfSeat) || pkSeats.length < 2 || pkSeats.length >= alive.length ||
      !pkSeats.every(s => alive.includes(s)) || new Set(pkSeats).size !== pkSeats.length)) return;
  const voting = view.options.some(o => ['DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(o.actionType));
  const declared = view.options.filter(o => o.actionType === 'DAY_VOTE').flatMap(o => o.targets);
  const targets = pk ? pkSeats : voting ? declared : alive;
  if (voting && (pk || !targets.every(s => alive.includes(s)) || new Set(targets).size !== targets.length)) return;
  const voters = pk ? alive.filter(s => !targets.includes(s)) : alive;
  const abstain = !voting || view.options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  return { round, targets, voters, abstain };
}

const inRound = (item, day, round) => isExile(item) && item.day === day && (item.round ?? 1) === round;

function listen(actor, view, plan, evidence, round) {
  const current = item => inRound(item, view.day, round) && item.actor === actor;
  const ballot = evidence.ballots.find(current);
  const first = view.pk && evidence.ballots.find(b => isExile(b) && b.actor === actor && b.day === view.day && b.round === 1);
  const listener = { actor, asked: plan.questions?.some(q => q.actor === actor) ?? false,
    ...(first && { first: { target: first.target, eventIndex: first.eventIndex } }) };
  if (ballot) return { ...listener, state: 'cast', target: ballot.target, eventIndex: ballot.eventIndex };
  const mention = evidence.voteMentions?.[actor];
  if (mention) return { ...listener, state: 'mentioned', ...mention };
  const personal = evidence.statements.filter(s => current(s) && s.speaker === actor && s.mode !== 'reported');
  // 直接质疑和表态投本席可同时存在，只有后者能参与票数假设。
  const challenge = evidence.signals.find(s => s.actor === actor && s.target === view.selfSeat &&
    ['suspect', 'checkWolf'].includes(s.kind) && personal.some(p => p.eventIndex === s.eventIndex &&
      p.mode === 'direct' && p.kind === s.kind && p.target === s.target));
  if (challenge) listener.challenge = { kind: challenge.kind, eventIndex: challenge.eventIndex };
  const mentions = personal.filter(s => s.kind === 'vote' || s.scope === 'vote');
  const recent = mentions.at(-1);
  if (recent?.kind === 'invalidate') {
    return { ...listener, state: 'unknown', spoke: true, unverifiedAt: recent.eventIndex };
  }
  const explicit = mentions.findLast(s => s.tentative || (s.mode === 'direct' && !(s.kind === 'withdraw' && s.target)));
  if (explicit?.kind === 'abstain') return { ...listener, state: 'abstain', target: null, eventIndex: explicit.eventIndex };
  const firm = evidence.announced[actor];
  const lean = evidence.tentative[actor];
  const position = mentions.findLast(s => s.kind === 'vote' && (s.mode === 'direct' && s.target === firm ||
    s.tentative && s.target === lean));
  // 条件句不能覆盖仍然有效的本人承诺，也不能单独建立承诺。
  const conditional = recent?.mode === 'conditional' && recent.kind === 'vote' && recent.target &&
    position?.mode !== 'direct';
  if (conditional || position) {
    const { target, eventIndex } = conditional ? recent : position;
    const state = conditional ? 'conditional' : position.tentative ? 'tentative' : 'announced';
    return { ...listener, state, target, eventIndex };
  }
  const revoked = evidence.voteRevisions?.[actor];
  if (Number.isInteger(revoked) && evidence.events.some((e, i) => (evidence.eventIndices?.[i] ?? i) === revoked &&
      e.day === view.day && (e.round ?? 1) === round) && !(recent?.eventIndex > revoked)) {
    return { ...listener, state: 'withdrawn', eventIndex: revoked };
  }
  if (recent?.kind === 'vote' && recent.mode === 'denied' && first && recent.target === first.target) {
    return { ...listener, state: 'withdrawn', eventIndex: recent.eventIndex };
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
function assumptions(view, plan, listeners, { targets, abstain }, sources, missed) {
  const cast = {}, assumed = {};
  for (const { actor, state, target, first, unverifiedAt } of listeners) {
    if (state === 'cast') cast[actor] = target;
    else if (state === 'abstain' && abstain) assumed[actor] = null;
    else {
      const direction = state === 'announced' ? target : state === 'unknown' && unverifiedAt == null ? first?.target : null;
      if (targets.includes(direction) && sources.prediction?.(actor) === direction) assumed[actor] = direction;
    }
  }
  // 只模拟本席也按当前方向行动的分支，不据此创建承诺。
  if (!view.pk) assumed[view.selfSeat] = plan.target;
  return { cast, assumed, ...(missed.length && { missed }) };
}

function priority({ state, target, first, asked, challenge }, self) {
  if (state === 'conditional') return 0;
  if (state === 'open' || state === 'withdrawn' || state === 'tentative') return 1;
  if (first?.target === self || asked || challenge) return 2;
  if (target === self) return 3;
  return state === 'unknown' && !first ? 4 : 5;
}

// 只引用可复算的差异。未知票有多种投法，不能把其中一组假设说成当前票数。
function possibleChange({ before, target }) {
  return before.kind === 'pk' && before.leaders.includes(target)
    ? '你这票可能打破平局。'
    : `票一分散，${target}号就可能留下。`;
}

function request(view, plan, selection, voters, listeners) {
  const { actors, otherVotes } = selection;
  const listener = listeners.find(l => l.actor === actors[0]);
  const { actor, first } = listener;
  const { target } = plan;
  if (actors.length > 1) {
    const group = actors.map(s => `${s}号`).join('、');
    if (listener.sharedBallot) {
      return [`${group}，你们当时也投了${plan.stance.exile.seat}号。若${target}号的理由站不住，请一起考虑投${target}号。`];
    }
    const vote = view.pk ? '复投' : '投';
    const short = `${group}，请一起考虑${vote}${target}号。`;
    const continued = view.pk && listeners.length === voters.length && listeners.every(l =>
      l.state === 'unknown' && l.first?.target === (selection.from[l.actor] ?? otherVotes[l.actor]));
    return continued ? [`${group}，若其他人都延续首投方向，你们一起复投${target}号，${target}号就能单独领先。`, short] : [short];
  }
  if (view.pk) {
    const prior = first?.target === view.selfSeat ? '首投你投了我，' : '';
    return [`${actor}号，${prior}请对照自辩再考虑复投${target}号。`,
      `${actor}号，请考虑复投${target}号。`];
  }
  if (plan.stance.strength === 'pledge') {
    const short = `${actor}号，请一起投${target}号。`;
    if (actor === view.sheriffSeat) {
      return [`${actor}号警长，若你认可我的判断，请把这1.5票投给${target}号。`, short];
    }
    // 只引用同轮仍有效的本人公开表态。即使多票合流能过半，也要保留每一票的条件。
    const supporters = listeners.filter(l => l.state === 'announced' && l.target === target && l.actor !== target);
    const majority = Math.floor(voters.length / 2) + 1;
    if (view.sheriffSeat == null && listeners.length === voters.length - 1 && supporters.length >= majority - 2) {
      const others = supporters.slice(0, majority - 2).map(l => `${l.actor}号`).join('、');
      const group = others ? `你我和${others}` : '咱俩';
      return [`${short}若${group}都投${target}号，${voters.length}票里就占${majority}票。`, short];
    }
    return [`${actor}号，若你认可我的判断，请一起投${target}号。`, short];
  }
  if (listener.sharedBallot) {
    const peer = `${actor}号，你当时也投了${plan.stance.exile.seat}号。`;
    const ask = `若${target}号的理由站不住，请考虑投${target}号。`;
    return [peer + ask + possibleChange(selection), peer + ask];
  }
  const basis = { switch: `核对${target}号的表态和实投`, rival: '比较两人的身份说法',
    accused: `核对针对${target}号的查杀`, conflict: '核对两份相反的报验' }[plan.point?.kind];
  const ask = basis ? `${actor}号，请先${basis}，再考虑投${target}号。` :
    `${actor}号，若你也有同样的疑点，请考虑投${target}号。`;
  return [ask + possibleChange(selection), ask];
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

export function appealFor(view, plan, evidence, sources = {}, allowTie = false) {
  const window = windowFor(view, plan);
  if (!window || !evidence.ballots || !evidence.statements) return {};
  const { round, targets, voters } = window;
  // 本轮若已经有不合契约的票，不能靠模拟补齐或省略。
  const missed = evidence.events.filter(e => e.type === 'missedVote' && inRound(e, view.day, round)).map(e => e.seat);
  const current = evidence.ballots.filter(b => inRound(b, view.day, round));
  if (new Set(missed).size !== missed.length || missed.some(s => s === view.selfSeat || !voters.includes(s)) ||
      new Set(current.map(b => b.actor)).size !== current.length || current.some(b =>
        (!voters.includes(b.actor) || b.actor === view.selfSeat || missed.includes(b.actor) ||
          !(b.target === null && window.abstain) && !targets.includes(b.target)))) {
    return { skipped: 'ballot-conflict' };
  }
  const listeners = voters.filter(s => s !== view.selfSeat && !missed.includes(s)).map(actor => {
    const item = listen(actor, view, plan, evidence, round);
    if (item.target === view.selfSeat && !['cast', 'mentioned'].includes(item.state)) item.pressure = item.state;
    return item;
  });
  const result = { listeners };
  const { target, stance } = plan;
  const eligible = targets.includes(target) && target !== view.selfSeat &&
    (view.pk || (stance?.topicSeat === undefined || stance.topicSeat === target) &&
      (stance?.strength !== 'pledge' || stance.pledge === undefined || stance.pledge === target));
  const focus = eligible && (view.pk || ['attention', 'lean', 'pledge'].includes(stance?.strength));
  Object.assign(result, inquiryFor(view, plan, evidence, round, focus));
  // 有同轮实投可复核、身份判断与行动方向一致，才考虑请人一起核对这一票。
  const review = !view.pk && stance?.strength === 'attention' && stance.exile &&
    stance.suspicion === target && stance.comparison?.close === false && stance.drivers.includes('estimate') &&
    !evidence.signals.some(s => s.kind === 'checkGood' && s.target === target);
  if (!eligible || !view.pk && !review && !['lean', 'pledge'].includes(stance?.strength)) return result;
  if (targets.length < 2 || (isTwelve(view.counts)
    ? view.sheriffSeat !== null && !view.alive.includes(view.sheriffSeat) : view.sheriffSeat != null)) return result;
  const scenario = assumptions(view, plan, listeners, window, sources, missed);
  result.scenario = scenario;
  if (review) {
    const defense = defenseAppeal(view, plan, evidence, window, scenario, listeners, sources, allowTie);
    if (defense) {
      const { selection, ...pressure } = defense;
      const audience = selection.actors[0];
      const allies = pressure.hold.map(s => s + '号').join('、');
      const group = allies ? allies + '、' + audience + '号' : audience + '号';
      const appeal = [`${group}，若${target}号的理由站不住，请和我集中投${target}号。`,
        `${group}，请一起考虑投${target}号。`, `${audience}号，请考虑投${target}号。`];
      return { ...result, pressure, selection, audience, appeal };
    }
  }
  const involved = view.pk || stance.strength === 'pledge' ? [] : witnesses(plan);
  const priorVotes = review ? comparisonBallots(evidence) : [];
  const candidates = listeners.filter(l => {
    if (l.actor === target || involved.includes(l.actor) || l.state === 'cast' || evidence.announced[l.actor] === target ||
        l.state === 'unknown' && l.unverifiedAt == null && l.first?.target === target) return false;
    if (!review) return true;
    const { day, round, seat } = stance.exile;
    const prior = priorVotes.find(b => b.actor === l.actor &&
      b.day === day && b.round === round && b.target === seat);
    if (!prior || l.target === target || sources.prediction?.(l.actor) === target) return false;
    l.sharedBallot = { eventIndex: prior.eventIndex };
    return true;
  });
  result.candidates = candidates.map(l => l.actor);
  const rank = listener => priority(listener, view.selfSeat);
  candidates.sort((a, b) => rank(a) - rank(b) || a.actor - b.actor);
  Object.assign(result, chooseAppeal(view, window, target, scenario, candidates));
  if (result.selection) {
    result.audience = result.selection.actors[0];
    result.appeal = request(view, plan, result.selection, voters, listeners);
  }
  return result;
}
