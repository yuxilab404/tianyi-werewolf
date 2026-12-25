import { inWindow } from './visibility.mjs';
import { boardSize } from './board.mjs';
import { corroborate, interpretEstimates } from './understanding.mjs';
import { interpret } from './language.mjs';
import { isExile } from './ballot-scope.mjs';

// 过滤和去重时保留 view.events 的下标。票型按天、轮次和投票人唯一。
function visibleEvents(view) {
  const visible = [];
  const indices = [];
  const seen = new Map();
  for (const [index, event] of view.events.entries()) {
    if (!inWindow(view, event)) continue;
    const { type, seat, text, lastWord, target } = event;
    if (type === 'speech' || type === 'vote' || type === 'sheriffVote') {
      const key = JSON.stringify([type, event.day, event.round, seat, !!event.sheriff, !!lastWord, text,
        type === 'vote' && event.ballot]);
      if (seen.has(key)) {
        if (type !== 'speech' && target !== seen.get(key)) throw new Error('同轮实投记录冲突');
        continue;
      }
      seen.set(key, target);
    }
    indices.push(index);
    visible.push(event);
  }
  return { visible, indices };
}

// 使用模型时另附 confirmed，只含规则能读出且模型没有异议的说法，供公开发言引用。
export function readTable(view, classify) {
  const { visible, indices } = visibleEvents(view);
  const size = boardSize(view.counts);
  const rules = interpret(visible, size);
  if (!classify) return tabulate(view, visible, indices, rules);
  const estimated = interpretEstimates(visible, classify, size, rules);
  return { ...tabulate(view, visible, indices, estimated),
    ...(estimated.voteSource && { voteSource: estimated.voteSource }),
    confirmed: tabulate(view, visible, indices, corroborate(rules, estimated)) };
}

function tabulate(view, events, indices, parsed) {
  const { day, selfSeat, round } = view;
  // 原话留在视图，结构化审计只保留出处。转述和假设可复核，不更新当事人状态。
  const statements = parsed.statements.map(({ source, eventIndex, ...rest }) =>
    ({ ...rest, eventIndex: indices[eventIndex], ...(events[eventIndex].sheriff && { sheriff: true }) }));
  const ballots = [];
  const sheriffBallots = [];
  const votes = new Map();
  const positions = new Map();
  const estimatedPositions = new Map();
  const latest = new Map();
  const checks = new Map();
  let lastDay;
  let lastRound;
  function clearVotes() {
    votes.clear();
    for (const [actor, position] of positions) {
      if (position.kind === 'vote') positions.delete(actor);
    }
  }
  let cursor = 0;
  for (const eventIndex of indices) {
    const e = view.events[eventIndex];
    if (e.day !== lastDay || e.round != null && lastRound != null && e.round !== lastRound) {
      clearVotes();
      if (e.day !== lastDay) lastRound = null;
    }
    lastDay = e.day;
    if (e.round != null) lastRound = e.round;
    const actor = e.seat;
    if (e.type === 'sheriffVote') {
      sheriffBallots.push({ day: e.day, round: e.round, actor, target: e.target, eventIndex, sheriff: true });
    }
    // 冲突或未知的票种留在原文，不进入放逐票线，也不能核销放逐承诺。
    if (e.type === 'vote' && isExile(e)) {
      const promise = votes.get(actor);
      const ballot = { day: e.day, round: e.round, actor, target: e.target, promised: null, eventIndex };
      if (promise && !promise.tentative) {
        ballot.promised = promise.target;
        ballot.promiseEventIndex = promise.eventIndex;
      }
      ballots.push(ballot);
      votes.delete(actor);
      positions.delete(actor);
      estimatedPositions.delete(actor);
      if (e.day === day) latest.set(actor, e.target);
    }
    while (statements[cursor]?.eventIndex === eventIndex) {
      const s = statements[cursor++];
      const { kind, target, mode, tentative } = s;
      // 警上可以报身份、报查验。竞选拉票与放逐表态没有共用的承诺。
      if (!isExile(s) && (kind === 'vote' || s.scope === 'vote')) continue;
      if (s.estimate?.conflict || s.estimate?.withheld || actor !== s.actor || kind !== 'invalidate' &&
          mode !== 'direct' && mode !== 'denied' && !tentative &&
          !(s.estimate && (kind !== 'vote' || s.scope === 'vote'))) continue;
      const item = { actor, target, kind, eventIndex, day: e.day };
      if (s.estimate) item.estimate = s.estimate;
      const position = positions.get(actor);
      if (s.scope === 'claim' || kind === 'claim' && mode === 'denied' && s.role === 'SEER') {
        for (const [key, check] of checks) if (check.actor === actor) checks.delete(key);
      } else if (s.scope === 'vote' || kind === 'vote' && mode === 'denied') {
        if (!target || target === votes.get(actor)?.target) votes.delete(actor);
        if (position?.kind === 'vote' && (!target || target === position.target)) positions.delete(actor);
        if (!target || target === latest.get(actor)) latest.delete(actor);
      } else if (mode === 'denied') {
        if (position?.kind === kind && target === position.target) positions.delete(actor);
      } else if (target) {
        if (kind === 'vote') {
          latest.delete(actor);
          votes.set(actor, s);
          if (position?.kind === 'vote') positions.delete(actor);
        }
        if (tentative || target === actor) continue;
        if (s.estimate && (kind === 'suspect' || kind === 'trust')) {
          // 本次发言可对多人表达立场。新发言更新立场后，替代该席上一段的估计。
          if (estimatedPositions.get(actor)?.[0].eventIndex !== eventIndex) estimatedPositions.set(actor, []);
          estimatedPositions.get(actor).push(item);
        } else if (['vote', 'suspect', 'trust'].includes(kind)) positions.set(actor, item);
        if (kind === 'checkWolf' || kind === 'checkGood') checks.set(`${actor}-${target}`, item);
      }
    }
  }
  if (lastDay !== day || round != null && lastRound != null && round !== lastRound) clearVotes();
  const stances = [...estimatedPositions.values()].flat().filter(s =>
    checks.get(`${s.actor}-${s.target}`)?.eventIndex !== s.eventIndex);
  const signals = [...positions.values(), ...stances, ...checks.values()].filter(s => s.actor !== selfSeat);
  const announced = {};
  const tentative = {};
  for (const [seat, s] of votes) (s.tentative ? tentative : announced)[seat] = s.target;
  return { counts: view.counts, events, eventIndices: indices, statements, ballots, ...(sheriffBallots.length && { sheriffBallots }),
    claims: parsed.claims, signals,
    announced, tentative, cast: Object.fromEntries(latest) };
}

// 只预测当前可投票的其他玩家。复投时若本人没有更新方向，才沿用当日实际票向。
export function predictVotes({ alive, selfSeat, pk }, { announced, tentative = {}, cast }, ballotTargets) {
  const predictions = {};
  for (const s of alive) {
    if (s === selfSeat || (pk && ballotTargets.includes(s))) continue;
    const target = announced[s] ?? tentative[s] ?? (pk ? cast[s] : null);
    if (target && ballotTargets.includes(target)) predictions[s] = target;
  }
  return predictions;
}
