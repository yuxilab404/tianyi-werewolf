import { boardSize, isEight, isTwelve, seatsFor, isSeatNumber } from './board.mjs';
import { ballotRecord, reviewBallots } from './ballot-reasons.mjs';
import { resolveBallot } from './consequences.mjs';
import { reasonText } from './commitments.mjs';
import { revises } from './citations.mjs';
import { historyTopic, isExile } from './ballot-scope.mjs';
import { exileAnchor } from './language.mjs';
import { speechTokens } from './seat-text.mjs';

const roundName = round => round === 1 ? '首投' : '复投';
const cast = target => target === null ? '弃票' : `投了${target}号`;

// prior 已由适配器按更正链筛过。跨任务重新定位实际公开文本，不沿用旧视图下标。
function publicTurns(view, evidence) {
  const turns = [];
  for (const [index, row] of (view.prior ?? []).entries()) {
    if (row.action.actionType !== 'DAY_SPEAK' || !row.action.speech) continue;
    const plan = row.audit?.plan;
    if (!plan) continue;
    const round = row.round ?? (plan.defense ? 2 : 1);
    const at = evidence.events.findIndex(e => e.type === 'speech' && !e.sheriff && !e.lastWord &&
      e.day === row.day && e.round === round && e.seat === view.selfSeat && e.text === row.action.speech);
    if (at < 0) continue;
    const selection = row.audit.delivery?.speech?.selected;
    const delivered = key => {
      const options = [plan.fields?.[key]].flat();
      const variant = selection?.find(item => item.field === key)?.variant;
      return (selection ? [options[variant]] : options).find(text => typeof text === 'string' && text &&
        row.action.speech.includes(text));
    };
    turns.push({ index, plan, day: row.day, round, eventIndex: evidence.eventIndices[at], delivered });
  }
  return turns;
}

function checkPledges(view, turns, ballots, evidence) {
  const checks = [];
  const size = boardSize(view.counts);
  for (const turn of turns) {
    const { plan, day, round, eventIndex } = turn;
    const rendered = turn.delivered('行动计划');
    if (!plan.committed || plan.probe || plan.defense || !rendered || !isSeatNumber(plan.target, size)) continue;
    const record = view.prior[turn.index];
    // 即使旧计划带有承诺标记，实发原文中的竞选票也不能拿来核对放逐实投。
    const text = record.action.speech;
    const accepts = exileAnchor({ text }, size);
    if (accepts) {
      const label = '【行动计划】';
      const tagged = text.indexOf(label + rendered);
      const offset = tagged < 0 ? text.indexOf(rendered) : tagged + label.length;
      if (!speechTokens(rendered, size).some(t => t.target === plan.target &&
          accepts(t.target, [offset + t.start, offset + t.end]))) continue;
    }
    const ballot = ballots.find(b => b.day === day && b.round === round && b.eventIndex > eventIndex);
    const check = { day, round, from: plan.target, promiseEventIndex: eventIndex, status: 'unverified' };
    checks.push(check);
    if (turn.delivered('改票条件')) check.conditionDelivered = true;
    if (!ballot) continue;
    // 本席自己的行动栏由实际交付和公开原文共同确认，不依赖外部语义模型再认一次。
    // 旧版没有交付审计时，只接受完整的独立短句或已由公开证据印证的承诺。
    const confirmed = ballot.promised === plan.target && ballot.promiseEventIndex === eventIndex;
    const exact = record.audit.delivery?.speech?.verified ||
      record.action.speech === rendered || record.action.speech.includes('【行动计划】' + rendered);
    const superseded = evidence.events.some((e, i) => e.type === 'speech' && !e.sheriff && e.seat === view.selfSeat &&
      e.day === day && e.round === round && evidence.eventIndices[i] > eventIndex &&
      evidence.eventIndices[i] < ballot.eventIndex);
    if (superseded || !confirmed && !exact) continue;
    Object.assign(check, { to: ballot.target, eventIndex: ballot.eventIndex });
    if (ballot.target === plan.target) {
      check.status = 'fulfilled';
      continue;
    }
    const recordOfVote = ballotRecord(view, ballot);
    const change = recordOfVote?.audit?.change;
    if (recordOfVote?.index > turn.index && change && !change.wasProbe &&
        change.from === check.from && change.to === check.to) {
      check.voteIndex = recordOfVote.index;
      check.reason = change.reason;
    }
    const matches = c => c?.day === day && c.round === round && c.from === check.from && c.to === check.to;
    const explanation = turns.find(t => t.eventIndex > ballot.eventIndex && (
      matches(t.plan.correction) && t.plan.correction.basisApproved && t.delivered('改票说明') ||
      t.plan.continuity?.requests?.some(q => matches(q.correction) && q.correction.proof &&
        ['回应质疑', '票型核对'].some(key => t.delivered(key)?.includes(q.correction.proof)))));
    check.status = explanation ? 'explained' : 'changed';
    if (explanation) check.explanationEventIndex = explanation.eventIndex;
  }
  return checks;
}

