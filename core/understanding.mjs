// 分类器只接触一段公开发言。模型输出一律作为估计，不能创建平台事实。
import { isSeatNumber, twelveSeats } from './board.mjs';
import { claimRoles } from './speech-fields.mjs';
import { exileAnchor, interpret } from './language.mjs';
import { speechTokens } from './seat-text.mjs';

const types = { good: 'checkGood', wolf: 'checkWolf', save: 'save', poison: 'poison',
  suspect: 'suspect', trust: 'trust' };
const modifiers = new Set(['conditional', 'reported', 'denied', 'withdraw']);
const intents = new Set(['vote', 'lean']);

function verify(ok) {
  if (!ok) throw new Error('INVALID_SEMANTIC_RESULT');
}

function attributed(match, speaker, size) {
  const { kind, target, owners = [], owner } = match;
  const valid = n => kind === 'reported' && isSeatNumber(n, size) && n !== speaker;
  verify(Array.isArray(owners));
  const actors = new Set();
  if (owner != null) {
    verify(valid(owner));
    actors.add(owner);
  }
  for (const pair of owners) {
    verify(Array.isArray(pair) && pair.length === 2 && valid(pair[0]) && pair[1] === target);
    actors.add(pair[0]);
  }
  return actors;
}

// 一次事件中的重复提及合并。同一目标的相反立场和查验、多个身份或票向不能因遍历顺序定案。
function group(kind, target, claim) {
  if (claim) return 'claim';
  if (intents.has(kind)) return 'intent';
  if (kind === 'good' || kind === 'wolf') return 'check-' + target;
  if (kind === 'suspect' || kind === 'trust') return 'stance-' + target;
  return kind + '-' + target;
}

const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];

// 只在两路估计对同一目标产生冲突时调用。整段核对归属和最后表态，
// 不把从句单独送去解析，否则引述中的“我”可能被误认为本席。
function speakerSpan(vote, matches, event, size) {
  const { text, seat } = event;
  const { target, anchor } = vote;
  const limits = matches.filter(m => m.target === target && modifiers.has(m.kind));
  if (limits.some(m => m.kind !== 'reported') ||
      matches.filter(m => intents.has(m.kind) && !m.withheld).length !== 1) return;
  const tokens = speechTokens(text, size).filter(t => t.target === target);
  // 序列模型锚定席号，关系模型也可能包含紧随其后的“号”。
  const complete = ([start, end]) => tokens.some(t => start === t.start &&
    (end === t.end || end === t.end + 1 && text[t.end] === '号'));
  if (!complete(anchor) || !limits.every(m => complete(m.anchor) &&
      (m.anchor[1] <= anchor[0] || m.anchor[0] >= anchor[1]))) return;
  const { statements, intents: current } = interpret([{ type: 'speech', day: 1, seat, text }], size);
  const last = statements.findLast(s => !s.ballot && s.actor === seat &&
    (s.kind === 'vote' || s.kind === 'pastVote' || s.scope === 'vote'));
  if (current[seat] !== target || last?.kind !== 'vote' || last.mode !== 'direct' || last.target !== target) return;
  const begin = text.indexOf(last.source);
  const end = begin + last.source.length;
  if (begin < 0 || begin !== text.lastIndexOf(last.source) || begin > anchor[0] || end < anchor[1]) return;
  // 冒号、逗号、单独换行和栏目都可能延续前面的引述或条件。
  const prefix = text.slice(0, begin).trimEnd();
  const plan = '【行动计划】';
  const before = prefix.endsWith(plan) ? prefix.slice(0, -plan.length).trimEnd() : prefix;
  if (before && !/[。！？!?；;]$/.test(before)) return;
  return [begin, end];
}

// 本人在说完某个判断之后明确撤回，前面的候选只留作审计。
function retracted(acts, kind, target, anchor, sheriff) {
  const scope = intents.has(kind) ? 'vote' : kind === 'good' || kind === 'wolf' ? 'claim' : null;
  return scope !== null && acts.some(a => a.at >= anchor[0] && (!a.target || a.target === target) &&
    (a.scope === scope || sheriff && scope === 'claim' && a.kind === 'claim' && a.role === 'SEER' && a.mode === 'denied'));
}

