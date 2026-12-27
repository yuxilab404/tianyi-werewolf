import { inWindow, readableSpeech, speechPlaceholder } from './visibility.mjs';
import { boardSize } from './board.mjs';
import { corroborate, interpretEstimates } from './understanding.mjs';
import { interpret } from './language.mjs';
import { exileWindow, isExile } from './ballot-scope.mjs';
import { check, nearWithdrawal, publicationDay, revokesClaim, revokesReport } from './vote-origin.mjs';

// 过滤和去重时保留 view.events 的下标。票型按天、轮次和投票人唯一。
export function visibleEvents(view) {
  const visible = [];
  const indices = [];
  const seen = new Map();
  for (const [index, event] of view.events.entries()) {
    if (!inWindow(view, event)) continue;
    const { type, seat, text, lastWord, target } = event;
    if (type === 'speech' && !readableSpeech(text)) continue;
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
    // 八人原文和旧视图保留原始事件，仅把本席可见的占位投影到已结束的发言顺位。
    visible.push(type === 'speech' && speechPlaceholder(text) ? { ...event, type: 'missedSpeech' } : event);
  }
  return { visible, indices };
}

// “刚才”仅回收本次发言里已经说过的报验。先在段内处理，避免一句随即撤回的
// 异议冻结旧夜。其余撤回沿用原顺序，显式更正可以只撤回指定夜次或目标。
function reportActs(statements, resolve) {
  const acts = [];
  for (const s of statements) {
    const { actor, kind, mode, estimate } = s;
    if (actor !== s.speaker || estimate?.conflict || estimate?.withheld) continue;
    if (revokesClaim(s, 'SEER')) acts.push(s);
    else if (s.scope === 'check' && mode === 'direct') {
      const act = resolve(s);
      if (!nearWithdrawal(act)) acts.push(act);
      else for (let i = acts.length - 1; i >= 0 && acts[i].eventIndex === s.eventIndex; i--) {
        const prior = acts[i];
        if (check(prior.kind) && (!s.night || s.night === prior.night) &&
            revokesReport(s, prior.kind, prior.target)) acts.splice(i, 1);
      }
    } else if (check(kind) && !s.tentative && (mode === 'direct' || estimate && mode !== 'denied')) acts.push(s);
  }
  return acts;
}

// 按发言先后保留仍有效的每次提及。夜次明确时同夜只有一种结果。
// 未标夜次时，仅在同一发言日内沿用按受验席更新的口径。分日保留供撤回和比对，不补夜次。
function currentReports(statements, resolve = s => s) {
  const slots = new Map();
  const withdrawn = new Set();
  const same = (a, b) => a.kind === b.kind && a.target === b.target;
  const consistent = rows => rows.every(r => same(rows[0], r));
  for (const s of reportActs(statements, resolve)) {
    const { actor, night, target, kind } = s;
    if (!check(kind)) {
      const published = publicationDay(s);
      for (const [key, rows] of slots) {
        const prior = rows[0];
        if (actor !== prior.actor || night && night !== prior.night) continue;
        const matches = r => (published == null || published === r.day) &&
          (s.scope !== 'check' || revokesReport(s, r.kind, r.target));
        if (!rows.some(matches)) continue;
        // 点名撤回不能替冲突选边，保留冲突痕迹，但不能让已撤回的原话在下一次重算时复活。
        if (s.scope === 'check' && (s.target || s.report) && !consistent(rows)) {
          for (const row of rows) if (matches(row)) withdrawn.add(row);
          if (rows.every(r => withdrawn.has(r))) slots.delete(key);
          continue;
        }
        const keep = rows.filter(r => !matches(r) && !withdrawn.has(r));
        if (keep.length) slots.set(key, keep);
        else slots.delete(key);
      }
    } else {
      const key = actor + '/' + (night ?? 'unknown-' + s.day + '-' + target);
      const rows = slots.get(key);
      if (rows && (night || same(rows[0], s))) rows.push(s);
      else slots.set(key, [s]);
    }
  }
  return new Set([...slots.values()].filter(consistent).flat());
}

const reportKey = s => s.actor + '/' + s.target;
const occurrence = s => [s.eventIndex, s.actor, s.target, s.kind, s.night].join('/');

// 两种标准板的查验阵营均不随夜次改变。同夜冻结和撤回先处理，剩余报验再按
// 本人和受验席核对。夜次不明也不能采信相反结果中的任意一边。
function consistentReports(rows) {
  const directions = new Map();
  const conflicts = new Set();
  for (const s of rows) {
    const key = reportKey(s);
    if (directions.has(key) && directions.get(key) !== s.kind) conflicts.add(key);
    directions.set(key, s.kind);
  }
  const reports = new Set([...rows].filter(s => !conflicts.has(reportKey(s))));
  return { reports, conflicts };
}