function publicReason(view, plan, check, review) {
  if (check.voteIndex == null) return;
  const { change, alternatives } = view.prior[check.voteIndex].audit;
  const { from, to, day } = check;
  // 只有当前获准报验的两席才可带入合票理由。私下的投票理由不能原样引用。
  if (change.reason === 'another-check' && view.role === 'SEER' && plan.identity === 'SEER' && [from, to].every(seat =>
    plan.reports?.some(r => r.day <= day && r.seat === seat && r.wolf === true))) {
    if (review.support(plan, check)) return { text: '两席都是我的查杀，当时按票型选择合票。' };
    if (review.impact(plan, check)) return { driver: 'impact',
      text: '两席都是我的查杀。我比较了这票对出局的影响，不计这点我会投' + from + '号。' };
    // 合票项未改变排序时仍可能复算出同分取舍，保留投票记录本身能证明的原因。
    const choice = review.reason({ actor: view.selfSeat, day, round: check.round, target: to });
    if (choice) return choice;
    return { text: '两席都是我的查杀，具体为什么换人我说不准。', partial: true };
  }
  if (change.reason === 'candidate-removed' && alternatives?.some(a => a.target === to) &&
      !alternatives.some(a => a.target === from)) return { text: '当时' + reasonText(change, view.selfSeat) };
}

function correctionFor(view, plan, check, review) {
  const reason = publicReason(view, plan, check, review);
  if (reason && !reason.partial) check.basisApproved = true;
  const facts = `第${check.day}天我说投${check.from}号，${roundName(check.round)}实际${cast(check.to)}。`;
  return [facts + (reason?.text ?? '具体原因我暂时说不准。')];
}

// 从公开的首投和之前的出局记录还原当日票权。缺任一席的票就无法单凭计票确认候选。
function runoffFromVotes(view, evidence, day) {
  if (view.counts && !isEight(view.counts) && !isTwelve(view.counts)) return;
  const rows = evidence.ballots.filter(b => b.day === day && b.round === 1);
  if (!rows.length) return;
  const dead = evidence.events.filter((e, i) => evidence.eventIndices[i] < rows[0].eventIndex &&
    (e.type === 'death' && e.day <= day || e.type === 'rosterExit' &&
      (e.day < day || e.day === day && e.beforeVote === true)));
  const alive = seatsFor(view.counts).filter(seat => !dead.some(e => e.seat === seat));
  if (rows.length !== alive.length ||
      rows.some(b => !alive.includes(b.actor) || b.target !== null && !alive.includes(b.target))) return;
  const ballots = Object.fromEntries(rows.map(b => [b.actor, b.target]));
  // 旧轮的警徽只能从投票开始前的公开记录还原，不能反套当前持徽人。
  let sheriffSeat;
  if (isTwelve(view.counts)) {
    const badge = evidence.events.findLast((e, i) => evidence.eventIndices[i] < rows[0].eventIndex &&
      ['sheriffResult', 'sheriffBadge', 'sheriffOrder', 'sheriffHolder'].includes(e.type));
    sheriffSeat = badge?.type === 'sheriffBadge' ? badge.target : badge?.seat;
    if (sheriffSeat !== null && !alive.includes(sheriffSeat)) return;
  }
  const result = resolveBallot({ alive, counts: view.counts, sheriffSeat, targets: alive, ballots });
  if (result.kind !== 'pk' || !result.nextVoters.includes(view.selfSeat)) return;
  return { leaders: result.leaders, eventIndices: rows.map(b => b.eventIndex) };
}

