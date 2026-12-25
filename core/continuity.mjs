import { boardSize, isEight, isTwelve, seatsFor, isSeatNumber } from './board.mjs';
import { resolveBallot } from './consequences.mjs';
import { reasonText } from './commitments.mjs';
import { revises } from './citations.mjs';
import { isExile } from './ballot-scope.mjs';
import { exileAnchor } from './language.mjs';
import { speechTokens } from './seat-text.mjs';

const roundName = round => round === 1 ? '首投' : '复投';
const cast = target => target === null ? '弃票' : `投了${target}号`;
const ballotAction = row => ['DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(row.action.actionType);
const targetOf = row => row.action.actionType === 'DAY_VOTE_ABSTAIN' ? null : row.action.actionData?.targetSeat;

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
    const explanation = turns.find(t => t.eventIndex > ballot.eventIndex && t.delivered('改票说明') &&
      t.plan.correction?.day === day && (t.plan.correction.round ?? 1) === round &&
      t.plan.correction.from === check.from && t.plan.correction.to === check.to);
    check.status = explanation ? 'explained' : 'changed';
    if (explanation) check.explanationEventIndex = explanation.eventIndex;
    const vote = view.prior[turn.index + 1];
    const change = vote?.audit?.change;
    if (vote?.day === day && (vote.round ?? 1) === round && ballotAction(vote) && targetOf(vote) === check.to &&
        change && !change.wasProbe && change.from === check.from && change.to === check.to) {
      check.voteIndex = turn.index + 1;
      check.reason = change.reason;
    }
  }
  return checks;
}

function publicReason(view, plan, check) {
  if (check.voteIndex == null) return;
  const { change, alternatives } = view.prior[check.voteIndex].audit;
  const { from, to, day } = check;
  // 只有当前获准报验的两席才可带入合票理由。私下的投票理由不能原样引用。
  if (change.reason === 'another-check' && plan.identity === 'SEER' && [from, to].every(seat =>
    plan.reports?.some(r => r.day <= day && r.seat === seat && r.wolf === true))) {
    return reasonText(change, view.selfSeat);
  }
  if (change.reason === 'candidate-removed' && alternatives?.some(a => a.target === to) &&
      !alternatives.some(a => a.target === from)) return '当时' + reasonText(change, view.selfSeat);
  if (['evidence-updated', 'vote-shift'].includes(change.reason)) return reasonText(change, view.selfSeat);
}

