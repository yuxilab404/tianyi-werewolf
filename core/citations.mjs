import { isExile } from './ballot-scope.mjs';
import { boardSize } from './board.mjs';
import { activeDeclarations } from './claim-likelihood.mjs';
import { citationClauses, declarationAnchors, declarationUse } from './language.mjs';
import { check, concerns, currentVote, nearWithdrawal, publicationDay, refers, reviewClause, revokesClaim,
  topic } from './vote-origin.mjs';
export { revises } from './vote-origin.mjs';

// 这层只撤销公开引用资格。估值、预测和原始语义审计都继续使用原表。
// 无法判清收回的是哪一次表态时，同一发言人重新明确表态前不据此亮身份或指控。
const retracts = /撤回|收回|作废|取消|更正|说错/u;
const ownVote = s => (s.kind === 'vote' || s.kind === 'abstain') && isExile(s) && s.actor === s.speaker;
const windowKey = ({ actor, seat, day, round }) => [actor ?? seat, day, round ?? 1].join('/');

const affectsReports = change => change.topic === 'check' || change.topic === 'all' ||
  change.topic === 'claim' && (!change.role || change.role === 'SEER');

// 旧句缺少夜次时无法排除正是被撤回的那条。保留原估计，暂不公开举证。
const matchesReport = (change, report) => (!change.night || !report.night || change.night === report.night) &&
  (change.published == null || change.published === report.day) &&
  (change.local == null || change.local === report.eventIndex);

function voteCitations(table, revoked, contextual) {
  const { statements, ballots, announced, tentative } = table;
  const voteRevisions = {};
  const voteMentions = {};
  const visible = statements.filter(s => {
    if (!ownVote(s)) return true;
    const cutoff = contextual.has(s) ? { index: s.eventIndex } : revoked(s);
    if (!cutoff) return true;
    if (s.mode !== 'reported') voteRevisions[s.actor] = cutoff.index;
    return false;
  });
  // 先定位原表的来源，再检查它是否可引。不能在撤回后回退到更早的同目标表态。
  const directions = (map, lean) => Object.fromEntries(Object.entries(map).filter(([seat, target]) => {
    const source = statements.findLast(s => ownVote(s) && s.actor === Number(seat) && s.target === target &&
      (lean ? s.tentative : s.mode === 'direct'));
    // 只保留仍有效的本人提及。语境不明时可以向当事人澄清，但不能算作承诺、
    // 公开倾向或指控改票的证据。原始模型预测和身份估计仍读原表。
    if (contextual.has(source) && !revoked(source)) {
      voteMentions[seat] = { target, eventIndex: source.eventIndex };
    }
    if (!visible.includes(source)) return false;
    delete voteRevisions[seat];
    return true;
  }));
  const promises = new Map(visible.filter(s => ownVote(s) && s.mode === 'direct').map(s => [s.eventIndex, s]));
  const cast = ballots.map(b => {
    if (b.promised == null) return b;
    const source = promises.get(b.promiseEventIndex);
    if (source && windowKey(source) === windowKey(b) && source.target === b.promised &&
        source.eventIndex < b.eventIndex) return b;
    const { promiseEventIndex, ...actual } = b;
    return { ...actual, promised: null };
  });
  return { ...table, statements: visible, ballots: cast,
    announced: directions(announced, false), tentative: directions(tentative, true), voteRevisions,
    ...(Object.keys(voteMentions).length && { voteMentions }) };
}

// 以原表为上限。每一条肯定表态还要在同一事件中找到由本人直接说出的同一主张。
// 估计保留上下文中的假设和候选，不能让这些内容触发披露或成为失约依据。
function confirms(c, s) {
  return c.personal && !c.unendorsed && c.actor === s.actor && c.kind === s.kind && c.target === s.target &&
    c.role === s.role && (s.night == null || c.night === s.night) && c.mode === (s.mode ?? 'direct') && c.tentative === !!s.tentative &&
    (topic(s.kind) !== 'vote' || isExile(c) === isExile(s));
}