export function observations(matches, event, size, acts = []) {
  const { seat, text, lastWord } = event;
  verify(Array.isArray(matches) && isSeatNumber(seat, size) && typeof text === 'string');
  const accepts = exileAnchor(event, size);
  const distinct = new Map();
  const limited = new Map();
  const uncertain = new Set();
  for (const m of matches) {
    verify(m && typeof m.kind === 'string');
    const { kind, target, anchor, score, source, demoted, relationScore } = m;
    verify(m.conditional === undefined || m.conditional === true && intents.has(kind));
    let { withheld } = m;
    verify(source === undefined || source === 'sequence' || source === 'relations');
    verify(withheld === undefined || intents.has(kind) &&
      (withheld === 'quotation' || withheld === 'insufficientSupport' || withheld === 'denied'));
    verify(demoted === undefined || demoted === true && kind === 'lean');
    verify(relationScore === undefined || Number.isFinite(relationScore) && relationScore >= 0 && relationScore <= 1);
    const vote = modifiers.has(kind) || intents.has(kind);
    const claim = claimRoles(size).includes(kind);
    verify(Number.isFinite(score) && Array.isArray(anchor) && anchor.length === 2 &&
      anchor.every(Number.isSafeInteger) && anchor[0] >= 0 && anchor[0] < anchor[1] && anchor[1] <= text.length &&
      (claim ? target === 0 : isSeatNumber(target, size) && (vote || Object.hasOwn(types, kind))));
    verify(m.checkSpeaker === undefined || m.checkSpeaker === true &&
      kind === 'vote' && source === 'sequence' && !withheld);
    verify(m.separateMentions === undefined || m.separateMentions === true &&
      intents.has(kind) && source === 'sequence' && !withheld);
    const actors = attributed(m, seat, size);
    if (lastWord && vote || target === seat && (kind === 'suspect' || kind === 'trust')) continue;
    // 先隔离票种再合并同席候选，警选中的否定、撤票不能撤销另一处放逐票。
    if (vote && accepts && !accepts(target, anchor)) continue;
    if (m.conditional || kind === 'conditional') uncertain.add(target);
    if (modifiers.has(kind) && kind !== 'conditional') {
      // 序列模型给出转述所在的那次提及。关系模型只给最像票意的提及，不能证明两处分开。
      const place = kind === 'reported' && source === 'sequence' ? anchor : null;
      limited.set(target, [...limited.get(target) ?? [], place]);
    }
    if (!withheld && retracted(acts, kind, target, anchor, event.sheriff)) withheld = 'withdrawn';
    const key = kind + '-' + target;
    const existing = distinct.get(key);
    if (existing && (!existing.withheld || withheld)) {
      for (const s of actors) existing.actors.add(s);
      continue;
    }
    distinct.set(key, { kind, target, anchor, score, actors, slot: group(kind, target, claim), source, withheld, demoted, relationScore,
      ...(m.checkSpeaker && { checkSpeaker: true }), ...(m.separateMentions && { separateMentions: true }) });
  }
  // 定票和倾向指向同一席时方向一致，只交付较强的一条。同分按倾向处理。
  for (const vote of distinct.values()) {
    const lean = vote.kind === 'vote' && distinct.get('lean-' + vote.target);
    if (!lean || vote.withheld || lean.withheld) continue;
    (vote.score > lean.score ? lean : vote).withheld = 'duplicate';
  }
  // 附条件的票意说明想投谁，但不是承诺。只作倾向，公开举证时不算两路一致。
  for (const m of distinct.values()) {
    if (!intents.has(m.kind) || m.withheld || !uncertain.has(m.target)) continue;
    m.conditional = true;
    if (m.kind === 'vote') Object.assign(m, { kind: 'lean', demoted: true });
  }
  const groups = new Map();
  for (const m of distinct.values()) if (!m.withheld) groups.set(m.slot, (groups.get(m.slot) ?? 0) + 1);
  return [...distinct.values()].map(({ checkSpeaker, separateMentions, ...m }) => {
    const places = intents.has(m.kind) && limited.get(m.target) || [];
    const blocked = places.length > 0 && !(separateMentions && !m.demoted && places.every(p => p && !overlaps(p, m.anchor)));
    const span = checkSpeaker && blocked && m.kind === 'vote' ? speakerSpan(m, matches, { seat, text }, size) : null;
    const conflict = !m.withheld && groups.get(m.slot) > 1 || (blocked && !span);
    return { ...m, conflict, ...(span && { speakerSpan: span }) };
  });
}

// 规则只补充句式封闭的本人表态：自称或否认身份、退水、弃票和撤票。
// 十二席若未启用票向通道，则同时保留原规则的完整票意和修饰，不把它们伪装成模型估计。
function explicitActs(events, statements, ruleVotes) {
  const acts = new Map();
  let current, cursor;
  for (const { source, ...s } of statements) {
    if (s.eventIndex !== current) {
      current = s.eventIndex;
      cursor = 0;
    }
    const at = Math.max(cursor, events[current].text.indexOf(source, cursor));
    cursor = at;
    const claim = s.kind === 'claim' && (s.mode === 'direct' || s.mode === 'denied');
    const undo = s.mode === 'direct' && (s.scope === 'claim' || s.scope === 'vote');
    const direction = ruleVotes && (s.kind === 'vote' || s.kind === 'pastVote' || s.scope === 'vote');
    if (!direction && (s.ballot || s.actor !== s.speaker || !claim && !undo)) continue;
    if (!acts.has(current)) acts.set(current, []);
    acts.get(current).push({ ...s, at });
  }
  return acts;
}

function applyClaims(claims, seat, acts) {
  for (const { kind, mode, role, scope } of acts) {
    if (kind === 'claim' && mode === 'direct') claims[seat] = role;
    else if (scope === 'claim' || kind === 'claim' && claims[seat] === role) delete claims[seat];
  }
}

