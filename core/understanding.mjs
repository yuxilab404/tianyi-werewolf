// 分类器只接触一段公开发言。模型输出一律作为估计，不能创建平台事实。
import { isSeatNumber } from './board.mjs';
import { claimRoles } from './speech-fields.mjs';
import { interpret } from './language.mjs';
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
  const last = statements.findLast(s => s.actor === seat &&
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

export function observations(matches, { seat, text, lastWord }, size) {
  verify(Array.isArray(matches) && isSeatNumber(seat, size) && typeof text === 'string');
  const distinct = new Map();
  const groups = new Map();
  const limited = new Set();
  for (const m of matches) {
    verify(m && typeof m.kind === 'string');
    const { kind, target, anchor, score, source, withheld, relationScore } = m;
    verify(source === undefined || source === 'sequence' || source === 'relations');
    verify(withheld === undefined || intents.has(kind) &&
      (withheld === 'quotation' || withheld === 'insufficientSupport' || withheld === 'conditional' || withheld === 'denied'));
    verify(relationScore === undefined || Number.isFinite(relationScore) && relationScore >= 0 && relationScore <= 1);
    const vote = modifiers.has(kind) || intents.has(kind);
    const claim = claimRoles(size).includes(kind);
    verify(Number.isFinite(score) && Array.isArray(anchor) && anchor.length === 2 &&
      anchor.every(Number.isSafeInteger) && anchor[0] >= 0 && anchor[0] < anchor[1] && anchor[1] <= text.length &&
      (claim ? target === 0 : isSeatNumber(target, size) && (vote || Object.hasOwn(types, kind))));
    verify(m.checkSpeaker === undefined || m.checkSpeaker === true &&
      kind === 'vote' && source === 'sequence' && !withheld);
    const actors = attributed(m, seat, size);
    if (lastWord && vote || target === seat && (kind === 'suspect' || kind === 'trust')) continue;
    if (modifiers.has(kind)) limited.add(target);
    const key = kind + '-' + target;
    const existing = distinct.get(key);
    if (existing && (!existing.withheld || withheld)) {
      for (const s of actors) existing.actors.add(s);
      continue;
    }
    const slot = group(kind, target, claim);
    if (!withheld) groups.set(slot, (groups.get(slot) ?? 0) + 1);
    distinct.set(key, { kind, target, anchor, score, actors, slot, source, withheld, relationScore,
      ...(m.checkSpeaker && { checkSpeaker: true }) });
  }
  return [...distinct.values()].map(({ checkSpeaker, ...m }) => {
    const blocked = intents.has(m.kind) && limited.has(m.target);
    const span = checkSpeaker && blocked ? speakerSpan(m, matches, { seat, text }, size) : null;
    const conflict = !m.withheld && groups.get(m.slot) > 1 || (blocked && !span);
    return { ...m, conflict, ...(span && { speakerSpan: span }) };
  });
}

export function interpretEstimates(events, classify, size) {
  verify(classify.boardSize === undefined || classify.boardSize === size);
  const statements = [];
  const claims = {};
  for (const [eventIndex, event] of events.entries()) {
    if (event.type !== 'speech') continue;
    const { seat, text, day, round, lastWord = false } = event;
    const matches = classify({ seat, text, lastWord });
    for (const item of observations(matches, event, size)) {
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
  }
  return { statements, claims };
}
