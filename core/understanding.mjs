// 分类器只接触一段公开发言。模型输出一律作为估计，不能创建平台事实。
import { isSeatNumber, twelveSeats } from './board.mjs';
import { claimRoles } from './speech-fields.mjs';
import { citationClauses, exileAnchor, interpret } from './language.mjs';
import { speechTokens } from './seat-text.mjs';
import { check, publicationDay, revokesClaim, revokesReport } from './vote-origin.mjs';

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
  const { text, seat, day, round } = event;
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
  const { statements, intents: current } = interpret([{ type: 'speech', day, round, seat, text }], size);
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
function retracted(acts, kind, target, anchor, night) {
  const scope = intents.has(kind) ? 'vote' : kind === 'good' || kind === 'wolf' ? 'claim' : null;
  if (scope === 'claim' && acts.some(a => a.scope === 'check' &&
      (a.at <= anchor[0] && anchor[0] < a.end || a.at >= anchor[0] && (!a.night || a.night === night) &&
        (publicationDay(a) ?? a.day) === a.day && revokesReport(a, types[kind], target)))) return true;
  return scope !== null && acts.some(a => a.at >= anchor[0] && (!a.target || a.target === target) &&
    (scope === 'claim' ? revokesClaim(a, 'SEER') : a.scope === scope));
}

// 双狼训练和推理可直接调用 observations，未必带入整桌的显式动作。
// 按锚点所在分句和后续本人动作核对，不能从撤回之后的同目标新表态借证据。
function voteContext(clauses, clause, seat, target) {
  if (clause.voteHead) return 'insufficientSupport';
  if (clause.scope === 'vote' && clause.mode === 'direct') return 'withdrawn';
  const stated = clause.kind === 'vote' && clause.target === target;
  if (stated && (clause.actor !== seat || clause.mode !== 'conditional' && !clause.personal)) return 'quotation';
  for (const next of clauses) {
    if (next.start <= clause.start || !next.personal || next.mode !== 'direct' || next.ballot) continue;
    if (next.scope === 'vote' && (!next.target || next.target === target) ||
        next.redirect && next.target !== target) return 'withdrawn';
  }
  if (stated && clause.mode === 'conditional') return 'conditional';
}

export function observations(matches, event, size, acts = []) {
  return readMatches(matches, event, size, acts, false);
}