// 逐句核对本人的撤回和自相矛盾的报验。withdrawn 返回使某条表态失效的那次改口，重新表态后不再算失效。
function trackRevisions(table, counts) {
  const sources = new Map();
  const raw = new Map();
  const revisions = [];
  const cast = new Set();
  const reports = new Map();
  const previous = new Map();
  const claimLimits = new Map();
  const size = boardSize(counts);
  for (const [i, event] of table.events.entries()) {
    // 实投封存当时的承诺，之后的改口不能改写历史。
    if (event.type === 'vote' && isExile(event)) cast.add(windowKey(event));
    if (event.type !== 'speech') continue;
    const index = table.eventIndices?.[i] ?? i;
    const actor = event.seat;
    if (!reports.has(actor)) reports.set(actor, new Map());
    const checks = reports.get(actor);
    const clauses = citationClauses(event, size);
    sources.set(index, clauses);
    if (clauses.some(c => c.kind === 'claim')) raw.set(index, declarationAnchors(event, size));
    for (const [at, clause] of clauses.entries()) {
      const recent = previous.get(actor);
      previous.delete(actor);
      // 归属存疑只能收紧引用。仍核对原先生效的否认和冲突，避免挡住撤回后又允许公开旧查杀。
      const review = reviewClause(clause, recent);
      if (!review) continue;
      // “这句”只回看紧邻分句，和票向复核共用同一语义。
      if (review.subject) previous.set(actor, review.subject);
      // 规则层已经处理明确的身份撤销；只同步报验比对范围，退选不撤身份。
      if (revokesClaim(clause, 'SEER')) checks.clear();
      const { kind, target, denied } = clause.mention ?? clause;
      let { change } = review;
      // 紧跟点名撤回的口误说明沿用前一项已生效的范围。它没有另一个宾语，
      // 不可借兜底撤销清空同一人的身份、票向和其他夜次的报验。
      const prior = clauses[at - 1];
      if (change?.topic === 'all' && prior?.kind === 'withdraw' && prior.scope === 'check' &&
          prior.target && prior.personal && prior.mode === 'direct' && /^(?:我)?(?:口误|说错)了?$/u.test(clause.body)) continue;
      if (change?.topic === 'check' && clause.scope === 'check') {
        const published = publicationDay({ body: clause.body, day: event.day });
        const local = nearWithdrawal(clause) ? index : undefined;
        change = { ...change, night: clause.night, published, local };
      }
      // 本人是否仍认可旧声明存疑时，身份只能从此后新的本人自述获得引用资格。
      // 和撤回动作分开记，既不依赖刚谈过的话题，也不改变报验、票向及其冲突记录。
      if (!change && clause.comment === 'uncertain') claimLimits.set(actor, { index, at });
      // 对照本人的全部报验，含未被批准引用的另一种说法。否认先切断旧报验，
      // 再次明确报验时可恢复；同段内相反的结果不能单靠最后一句定案。
      if (check(kind) && !denied && (clause.mode === 'direct' || clause.mention)) {
        // 同席不同夜可以分别撤回。夜次不清时仍按同一主张保守比对。
        const history = checks.get(target) ?? [];
        const prior = history.findLast(p => matchesReport(clause, p));
        const conflict = prior && (prior.conflict ? prior.eventIndex === index : prior.kind !== kind);
        history.push({ eventIndex: index, kind, conflict, night: clause.night, day: event.day });
        checks.set(target, history);
        if (conflict) change = { topic: 'check', target, night: clause.night };
      } else if (change && affectsReports(change)) {
        for (const [seat, history] of checks) {
          if (!refers(change, seat)) continue;
          checks.set(seat, history.filter(p => change.kind && p.kind !== change.kind || !matchesReport(change, p)));
        }
      }
      if (!change) continue;
      const window = currentVote(event, clause) && !cast.has(windowKey(event)) ? windowKey(event) : null;
      revisions.push({ ...change, index, actor, window, at, clauses });
    }
  }
  // 先匹配撤销范围，再核对同一条原文中的先后。只有原表认可的来源能重新生效。
  function withdrawn(s, at, accept = () => true) {
    const subject = topic(s.kind);
    const last = revisions.findLast(r => r.actor === s.actor && r.index >= s.eventIndex && accept(r) &&
      concerns(r, s.target) && (!r.kind || r.kind === s.kind) &&
      (subject !== 'check' || matchesReport(r, s)) &&
      (subject !== 'vote' || r.window === windowKey(s)) && (subject !== 'claim' || !r.role || r.role === s.role) &&
      (r.topic === 'all' || r.topic === subject || subject === 'check' && affectsReports(r)));
    if (!last || s.eventIndex < last.index) return last;
    const renewed = at != null ? at > last.at
      : last.clauses.some((c, i) => i > last.at && confirms(c, s));
    if (!renewed) return last;
  }
  return { sources, raw, reports, claimLimits, revisions, withdrawn };
}