// 候选变化可以解释为何不能再投原目标，不能证明当时为何看中了另一人。
function runoffReason(view, evidence, first, runoff, request) {
  if (!first || !runoff || !first.target || first.target === runoff.target) return;
  const tally = runoffFromVotes(view, evidence, first.day);
  if (tally && !tally.leaders.includes(first.target) &&
      (runoff.target === null || tally.leaders.includes(runoff.target))) {
    request.tally = tally;
    return `${first.target}号不在复投候选里。`;
  }
  const before = ballotRecord(view, first);
  const after = ballotRecord(view, runoff);
  if (!before || !after || before.index >= after.index) return;
  const options = after.audit?.alternatives;
  if (options?.some(a => a.target === runoff.target) && !options.some(a => a.target === first.target)) {
    return `${first.target}号不在复投候选里。`;
  }
}

// 官方的未投票结果不参与实投、承诺和票权计算，只用于回应当事人被问到的那一轮。
const missedReasons = new Map([['timeout', '超时'], ['circuit', '熔断'], ['error', '异常']]);
function voteRecords(view, evidence, source, election) {
  const records = [...source];
  for (const [index, e] of evidence.events.entries()) {
    if (e.type !== 'missedVote' || e.seat !== view.selfSeat || e.sheriff !== election ||
        ![1, 2].includes(e.round) || !missedReasons.has(e.outcome)) continue;
    const prior = records.find(b => b.day === e.day && b.round === e.round);
    if (prior && prior.missed !== e.outcome) throw new Error('同轮未投和投票记录冲突');
    if (!prior) records.push({ day: e.day, round: e.round, missed: e.outcome, eventIndex: evidence.eventIndices[index] });
  }
  return records.sort((a, b) => a.day - b.day || a.round - b.round);
}

// 只核对此前公开交付的普通发言倾向。试探、短稿降级、后续更正及本地稿缺回显时不引用。
function earlierLean(view, evidence, turns, ballot) {
  if (ballot.round !== 1) return;
  const rows = turns.filter(t => t.day === ballot.day && t.round === ballot.round && t.eventIndex < ballot.eventIndex);
  if (rows.length !== 1) return;
  const [turn] = rows;
  const { plan, index, eventIndex } = turn;
  const { audit, round } = view.prior[index];
  const from = plan.target;
  if (!isSeatNumber(from, boardSize(view.counts)) || from === view.selfSeat || plan.self !== view.selfSeat ||
      round !== 1 || !audit.delivery?.speech?.verified || audit.selected?.target !== from ||
      plan.actionType !== 'DAY_SPEAK' || plan.defense || !plan.probe || plan.committed ||
      !plan.lean || plan.degraded || plan.stance?.strength !== 'lean' || plan.stance.topicSeat !== from ||
      !turn.delivered('当前判断')) return;
  if (evidence.events.some((e, i) => !e.sheriff && !e.lastWord && e.seat === view.selfSeat &&
      e.day === ballot.day && e.round === ballot.round && ['speech', 'missedSpeech'].includes(e.type) &&
      evidence.eventIndices[i] !== eventIndex && evidence.eventIndices[i] < ballot.eventIndex)) return;
  const vote = ballotRecord(view, ballot);
  const change = vote?.audit?.change;
  if (!vote || vote.index <= index || !change?.wasProbe || change.from !== from ||
      change.to !== ballot.target || change.to === from) return;
  return from;
}

