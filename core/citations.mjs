import { isExile } from './ballot-scope.mjs';
import { boardSize } from './board.mjs';
import { citationClauses } from './language.mjs';

// 这层只撤销公开引用资格。估值、预测和原始语义审计都继续使用原表。
// 无法判清收回的是哪一次表态时，同一发言人重新明确表态前不据此亮身份或指控。
const revision = /撤回|收回|作废|取消|更正|改口|说错|口误|反话|玩笑|才怪|排除/u;
const retracts = /撤回|收回|作废|取消|更正|说错/u;
export const revises = text => revision.test(text.replace(/\s/gu, ''));

const ownVote = s => (s.kind === 'vote' || s.kind === 'abstain') && isExile(s) && s.actor === s.speaker;
const windowKey = ({ actor, seat, day, round }) => [actor ?? seat, day, round ?? 1].join('/');

const check = kind => kind === 'checkGood' || kind === 'checkWolf';
const topic = kind => check(kind) ? 'check' : kind === 'abstain' ? 'vote' :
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
function refers(change, seat) {
  return change.targets ? change.targets.has(seat) : !change.target || change.target === seat;
}

// 只撤回本人提到的主张。否定须修饰撤回本身，不能用前半句的否定替代。
function cancellation(clause, previous) {
  const { body, kind, mention } = clause;
  if (mention?.denied && ['vote', 'check', 'checkWolf', 'checkGood', 'claim', 'suspect', 'trust'].includes(mention.kind)) {
    return { topic: topic(mention.kind), target: mention.target, role: mention.role,
      kind: check(mention.kind) || topic(mention.kind) === 'stance' ? mention.kind : undefined };
  }
  // “改投了”不能批准新方向，旧承诺也不能再用来指称失约。
  if (mention?.changed) return { topic: 'vote', except: mention.target };
  if (kind !== 'unknown' && kind !== 'withdraw') return;
  const action = revision.exec(body);
  if (!action) return;
  const subject = body.slice(0, action.index);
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
  return { topic: 'all', ...scope };
}

const affectsReports = change => change.topic === 'check' || change.topic === 'all' ||
  change.topic === 'claim' && (!change.role || change.role === 'SEER');