export function interpretEstimates(events, classify, size, rules = interpret(events, size)) {
  verify(classify.boardSize === undefined || classify.boardSize === size);
  const statements = [];
  const claims = {};
  const ruleVotes = size === twelveSeats.length && classify.voteSource === 'rules';
  const explicit = explicitActs(events, rules.statements, ruleVotes);
  for (const [eventIndex, event] of events.entries()) {
    if (event.type !== 'speech') continue;
    const { seat, text, day, round, lastWord = false } = event;
    const matches = classify({ seat, text, lastWord });
    const acts = explicit.get(eventIndex) ?? [];
    // 撤回先作用于此前的发言。本段中撤回之前的候选已在 observations 标记。
    for (const { at, ...act } of acts) statements.push(act);
    for (const item of observations(matches, event, size, acts)) {
      const { kind: label, target, anchor, score, conflict } = item;
      const kind = item.slot === 'claim' ? 'claim' : types[label] ?? 'vote';
      const result = { speaker: seat, actor: seat, day, eventIndex, kind, mode: 'uncertain',
        target: target || null, estimate: { label, score, anchor: [...anchor] } };
      if (round != null) result.round = round;
      if (conflict) result.estimate.conflict = true;
      if (item.speakerSpan) result.estimate.speakerSpan = item.speakerSpan;
      if (item.source) result.estimate.source = item.source;
      if (item.relationScore !== undefined) result.estimate.relationScore = item.relationScore;
      if (item.withheld) result.estimate.withheld = item.withheld;
      if (item.demoted) result.estimate.demoted = true;
      if (item.conditional) result.estimate.conditional = true;
      if (kind === 'claim') {
        result.role = label;
        if (conflict) delete claims[seat];
        else claims[seat] = label;
      } else if (modifiers.has(label)) {
        result.mode = label;
        if (label === 'reported') {
          const owners = [...item.actors].sort((a, b) => a - b);
          result.actor = owners.length === 1 ? owners[0] : null;
          result.estimate.owners = owners;
        }
        if (label === 'withdraw') result.scope = 'vote';
      } else if (kind === 'vote' && !conflict && !item.withheld) {
        result.tentative = true;
      }
      statements.push(result);
    }
    applyClaims(claims, seat, acts);
  }
  return { statements, claims, ...(ruleVotes && { voteSource: 'rules' }) };
}

// 已启用模型的票向、查验和立场，须与规则在同一段发言里给出相同判断才可公开引用。
// 任一方看到新的本人票意而两方不一致时，旧承诺作废，不能据此指称某人改票。
const checked = new Set(['vote', 'checkGood', 'checkWolf', 'suspect', 'trust']);
export function corroborate(rules, estimated) {
  const same = s => [s.eventIndex, s.kind, s.target].join('-');
  const agreed = new Set();
  // 模型只认倾向时，不能印证规则读出的确定承诺。
  const committed = new Set();
  const byEvent = new Map();
  // 不一致的票意只撤回它之前的承诺，之后双方认可的新表态照常成立。
  // 失去引用资格是系统的判断，不能冒充玩家主动撤票。它只清理已有方向，不作立场证据。
  const invalidate = ({ speaker, day, round, eventIndex }) => ({ day, eventIndex, speaker, actor: speaker, target: null,
    kind: 'invalidate', mode: 'uncertain', scope: 'vote', ...(round != null && { round }) });
  const at = index => {
    if (!byEvent.has(index)) byEvent.set(index, { kept: [], unsettled: null });
    return byEvent.get(index);
  };
  for (const s of estimated.statements) {
    if (!s.estimate) continue;
    const { conflict, withheld, conditional } = s.estimate;
    if (s.mode === 'uncertain' && !conflict && !withheld && !conditional) {
      agreed.add(same(s));
      if (s.estimate.label === 'vote') committed.add(same(s));
    }
    else if (s.kind === 'vote' && s.mode !== 'reported' && withheld !== 'duplicate') at(s.eventIndex).unsettled = s;
  }
  for (const s of estimated.statements) {
    if (s.estimate && s.kind === 'vote' && agreed.has(same(s))) at(s.eventIndex).unsettled ??= s;
  }
  for (const s of rules.statements) {
    const entry = at(s.eventIndex);
    const firm = !s.ballot && checked.has(s.kind) && s.actor === s.speaker && (s.mode === 'direct' || s.tentative);
    const support = s.kind === 'vote' && !s.tentative ? committed : agreed;
    if (!firm || support.has(same(s)) || s.kind === 'vote' && estimated.voteSource === 'rules') entry.kept.push(s);
    else if (s.kind === 'vote') entry.kept.push(invalidate(s));
  }
  // 模型一侧的不一致没有可比的先后位置，只用来作废更早发言中的承诺。
  const statements = [...byEvent].sort(([a], [b]) => a - b)
    .flatMap(([, { kept, unsettled }]) => unsettled ? [invalidate(unsettled), ...kept] : kept);
  return { statements, claims: rules.claims };
}