// 审计不复制原文。重建时只对明确的报验撤回回读可见分句，区分公开日期与同段回指。
// 同一事件的多个撤回按原顺序配对，不能拿整段文字决定每一次撤回的作用域。
export function reportSources({ signals, statements, events, eventIndices, counts }) {
  const adopted = new Map(signals.filter(s => check(s.kind)).map(s => [reportKey(s), { signal: s, rows: [] }]));
  if (!adopted.size) return [];
  let index, withdrawals;
  const active = currentReports(statements, s => {
    if (index !== s.eventIndex) {
      index = s.eventIndex;
      const event = events[eventIndices?.indexOf(index) ?? index];
      withdrawals = interpret([event], boardSize(counts)).statements.filter(a =>
        a.actor === a.speaker && a.scope === 'check' && a.mode === 'direct');
    }
    return { ...s, source: withdrawals.shift()?.source };
  });
  let usable;
  // 同目标另一夜不借位。中间有仍未撤回的相反方向时，只认此后重新表态的出处。
  for (const s of statements) if (active.has(s)) {
    const entry = adopted.get(reportKey(s));
    if (!entry || s.eventIndex > entry.signal.eventIndex) continue;
    if (s.kind !== entry.signal.kind) {
      // 模型可能只听到另一夜冲突的一方。仍按规则的整夜冻结结果核实这条反证。
      if (s.estimate && s.night) {
        usable ??= new Set([...currentReports(interpret(events, boardSize(counts)).statements)]
          .map(r => occurrence({ ...r, eventIndex: eventIndices?.[r.eventIndex] ?? r.eventIndex })));
        if (!usable.has(occurrence(s))) continue;
      }
      entry.rows.length = 0;
    } else if (s.night === entry.signal.night) entry.rows.push(s);
  }
  return [...adopted.values()].flatMap(entry => entry.rows);
}

// 使用模型时另附 confirmed，只含规则能读出且模型没有异议的说法，供公开发言引用。
export function readTable(view, classify) {
  const { visible, indices } = visibleEvents(view);
  const size = boardSize(view.counts);
  const rules = interpret(visible, size);
  const { reports: current, conflicts } = consistentReports(currentReports(rules.statements));
  if (!classify) return tabulate(view, visible, indices, rules, current);
  // 模型漏听一方不能解除规则已知的冲突。先排除已冻结的夜次，再核对模型自己的报验。
  const usable = new Set([...current].map(occurrence));
  const collect = parsed => {
    const reports = currentReports(parsed.statements);
    for (const s of reports) {
      if (conflicts.has(reportKey(s)) || s.night && !usable.has(occurrence(s))) reports.delete(s);
    }
    return tabulate(view, visible, indices, parsed, consistentReports(reports).reports);
  };
  const estimated = interpretEstimates(visible, classify, size, rules);
  return { ...collect(estimated), ...(estimated.voteSource && { voteSource: estimated.voteSource }),
    confirmed: collect(corroborate(rules, estimated)) };
}

function tabulate(view, events, indices, parsed, current) {
  const { day, selfSeat } = view;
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
  const window = exileWindow();
  function clearVotes() {
    votes.clear();
    for (const [actor, position] of positions) {
      if (position.kind === 'vote') positions.delete(actor);
    }
  }
  let cursor = 0;
  for (const eventIndex of indices) {
    const e = view.events[eventIndex];
    if (window.advance(e)) clearVotes();
    const actor = e.seat;
    if (e.type === 'missedVote' && isExile(e)) {
      votes.delete(actor);
      if (positions.get(actor)?.kind === 'vote') positions.delete(actor);
      if (e.day === day) latest.delete(actor);
    }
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
      const raw = parsed.statements[cursor];
      const s = statements[cursor++];
      const { kind, target, mode, tentative } = s;
      // 警上可以报身份、报查验。竞选拉票与放逐表态没有共用的承诺。
      if ((!isExile(s) || window.closed.has(actor)) && (kind === 'vote' || s.scope === 'vote')) continue;
      if (s.estimate?.conflict || s.estimate?.withheld || actor !== s.actor || kind !== 'invalidate' &&
          mode !== 'direct' && mode !== 'denied' && !tentative &&
          !(s.estimate && (kind !== 'vote' || s.scope === 'vote'))) continue;
      const item = { actor, target, kind, eventIndex, day: e.day };
      if (s.estimate) item.estimate = s.estimate;
      const position = positions.get(actor);
      if (revokesClaim(s, 'SEER') || s.scope === 'check') continue;
      if (s.scope === 'vote' || kind === 'vote' && mode === 'denied') {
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
        if (current.has(raw)) {
          if (s.night) item.night = s.night;
          checks.set(`${actor}-${target}`, item);
        }
      }
    }
  }
  if (!window.current(view)) clearVotes();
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