function voteCitations(table, revoked) {
  const { statements, ballots, announced, tentative } = table;
  const voteRevisions = {};
  const visible = statements.filter(s => {
    if (!ownVote(s)) return true;
    const cutoff = revoked(s);
    if (!cutoff) return true;
    if (s.mode !== 'reported') voteRevisions[s.actor] = cutoff.index;
    return false;
  });
  // 先定位原表的来源，再检查它是否可引。不能在撤回后回退到更早的同目标表态。
  const directions = (map, lean) => Object.fromEntries(Object.entries(map).filter(([seat, target]) => {
    const source = statements.findLast(s => ownVote(s) && s.actor === Number(seat) && s.target === target &&
      (lean ? s.tentative : s.mode === 'direct'));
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
    announced: directions(announced, false), tentative: directions(tentative, true), voteRevisions };
}

// 以原表为上限。每一条肯定表态还要在同一事件中找到由本人直接说出的同一主张。
// 估计保留上下文中的假设和候选，不能让这些内容触发披露或成为失约依据。
function confirms(c, s) {
  return c.personal && c.actor === s.actor && c.kind === s.kind && c.target === s.target &&
    c.role === s.role && c.mode === (s.mode ?? 'direct') && c.tentative === !!s.tentative &&
    (topic(s.kind) !== 'vote' || isExile(c) === isExile(s));
}

// 逐句核对本人的撤回和自相矛盾的报验。withdrawn 返回使某条表态失效的那次改口，重新表态后不再算失效。
function trackRevisions(table, counts) {
  const sources = new Map();
  const revisions = [];
  const cast = new Set();
  const reports = new Map();
  const previous = new Map();
  const size = boardSize(counts);
  for (const [i, event] of table.events.entries()) {
    // 实投封存当时的承诺，之后的改口不能改写历史。
    if (event.type === 'vote') cast.add(windowKey(event));
    if (event.type !== 'speech') continue;
    const index = table.eventIndices?.[i] ?? i;
    const actor = event.seat;
    if (!reports.has(actor)) reports.set(actor, new Map());
    const checks = reports.get(actor);
    const clauses = citationClauses(event, size);
    sources.set(index, clauses);
    for (const [at, clause] of clauses.entries()) {
      const recent = previous.get(actor);
      previous.delete(actor);
      // 归属存疑只能收紧引用。仍核对原先生效的否认和冲突，避免挡住撤回后又允许公开旧查杀。
      if (!clause.personal && !clause.revokeOnly && !clause.mention?.denied) continue;
      // 规则层已经处理明确的身份撤销；只同步报验比对范围，退选不撤身份。
      if (clause.scope === 'claim' && clause.mode === 'direct' ||
          clause.kind === 'claim' && clause.mode === 'denied' && clause.role === 'SEER') checks.clear();
      const { kind, target, denied } = clause.mention ?? clause;
      let change = cancellation(clause, recent);
      if (!change && (clause.mode === 'direct' || clause.tentative || check(kind) && clause.mention) &&
          ['check', 'vote', 'claim', 'stance'].includes(topic(kind))) {
        previous.set(actor, { topic: topic(kind), target, role: clause.role });
      }
      // 对照本人的全部报验，含未被批准引用的另一种说法。否认先切断旧报验，
      // 再次明确报验时可恢复；同段内相反的结果不能单靠最后一句定案。
      if (check(kind) && !denied && (clause.mode === 'direct' || clause.mention)) {
        const prior = checks.get(target);
        const conflict = prior && (prior.conflict ? prior.index === index : prior.kind !== kind);
        checks.set(target, { index, kind, conflict });
        if (conflict) change = { topic: 'check', target };
      } else if (change && affectsReports(change)) {
        for (const [seat, prior] of checks) {
          if (refers(change, seat) && (!change.kind || prior.kind === change.kind)) checks.delete(seat);
        }
      }
      if (!change) continue;
      const window = !event.sheriff && !event.lastWord && isExile(clause) && !cast.has(windowKey(event)) &&
        !/昨天|昨日|上(?:一)?轮|第.+天/u.test(clause.body) ? windowKey(event) : null;
      revisions.push({ ...change, index, actor, window, at, clauses });
    }
  }
  // 先匹配撤销范围，再核对同一条原文中的先后。只有原表认可的来源能重新生效。
  function withdrawn(s, accept = () => true) {
    const subject = topic(s.kind);
    const last = revisions.findLast(r => r.actor === s.actor && r.index >= s.eventIndex && accept(r) &&
      refers(r, s.target) && (!r.except || r.except !== s.target) && (!r.kind || r.kind === s.kind) &&
      (subject !== 'vote' || r.window === windowKey(s)) && (subject !== 'claim' || !r.role || r.role === s.role) &&
      (r.topic === 'all' || r.topic === subject || subject === 'check' && affectsReports(r)));
    if (!last || s.eventIndex < last.index) return last;
    const renewed = last.clauses.some((c, i) => i > last.at && confirms(c, s));
    if (!renewed) return last;
  }
  return { sources, revisions, withdrawn };
}

// 只去掉本人已撤回的矛头，以及原文限定为设例或转述的说法，仍保留仅由模型听到的表态。
// 用于判断有没有被集火，不能用于公开举证。
export function standingPressure(table, counts = table.counts) {
  const { signals = [], announced = {}, tentative = {}, statements = [] } = table;
  const { sources, withdrawn } = trackRevisions(table, counts);
  // 同一主张在原文里只以设例或转述出现，且没有别的分句由本人谈到该席，才排除。
  // 只是分句里带有“某人说”并不够：真实发言中这类句子多半仍在表达本人的怀疑，交给模型判断。
  const borrowed = s => {
    const about = (sources.get(s.eventIndex) ?? []).filter(c => c.target === s.target);
    return about.some(c => c.kind === s.kind) && !about.some(c => c.personal);
  };
  // “排除其他可能”“一次口误”之类没说收回什么，公开举证时从严停用，这里不能当作已经不再施压。
  // 同一段内还须在原文找到那句表态并排在撤回之前，只有模型听到时无从判断先后。
  const explicit = s => r => (r.topic !== 'all' || r.targets || retracts.test(r.clauses[r.at].body)) &&
    (r.index !== s.eventIndex || r.clauses.some((c, i) => i < r.at && confirms(c, s)));
  const stands = s => !withdrawn(s, explicit(s)) && !borrowed(s);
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
  const { sources, revisions, withdrawn } = trackRevisions(table, counts);
  const supported = s => sources.get(s.eventIndex)?.some(c => confirms(c, s));
  const rejected = new Set((table.statements ?? []).filter(s => s.actor === s.speaker &&
    (s.mode === 'direct' || s.tentative) &&
    ['claim', 'checkWolf', 'checkGood', 'vote', 'abstain', 'pastVote', 'suspect', 'trust'].includes(s.kind) &&
    !supported(s)));
  if (!revisions.length && !rejected.size) return table;
  const revoked = s => rejected.has(s) ? { index: s.eventIndex } : withdrawn(s);
  const claims = { ...table.claims };
  for (const [actor, role] of Object.entries(claims)) {
    const source = table.statements?.findLast(s => s.actor === Number(actor) && s.actor === s.speaker &&
      s.kind === 'claim' && s.role === role && s.mode === 'direct');
    if (source && revoked(source)) delete claims[actor];
  }
  const votes = table.statements && ([...rejected].some(ownVote) ||
    revisions.some(r => r.window && ['all', 'vote'].includes(r.topic)))
    ? voteCitations(table, revoked) : table;
  const signals = (table.signals ?? []).filter(s => {
    if (s.kind === 'vote') return votes.announced?.[s.actor] === s.target;
    return supported(s) && !revoked(s);
  });
  const statements = votes.statements?.filter(s => !rejected.has(s));
  return { ...votes, statements, signals, claims };
}