// 票向是公开事实，问题中的目标只是待核对的前提。实投和理由各自绑定到同一轮。
function explainHistory(view, evidence, request, ref, first, runoff, rows, checks, plan, review, turns) {
  if (request.ballot === 'sheriff' || request.missing.length || request.missedEventIndices || ref.ambiguous) return;
  const specified = Object.hasOwn(ref, 'target');
  if (ref.changed && first && runoff && ref.round !== 1) {
    if (specified && runoff.target !== ref.target) return;
    if (first.target === runoff.target) return { text: '两轮实投没有变化。' };
    const text = runoffReason(view, evidence, first, runoff, request);
    if (text && specified) {
      const next = review.reason(runoff);
      return next ? { ...next, text: text + next.text } : { text: text + '具体为什么选这一票，我说不准。' };
    }
    if (text) return { text, driver: 'candidate-removed' };
    return;
  }
  const asked = rows.filter(b => (!ref.round || b.round === ref.round) &&
    (!specified || b.target === ref.target));
  if (specified && !asked.length) return { text: '你提到的投法和记录不符。' };
  if (asked.length !== 1 || ref.both) return;
  const [ballot] = asked;
  const prefix = rows.length > 1 ? '说到' + roundName(ballot.round) + '，' : '';
  // 先定位被问的实投，再复用与这张票对应的公开解释。仅保留票向时不核销失约。
  const check = checks.find(c => c.day === ballot.day && c.round === ballot.round &&
    c.eventIndex === ballot.eventIndex && c.to === ballot.target && c.voteIndex != null);
  const reason = check && publicReason(view, plan, check, review);
  if (!reason) {
    if (ref.changed) {
      const kept = checks.find(c => c.eventIndex === ballot.eventIndex && c.status === 'fulfilled');
      if (kept) return { text: prefix + '我先前说的也是投' + kept.from + '号，这轮没有改票。' };
      const from = earlierLean(view, evidence, turns, ballot);
      if (!from) return;
      const why = review.reason(ballot);
      const fact = prefix + '我当时只是倾向' + from + '号，尚未定票。';
      return why ? { ...why, text: fact + why.text } : { text: fact + '投票理由我暂时说不准。' };
    }
    const why = review.reason(ballot);
    return why && { ...why, text: prefix + why.text };
  }
  const { from, to, day, round, voteIndex } = check;
  const proof = '先前说投' + from + '号。' + reason.text;
  request.correction = { day, round, from, to, ...(!reason.partial && { proof }) };
  const text = prefix + proof;
  if (reason.partial) return { text };
  // 候选缩小只解释放弃原目标。问到新票时还要独立复核选择依据。
  if (check.reason === 'candidate-removed' && (specified || !ref.changed)) {
    const next = review.reason(ballot);
    return next ? { ...next, text: text + next.text } : { text: text + '至于为什么选这一票，我说不准。' };
  }
  return { text, driver: reason.driver ?? check.reason, voteIndex };
}