function readMatches(matches, event, size, acts, claimHistory) {
  const { seat, text, lastWord } = event;
  verify(Array.isArray(matches) && isSeatNumber(seat, size) && typeof text === 'string');
  // 分项模型关闭票向通道时，无须为纯身份、查验或立场候选再次分句。
  const accepts = matches.some(m => modifiers.has(m?.kind) || intents.has(m?.kind)) && exileAnchor(event, size);
  const distinct = new Map();
  let tokens, clauses;
  function anchoredSeat(target, [start, end]) {
    tokens ??= speechTokens(text, size);
    return tokens.find(t => t.target === target && t.start === start &&
      (end === t.end || end === t.end + 1 && text[t.end] === '号'));
  }
  const limited = new Map();
  const uncertain = new Set();
  for (const m of matches) {
    verify(m && typeof m.kind === 'string');
    const { kind, target, anchor, score, source, demoted, relationScore } = m;
    verify(m.conditional === undefined || m.conditional === true && intents.has(kind));
    let { withheld } = m;
    let conditionalVote = false;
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
    // 按原文位置对齐本次提及。只有本人、同一对象且方向一致才能沿用夜次。
    // 被规则判为引文、旧局或计划的原话，不能再由模型补成当前查验。
    const stance = kind === 'suspect' || kind === 'trust';
    const checking = check(types[kind]);
    const report = (checking || stance) && acts.find(a => check(a.kind) && a.target === target &&
      a.at <= anchor[0] && anchor[1] <= a.end);
    // 即便规则不认识省略动作的说法，原文所在分句仍有可核对的主体和语境。
    // 只约束本次提及，别处独立的本人判断和本局声明仍可被模型识别。
    if (checking || claim || stance || intents.has(kind)) {
      clauses ??= citationClauses(event, size);
      let clause = clauses.find(c => c.start <= anchor[0] && anchor[1] <= c.end);
      // 序列模型以整段为身份锚点。只在对应角色的所有提及均被排除时拦截，
      // 不借无关的本人发言解除限制，也不让旧局的语境覆盖同段本局自述。
      if (claim && !clause && anchor[0] === 0 && anchor[1] === text.length) {
        const mentions = clauses.filter(c => c.namedRoles?.has(kind));
        clause = mentions.find(c => c.personal || c.selfRole === kind) ?? mentions[0];
      }
      // 已定位到另一人的票意不能再预测为本人的票。条件表态与同段其他提及分别处理。
      if (intents.has(kind) && !withheld) {
        // 两种模型的锚点都指向完整席号。未声明来源的旧分类器可能给整句区间。
        const token = anchoredSeat(target, anchor);
        if (source && !token) withheld = 'insufficientSupport';
        else if (token && clause) {
          const context = voteContext(clauses, clause, seat, target);
          if (context === 'conditional') conditionalVote = true;
          else withheld = context;
        }
      }
      // 没有身份历史时，转述仍可保留原有的单方估计。已有本人表态或撤回时，
      // 非本人片段只能留在审计里，不能替换或恢复该席的声明。
      const tied = checking || claim && (clause?.actor === seat || claimHistory && clause) ||
        stance && /验|查杀|金水/u.test(clause?.body);
      if (tied && !clause?.personal && !(claim && clause?.selfRole === kind)) withheld = 'quotation';
      else if (tied && (clause.mode === 'denied' || clause.mention?.denied)) withheld = 'denied';
    }
    let night;
    if (report && !withheld) {
      if (report.mode !== 'direct') withheld = 'quotation';
      else if (stance) withheld = 'duplicate';
      else if (report.night) {
        const token = anchoredSeat(target, anchor);
        if (token && !/^[夜晚]/u.test(text.slice(token.end).trimStart()) && report.kind === types[kind]) night = report.night;
        else withheld = 'insufficientSupport';
      }
    }
    if (!withheld && retracted(acts, kind, target, anchor, night)) withheld = 'withdrawn';
    // 先按声称的夜次保留不同查验，避免冻结一夜时连同一目标的其他夜次一起丢掉。
    const when = night ? '-' + night : '';
    const key = kind + '-' + target + when;
    const existing = distinct.get(key);
    // 同一目标的条件后件不能给另一句背书。两处均命中时优先采用独立的本人表态。
    if (existing && (withheld || !existing.withheld && (!existing.conditional || conditionalVote))) {
      for (const s of actors) existing.actors.add(s);
      continue;
    }
    distinct.set(key, { kind, target, anchor, score, actors, ...(night && { night }),
      slot: group(kind, target, claim) + when, source, withheld, demoted, relationScore,
      ...(conditionalVote && { conditional: true }),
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
    if (!intents.has(m.kind) || m.withheld || !m.conditional && !uncertain.has(m.target)) continue;
    m.conditional = true;
    if (m.kind === 'vote') Object.assign(m, { kind: 'lean', demoted: true });
  }
  const groups = new Map();
  for (const m of distinct.values()) if (!m.withheld) groups.set(m.slot, (groups.get(m.slot) ?? 0) + 1);
  return [...distinct.values()].map(({ checkSpeaker, separateMentions, ...m }) => {
    const places = intents.has(m.kind) && limited.get(m.target) || [];
    const blocked = places.length > 0 && !(separateMentions && !m.demoted && places.every(p => p && !overlaps(p, m.anchor)));
    const span = checkSpeaker && blocked && m.kind === 'vote' ? speakerSpan(m, matches, event, size) : null;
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
    cursor = at + source.length;
    const claim = s.kind === 'claim' && (s.mode === 'direct' || s.mode === 'denied');
    const undo = s.mode === 'direct' && (s.scope === 'claim' || s.scope === 'vote' || s.scope === 'check');
    const direction = ruleVotes && (s.kind === 'vote' || s.kind === 'pastVote' || s.scope === 'vote');
    if (!direction && !check(s.kind) && (s.ballot || s.actor !== s.speaker || !claim && !undo)) continue;
    if (!acts.has(current)) acts.set(current, []);
    acts.get(current).push({ ...s, at, end: cursor, ...(s.scope === 'check' && { source }) });
  }
  return acts;
}

function applyClaims(claims, seat, acts) {
  for (const act of acts) {
    if (act.kind === 'claim' && act.mode === 'direct') claims[seat] = act.role;
    else if (revokesClaim(act, claims[seat])) delete claims[seat];
  }
}

export function interpretEstimates(events, classify, size, rules = interpret(events, size)) {
  verify(classify.boardSize === undefined || classify.boardSize === size);
  const statements = [];
  const claims = {};
  const ruleVotes = size === twelveSeats.length && classify.voteSource === 'rules';
  const explicit = explicitActs(events, rules.statements, ruleVotes);
  const claimHistory = new Set();
  for (const [eventIndex, event] of events.entries()) {
    if (event.type !== 'speech') continue;
    const { seat, text, day, round, lastWord = false } = event;
    const matches = classify({ seat, text, lastWord });
    const acts = explicit.get(eventIndex) ?? [];
    // 整段只按明确的身份动作更新声明，模型猜测留在审计里。与 activeDeclarations 一致。
    const explicitClaim = acts.some(a => a.kind === 'claim' || a.scope === 'claim');
    // 撤回先作用于此前的发言。本段中撤回之前的候选已在 observations 标记。
    for (const { at, end, ...act } of acts) if (!check(act.kind)) statements.push(act);
    if (explicitClaim) claimHistory.add(seat);
    for (const item of readMatches(matches, event, size, acts, claimHistory.has(seat))) {
      const { kind: label, target, anchor, score, conflict } = item;
      const kind = item.slot === 'claim' ? 'claim' : types[label] ?? 'vote';
      const result = { speaker: seat, actor: seat, day, eventIndex, kind, mode: 'uncertain',
        target: target || null, estimate: { label, score, anchor: [...anchor] } };
      if (round != null) result.round = round;
      if (item.night) result.night = item.night;
      if (conflict) result.estimate.conflict = true;
      if (item.speakerSpan) result.estimate.speakerSpan = item.speakerSpan;
      if (item.source) result.estimate.source = item.source;
      if (item.relationScore !== undefined) result.estimate.relationScore = item.relationScore;
      if (item.withheld) result.estimate.withheld = item.withheld;
      if (item.demoted) result.estimate.demoted = true;
      if (item.conditional) result.estimate.conditional = true;
      if (kind === 'claim') {
        result.role = label;
        if (!explicitClaim && !item.withheld) {
          if (conflict) delete claims[seat];
          else claims[seat] = label;
        }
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
  const same = s => [s.eventIndex, s.kind, s.target, s.night].join('-');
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
    else if (s.kind === 'vote' && s.mode !== 'reported' && withheld !== 'duplicate') {
      // 只有规则也确认转述时，才不因这条模型候选取消先前的本人承诺。
      if (withheld === 'quotation' && rules.statements.some(r => r.mode === 'reported' &&
          r.actor !== r.speaker && same(r) === same(s))) continue;
      at(s.eventIndex).unsettled = s;
    }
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