function correctionFor(view, plan, check) {
  const reason = publicReason(view, plan, check);
  const facts = `第${check.day}天我说投${check.from}号，${roundName(check.round)}实际${cast(check.to)}。`;
  return [facts + (reason ?? '具体原因我暂时说不准。')];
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
  const rows = (view.prior ?? []).filter(p => p.day === first.day && ballotAction(p));
  if (rows.length !== 2 || targetOf(rows[0]) !== first.target || targetOf(rows[1]) !== runoff.target) return;
  const options = rows[1].audit?.alternatives;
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

// 从已核实的公开关注和同轮实投核对排序，不引用私下理由、技能或具体分数。
function rankedReason(view, turns, ballot, request) {
  if (!ballot.target || ballot.round !== 1) return;
  const turn = turns.findLast(t => t.day === ballot.day && t.round === ballot.round &&
    t.eventIndex < ballot.eventIndex);
  if (!turn || turn.plan.target !== ballot.target || turn.plan.stance?.strength !== 'attention' ||
      !turn.delivered('当前判断')?.includes('关注' + ballot.target + '号')) return;
  const vote = view.prior[turn.index + 1];
  if (vote?.day !== ballot.day || (vote.round ?? 1) !== ballot.round || !ballotAction(vote) ||
      targetOf(vote) !== ballot.target || vote.audit?.selected?.actionType !== 'DAY_VOTE' ||
      vote.audit.selected.target !== ballot.target || vote.audit.change) return;
  const [winner, ...others] = vote.audit.alternatives ?? [];
  if (winner?.target !== ballot.target || !others.length || !others.every(o => Number.isFinite(o.score) && winner.score > o.score)) return;
  request.voteIndex = turn.index + 1;
  request.speechEventIndex = turn.eventIndex;
  return '当时我已公开关注' + ballot.target + '号，比较出局风险和票型后他排在首位，不等于认定他是狼。';
}

function historyFor(view, plan, ballots, sheriffBallots, checks, evidence, turns) {
  const requests = [];
  const replies = new Map();
  for (const q of plan.questions ?? []) {
    if (!q.topics.includes('history') || !isSeatNumber(q.actor, boardSize(view.counts))) continue;
    const ref = q.timeRef ?? {};
    if (ref.ballot === 'unknown') {
      const text = '请说明要核对警长竞选票还是放逐票。';
      requests.push({ actor: q.actor, eventIndex: q.eventIndex, ballot: ref.ballot, day: ref.day,
        rounds: [], ballotEventIndices: [], missing: [] });
      if (!replies.has(text)) replies.set(text, { actors: new Set(), short: text });
      replies.get(text).actors.add(q.actor);
      continue;
    }
    const election = ref.ballot === 'sheriff';
    const source = voteRecords(view, evidence, election ? sheriffBallots : ballots, election);
    const day = ref.day ?? (ref.previous ? (view.round === 2 ? view.day : view.day - 1) :
      source.at(-1)?.day);
    const today = source.filter(b => b.day === day);
    const first = today.find(b => b.round === 1);
    const runoff = today.find(b => b.round === 2);
    const both = ref.both || runoff && (election ? !ref.round : first);
    const rounds = both ? [1, 2] : [ref.round ?? today.at(-1)?.round ?? null];
    const wantsReason = q.topics.includes('basis') || ref.changed;
    const rows = rounds.map(round => today.find(b => b.round === round));
    const missing = rounds.filter((_, i) => !rows[i]);
    const selected = rows.filter(b => b && !b.missed);
    const missed = rows.filter(b => b?.missed);
    const request = { actor: q.actor, eventIndex: q.eventIndex, day: day ?? null, rounds,
      ...(missed.length && { missedEventIndices: missed.map(b => b.eventIndex) }),
      ...(election && { ballot: 'sheriff' }), ballotEventIndices: selected.map(b => b.eventIndex), missing };
    requests.push(request);
    const when = (day > 0 ? '第' + day + '天' : '本席') + (election ? '警长竞选' : isTwelve(view.counts) ? '放逐' : '');
    const facts = rows.map((b, index) => {
      const label = when + (rounds[index] ? roundName(rounds[index]) : '');
      if (!b) return label + '没有可核对的投票记录。';
      return label + (b.missed ? '系统记录我' + missedReasons.get(b.missed) + '未投票' : '我' + cast(b.target)) + '。';
    }).join('');
    let reason = '';
    if (wantsReason && selected.length && !missed.length) {
      const correction = !election && checks.find(c => c.day === day && c.status === 'changed');
      const aboutRunoff = ref.round === 2 || ref.both || ref.changed || ref.round == null && runoff;
      if (ref.changed && first && runoff && first.target === runoff.target) {
        reason = '两轮实投没有变化。';
      } else if (!election && aboutRunoff) reason = runoffReason(view, evidence, first, runoff, request);
      else if (!election && !correction && !missing.length && selected.length === 1) {
        reason = rankedReason(view, turns, selected[0], request);
      }
      if (!reason) reason = correction ? '' : '当时的理由我暂时说不准。';
    }
    const text = facts + reason;
    const short = missing.length || missed.length ? text :
      when + '我' + selected.map(b => roundName(b.round) + (b.target ? b.target + '号' : '弃票')).join('、') + '。' + reason;
    if (!replies.has(text)) replies.set(text, { actors: new Set(), short });
    replies.get(text).actors.add(q.actor);
  }
  if (!replies.size) return { requests };
  const history = [false, true].map(compact => [...replies].map(([text, { actors, short }]) =>
    `${compact ? '答' : '回应'}${[...actors].join('号、')}号，${compact ? short : text}`).join(''));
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
  const history = historyFor(view, plan, ballots, sheriffBallots, commitments, evidence, turns);
  const due = commitments.filter(c => c.status === 'changed');
  const outstanding = due.findLast(c => history.requests.some(q => !q.ballot && q.day === c.day)) ??
    due.findLast(c => c.day >= view.day - 1);
  const followup = followupFor(view, plan, evidence, turns);
  checkBallots(view, plan, evidence, turns, followup);
  return { ballots, commitments, ...history, ...followup,
    ...(outstanding && { correction: correctionFor(view, plan, outstanding), change: outstanding }) };
}