function historyFor(view, plan, ballots, sheriffBallots, checks, evidence, review, turns) {
  const requests = [];
  const replies = new Map();
  for (const q of plan.questions ?? []) {
    if (!q.topics.includes('history') || !isSeatNumber(q.actor, boardSize(view.counts)) ||
        q.actor === view.selfSeat || q.addressees && !q.addressees.includes(view.selfSeat)) continue;
    const ref = q.timeRef ?? {};
    if (ref.unresolved) continue;
    const topic = historyTopic(view, evidence, ref);
    if (topic === 'unknown') {
      const text = '请说明要核对警长竞选票还是放逐票。';
      requests.push({ id: q.id, actor: q.actor, eventIndex: q.eventIndex, ballot: topic, day: ref.day,
        rounds: [], ballotEventIndices: [], missing: [] });
      if (!replies.has(text)) replies.set(text, { actors: new Set(), short: text });
      replies.get(text).actors.add(q.actor);
      continue;
    }
    const election = topic === 'sheriff';
    const source = voteRecords(view, evidence, election ? sheriffBallots : ballots, election);
    const day = ref.day ?? (ref.previous ? (view.round === 2 ? view.day : view.day - 1) :
      source.at(-1)?.day);
    const today = source.filter(b => b.day === day);
    const first = today.find(b => b.round === 1);
    const runoff = today.find(b => b.round === 2);
    const disputed = Object.hasOwn(ref, 'target') &&
      today.find(b => b.round === ref.round)?.target !== ref.target;
    const both = ref.both || first && runoff && (!ref.round || !election && (ref.changed || disputed));
    const rounds = both ? [1, 2] : [ref.round ?? today.at(-1)?.round ?? null];
    const wantsReason = q.topics.includes('basis') || ref.changed;
    const rows = rounds.map(round => today.find(b => b.round === round));
    const missing = rounds.filter((_, i) => !rows[i]);
    const selected = rows.filter(b => b && !b.missed);
    const missed = rows.filter(b => b?.missed);
    const request = { id: q.id, actor: q.actor, eventIndex: q.eventIndex, day: day ?? null, rounds,
      ...(missed.length && { missedEventIndices: missed.map(b => b.eventIndex) }),
      ...(election && { ballot: 'sheriff' }), ballotEventIndices: selected.map(b => b.eventIndex), missing };
    requests.push(request);
    const when = (day > 0 ? '第' + day + '天' : '本席') + (election ? '警长竞选' : isTwelve(view.counts) ? '放逐' : '');
    const facts = rows.map((b, index) => {
      const label = when + (rounds[index] ? roundName(rounds[index]) : '');
      if (!b) return label + '没有可核对的投票记录。';
      return label + (b.missed ? '系统记录我' + missedReasons.get(b.missed) + '未投票' : '我' + cast(b.target)) + '。';
    }).join('');
    const reply = wantsReason && explainHistory(view, evidence, request, ref, first, runoff, rows, checks, plan, review, turns);
    if (reply?.driver) {
      request.driver = reply.driver;
      if (reply.voteIndex != null) request.voteIndex = reply.voteIndex;
    }
    const reason = reply?.text ?? (wantsReason && selected.length && !missed.length && !missing.length
      ? '当时的理由我暂时说不准。' : '');
    const text = facts + reason;
    const compactFacts = missing.length || missed.length ? facts :
      when + '我' + selected.map(b => roundName(b.round) + (b.target ? b.target + '号' : '弃票')).join('、') + '。';
    if (!replies.has(text)) replies.set(text, { actors: new Set(), short: compactFacts + reason, compactFacts });
    replies.get(text).actors.add(q.actor);
  }
  if (!replies.size) return { requests };
  const history = [];
  // 每个版本从同一批核实过的项目组成。所有版本保留完整票型，只有带原理由的版本能回答依据。
  for (const mode of ['full', 'short', 'facts']) {
    if (mode === 'facts' && !requests.some(q => q.driver)) continue;
    const text = [...replies].map(([full, { actors, short, compactFacts }]) => {
      const label = mode === 'full' ? '回应' : '答';
      const body = mode === 'full' ? full : mode === 'short' ? short : compactFacts ?? full;
      return label + [...actors].join('号、') + '号，' + body;
    }).join('');
    if (mode !== 'facts') {
      for (const q of requests) if (q.driver) (q.basisVariants ??= []).push(history.length);
    }
    history.push(text);
  }
  if (requests.every(q => !q.ballot && q.day === null && !q.ballotEventIndices.length)) history.push('暂无实投可核对。');
  return { requests, history };
}