// 只去掉本人已撤回的矛头，以及原文限定为设例或转述的说法，仍保留仅由模型听到的表态。
// 用于判断有没有被集火，不能用于公开举证。
export function standingPressure(table, counts = table.counts) {
  const { signals = [], announced = {}, tentative = {}, statements = [] } = table;
  const { sources, withdrawn } = trackRevisions(table, counts);
  // 同一主张在原文里只以设例或转述出现，且没有别的分句由本人谈到该席，才排除。
  // 只是分句里带有“某人说”并不够：真实发言中这类句子多半仍在表达本人的怀疑，交给模型判断。
  // “我怀疑某号：理由”的冒号引出本人的理由，不是引文。换成逗号重新核对归属，设例和转述不受影响。
  const size = boardSize(counts);
  const explains = (s, c) => {
    const event = table.events[table.eventIndices?.indexOf(s.eventIndex) ?? s.eventIndex];
    if (c.kind !== s.kind || !/[:：]/u.test(event?.text[c.end] ?? '')) return false;
    const text = event.text.slice(0, c.end) + '，' + event.text.slice(c.end + 1);
    return citationClauses({ ...event, text }, size).some(n => n.start === c.start && n.target === c.target && n.personal);
  };
  const borrowed = s => {
    const about = (sources.get(s.eventIndex) ?? []).filter(c => c.target === s.target);
    return about.some(c => c.kind === s.kind) && !about.some(c => c.personal || explains(s, c));
  };
  // “排除其他可能”“一次口误”之类没说收回什么，公开举证时从严停用，这里不能当作已经不再施压。
  // 同一段内还须在原文找到那句表态并排在撤回之前，只有模型听到时无从判断先后。
  const explicit = s => r => (r.topic !== 'all' || r.targets || retracts.test(r.clauses[r.at].body)) &&
    (r.index !== s.eventIndex || r.clauses.some((c, i) => i < r.at && confirms(c, s)));
  const stands = s => !withdrawn(s, undefined, explicit(s)) && !borrowed(s);
  // 票向的撤回按轮次核对，汇总后的信号和去向没有轮次，要找回原表态。
  const active = (actor, target) => {
    const source = statements.findLast(s => ownVote(s) && s.actor === actor && s.target === target);
    return !source || stands(source);
  };
  const directions = map => Object.fromEntries(Object.entries(map).filter(([seat, target]) => active(Number(seat), target)));
  return { announced: directions(announced), tentative: directions(tentative),
    signals: signals.filter(s => s.kind === 'vote' ? active(s.actor, s.target) : stands(s)) };
}

export function citationTable(table, counts = table.counts) {
  const { sources, raw, reports, claimLimits, revisions, withdrawn } = trackRevisions(table, counts);
  // 原表按顺序覆盖方向。重复的同义表态共用事件号，依赖关系取最后一次本人同向表态。
  const origin = s => {
    // 不同夜给同一席相反结果时，只有尚未撤回的异向报验才会阻挡本条。
    if (s.night && check(s.kind) && reports.get(s.actor)?.get(s.target)?.some(p =>
      p.night && p.night !== s.night && p.kind !== s.kind)) return;
    return sources.get(s.eventIndex)?.findLast(c => confirms(c, s));
  };
  const contextual = new Set((table.statements ?? []).filter(s => ownVote(s) &&
    (s.mode === 'direct' || s.tentative) && origin(s)?.dependent));
  const rejected = new Set((table.statements ?? []).filter(s => s.actor === s.speaker &&
    (s.mode === 'direct' || s.tentative) &&
    ['claim', 'checkWolf', 'checkGood', 'vote', 'abstain', 'pastVote', 'suspect', 'trust'].includes(s.kind) &&
    !origin(s)));
  // 同一事件中可能先自述、后改口，再举例复述相同的话。按本人的直接声明顺序逐一配对，
  // 避免两处相同文字共用最后一处的来源。锚点只在本次复核中使用。
  const framed = new Set();
  const anchors = new Map();
  for (const s of table.statements ?? []) {
    if (s.actor !== s.speaker || s.kind !== 'claim' || s.mode !== 'direct' || s.estimate) continue;
    const clauses = sources.get(s.eventIndex) ?? [];
    const span = raw.get(s.eventIndex)?.shift();
    const at = span?.role === s.role ? clauses.findIndex(c => c.start === span.start && c.end === span.end &&
      c.kind === 'claim' && c.role === s.role && c.actor === s.actor) : -1;
    anchors.set(s, at);
    const use = declarationUse(clauses, at);
    if (use === 'framed') framed.add(s);
    if (use !== 'confirmed') rejected.add(s);
  }
  if (!revisions.length && !rejected.size && !contextual.size && !claimLimits.size) return table;
  function revoked(s) {
    if (rejected.has(s)) return { index: s.eventIndex };
    const limit = anchors.has(s) && claimLimits.get(s.actor);
    if (limit && (s.eventIndex < limit.index || s.eventIndex === limit.index && anchors.get(s) <= limit.at)) return limit;
    return withdrawn(s, anchors.get(s));
  }
  const claims = { ...table.claims };
  // 按身份估计使用的时间线重放。引文不参与；退水、否认、换身份保留其先后次序。
  // 来源存疑的本人表态仍要核对撤销范围，不能跳过它向前寻找另一次获准的同名声明。
  const timeline = (table.statements ?? []).filter(s => !s.estimate && !s.ballot && !framed.has(s));
  const active = activeDeclarations(timeline);
  for (const [actor, role] of Object.entries(claims)) {
    const source = timeline.findLast(s => s.actor === Number(actor) && s.actor === s.speaker &&
      s.kind === 'claim' && s.mode === 'direct');
    if (active.get(Number(actor))?.claimed !== role || !source || revoked(source)) delete claims[actor];
  }
  const votes = table.statements && (contextual.size || [...rejected].some(ownVote) ||
    revisions.some(r => r.window && ['all', 'vote'].includes(r.topic)))
    ? voteCitations(table, revoked, contextual) : table;
  const signals = (table.signals ?? []).filter(s => {
    if (s.kind === 'vote') return votes.announced?.[s.actor] === s.target;
    return origin(s) && !revoked(s);
  });
  const statements = votes.statements?.filter(s => !rejected.has(s));
  return { ...votes, statements, signals, claims };
}