// 只跟进实际公开过的定向追问。普通发言里出现过对方席号，不等于已经问过。
function inquiryOf(turn) {
  if (!turn.delivered('追问')) return;
  const { outreach, point, target } = turn.plan;
  if (outreach?.inquiry) return outreach.inquiry;
  if (point?.kind === 'switch') {
    return { actor: target, target, kind: 'switch', day: point.day, round: point.round ?? 1,
      from: point.from, to: point.to };
  }
}

function reviewAnswer(view, turn, question, evidence) {
  const { actor, kind, target, day, round, from, to } = question;
  const check = { actor, kind, target, askedDay: turn.day, askedRound: turn.round, eventIndex: turn.eventIndex };
  if (kind === 'switch') Object.assign(check, { day, round, from, to });
  const at = evidence.events.findIndex((e, i) => evidence.eventIndices[i] > turn.eventIndex &&
    e.day === turn.day && e.round === turn.round && e.seat === actor && e.type === 'speech' && !e.sheriff && !e.lastWord);
  if (at < 0) {
    const open = turn.day === view.day && turn.round === view.round && view.alive.includes(actor);
    check.status = open ? 'pending' : 'no-opportunity';
    return check;
  }
  const eventIndex = evidence.eventIndices[at];
  check.replyEventIndex = eventIndex;
  const direct = evidence.statements.filter(s => s.eventIndex === eventIndex && s.actor === actor &&
    s.speaker === actor && s.mode === 'direct' && !s.tentative);
  const answer = direct.findLast(s => kind === 'suspicion' ? s.kind === 'suspect' :
    kind === 'comparison' ? s.target === target && ['trust', 'suspect'].includes(s.kind) :
      isExile(s) && s.kind === 'pastVote' && s.target === to);
  check.status = 'unresolved';
  if (!answer) return check;
  const text = evidence.events[at].text;
  // 只把明确给出的依据登记为答复，不把解释当作成立，也不代述原句。
  const hasBasis = direct.length === 1 &&
    /^[^。！？“”「」"'?]+[，,。](?:【判断依据】|因为|理由是|依据是)[^。！？“”「」"'?【】\s]+[。！]?$/.test(text);
  check.status = hasBasis ? 'answered' : 'partial';
  check.answer = { kind: answer.kind, target: answer.target };
  return check;
}

// 先前答应对照发言与投票时，只核对当日当轮可证的表态，不从履约推断阵营。
function checkBallots(view, plan, evidence, turns, result) {
  const promise = turns.findLast(t => t.day >= view.day - 1 &&
    t.delivered('行动计划') === '我会对照大家的发言和实际投票。');
  if (!promise) return;
  const rows = evidence.ballots.filter(b => b.actor !== view.selfSeat && b.promised &&
    b.day === promise.day && b.round === promise.round && b.eventIndex > promise.eventIndex);
  result.review = { promiseEventIndex: promise.eventIndex, ballotEventIndices: rows.map(b => b.eventIndex) };
  if (result.followup || turns.some(t => t.eventIndex > promise.eventIndex && t.delivered('跟进'))) return;
  const match = rows.find(b => b.actor === plan.target) ?? (rows.length === 1 ? rows[0] : undefined);
  if (!match || match.actor === plan.target && plan.point?.kind === 'switch') return;
  const when = `第${match.day}天${roundName(match.round)}`;
  const finding = match.promised === match.target ? `说投${match.promised}号，实际也投了这一票。` :
    `说投${match.promised}号，实际${cast(match.target)}，原因还得核对。`;
  result.followup = [`我对过${when}，${match.actor}号${finding}`];
}

function followupFor(view, plan, evidence, turns) {
  const inquiries = [];
  for (const turn of turns) {
    const question = inquiryOf(turn);
    if (question) inquiries.push(reviewAnswer(view, turn, question, evidence));
  }
  const suppressProbe = inquiries.some(q => q.kind === 'switch' && plan.point?.kind === 'switch' &&
    plan.target === q.actor && plan.point.day === q.day && (plan.point.round ?? 1) === q.round &&
    plan.point.from === q.from && plan.point.to === q.to);
  const result = { inquiries, suppressProbe };
  const last = inquiries.findLast(q => q.answer && q.askedDay >= view.day - 1 &&
    !turns.some(t => t.eventIndex > q.replyEventIndex && t.delivered('跟进')));
  if (!last) return result;
  const { actor, answer, replyEventIndex } = last;
  if (answer.kind === 'pastVote') {
    // 答复中自述的投法须与被问的票型一致；仍不能证明改票动机。
    const ballot = evidence.ballots.find(b => b.day === last.day && b.round === last.round && b.actor === actor);
    if (ballot?.target === answer.target && ballot.promised === last.from && ballot.eventIndex < last.eventIndex) {
      result.followup = [`${actor}号提到的投法和第${last.day}天${roundName(last.round)}相符，改票原因还得另核。`];
    }
  } else {
    // 实投会清掉当时的立场快照。按答复的原始下标核对历史，后续更正或换立场时停止引用。
    if (evidence.events.some((e, i) => e.seat === actor && e.type === 'speech' && !e.sheriff &&
        evidence.eventIndices[i] >= replyEventIndex && revises(e.text))) return result;
    if (evidence.statements.some(s => s.speaker === actor && s.actor === actor &&
        s.eventIndex >= replyEventIndex && ['suspect', 'trust'].includes(s.kind) &&
        ['direct', 'denied'].includes(s.mode) && (s.eventIndex !== replyEventIndex ||
          s.kind !== answer.kind || s.target !== answer.target || s.mode === 'denied'))) return result;
    const stance = answer.kind === 'suspect' ? '怀疑' : '相信';
    const object = answer.target === view.selfSeat ? '我' : `${answer.target}号`;
    const ballot = evidence.ballots.find(b => b.actor === actor && b.day === last.askedDay &&
      b.round === last.askedRound && b.eventIndex > replyEventIndex);
    const limit = ballot ? '当日' + roundName(ballot.round) + '他' + cast(ballot.target) + '。' :
      last.status === 'partial' ? '依据还要核对。' : '这条判断还得和票型对照。';
    result.followup = [`上次我问过${actor}号，他当时说${stance}${object}。${limit}`];
  }
  return result;
}

export function continuityFor(view, plan, table) {
  if (!['DAY_SPEAK', 'LAST_WORD'].includes(plan.actionType)) return {};
  const evidence = { events: [], eventIndices: [], statements: [], signals: [], ...table, ballots: table?.ballots ?? [] };
  const size = boardSize(view.counts);
  const turns = publicTurns(view, evidence);
  const own = b => b.actor === view.selfSeat && [1, 2].includes(b.round) &&
    (b.target === null || isSeatNumber(b.target, size));
  const ballots = evidence.ballots.filter(own);
  const sheriffBallots = (evidence.sheriffBallots ?? []).filter(own);
  const commitments = checkPledges(view, turns, ballots, evidence);
  const review = reviewBallots(view);
  const history = historyFor(view, plan, ballots, sheriffBallots, commitments, evidence, review, turns);
  const due = commitments.filter(c => c.status === 'changed' && !history.requests.some(({ correction: q }) =>
    q && q.day === c.day && q.round === c.round && c.from === q.from && c.to === q.to));
  const outstanding = due.findLast(c => history.requests.some(q => !q.ballot && q.day === c.day)) ??
    due.findLast(c => c.day >= view.day - 1);
  const followup = followupFor(view, plan, evidence, turns);
  checkBallots(view, plan, evidence, turns, followup);
  return { ballots, commitments, ...history, ...followup,
    ...(outstanding && { correction: correctionFor(view, plan, outstanding, review), change: outstanding }) };
}
