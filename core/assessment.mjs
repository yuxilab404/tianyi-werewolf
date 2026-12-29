import { isExile } from './ballot-scope.mjs';
import { comparisonBallots } from './stance-evidence.mjs';
import { claimPosition } from './claim-position.mjs';
import { contrastAnswer } from './ballot-impact.mjs';
import { currentOpinion } from './questions.mjs';

// 评价的对象可能和本轮行动目标不同。这里只读经公开引用核验的记录，不读身份估计或技能。
const isCheck = s => s.kind === 'checkWolf' || s.kind === 'checkGood';
const report = s => `${s.actor}号报${s.target}号${s.kind === 'checkWolf' ? '查杀' : '金水'}`;
const roleName = { SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', GUARD: '守卫' };
const voteAt = b => `第${b.day}天${b.round === 2 ? '复投' : b.round === 1 ? '首投' : ''}`;
const cast = b => b.target === null ? '弃票' : `投了${b.target}号`;
const direct = (s, actor) => s.speaker === actor && s.actor === actor && s.mode === 'direct';
const applies = (s, relation) => !relation ||
  s.actor === relation.actor && s.target === relation.target && s.kind === relation.kind;

function confirmed(s, statements) {
  // 撤回、相反说法和重报次序已经由引用层逐句核准。这里只复核原始来源确为本人直述。
  return statements.some(o => direct(o, s.actor) && o.target === s.target &&
    o.eventIndex === s.eventIndex && o.kind === s.kind);
}

function reportAssessment(s, reports, signals, ballots) {
  const claim = report(s);
  const other = reports.findLast(o => o.target === s.target && o.actor !== s.actor && o.kind !== s.kind);
  if (other) {
    // 同一目标的冲突是一个争点。按结论和发言时间归并，问谁都只引用各自最近的公开报验。
    const latest = new Map(reports.filter(o => o.target === s.target).map(o => [o.actor, o]));
    const signed = [...latest.values()].sort((a, b) =>
      Number(a.kind === 'checkGood') - Number(b.kind === 'checkGood') || a.eventIndex - b.eventIndex);
    const both = signed.map(report).join('，');
    return { kind: 'conflict', fact: both, reportTarget: s.target, signed: signed.map(o => o.actor),
      eventIndices: signed.map(o => o.eventIndex),
      text: [both + '，两边说法相反。我会先比对他们各自选验的理由。', both + '，两边说法冲突。'] };
  }
  const promise = signals.find(o => o.actor === s.actor && o.kind === 'vote' && o.target === s.target);
  const actual = ballots.findLast(b => b.actor === s.actor && b.target === s.target && b.eventIndex > s.eventIndex);
  if (s.kind === 'checkGood' && (actual || promise)) {
    const contrast = actual ? `${voteAt(actual)}却${cast(actual)}` : `却说要投${s.target}号`;
    const pair = claim + '，' + contrast;
    return { kind: 'vote-against-report', fact: pair, reportTarget: s.target, eventIndices: [s.eventIndex, (actual ?? promise).eventIndex],
      text: [pair + '。我会先核对他为什么投自己的金水。', pair + '，这点存疑。'] };
  }
  if (actual) {
    const pair = claim + '，' + voteAt(actual) + '确实' + cast(actual);
    return { kind: 'followed-report', fact: pair, reportTarget: s.target, eventIndices: [s.eventIndex, actual.eventIndex],
      text: [pair + '。他的票和说法一致，身份还需要别的证据。', pair + '，言票一致。'] };
  }
  return { kind: 'report', fact: claim, reportTarget: s.target, eventIndices: [s.eventIndex],
    text: [claim + '。我还要核对他为什么选这个人验，单凭报验定不了身份。', claim + '，仅凭这句还难定性。'] };
}

function evaluate(actor, relation, evidence, signals, self) {
  const { statements, claims } = evidence;
  const ballots = evidence.ballots.filter(isExile);
  const reports = signals.filter(isCheck);
  const s = reports.findLast(o => o.actor === actor && applies(o, relation));
  if (relation) return s && reportAssessment(s, reports, signals, ballots);
  const changed = ballots.findLast(b => b.actor === actor && b.promised && b.promised !== b.target &&
    Number.isInteger(b.promiseEventIndex) && b.promiseEventIndex < b.eventIndex &&
    statements.some(o => direct(o, actor) && o.kind === 'vote' && o.eventIndex === b.promiseEventIndex &&
      o.target === b.promised && !o.sheriff && !o.ballot));
  if (changed) {
    const pair = `${actor}号${voteAt(changed)}说投${changed.promised}号，实际${cast(changed)}`;
    return { kind: 'switch', fact: pair, eventIndices: [changed.promiseEventIndex, changed.eventIndex],
      text: [pair + '。我想先听改票理由，不能只凭这次变化把他认作狼。', pair + '，改票理由值得核对。'] };
  }
  if (s) return reportAssessment(s, reports, signals, ballots);
  const role = claims[actor];
  if (Object.hasOwn(roleName, role)) {
    const own = statements.findLast(o => direct(o, actor) && o.kind === 'claim' && o.role === role);
    const rival = statements.findLast(o => o.actor !== self && o.actor !== actor && direct(o, o.actor) &&
      o.kind === 'claim' && o.role === role && claims[o.actor] === role);
    if (own && rival) {
      const pair = `${actor}号和${rival.actor}号都自称${roleName[role]}`;
      return { kind: 'rival', fact: pair, eventIndices: [own.eventIndex, rival.eventIndex],
        text: [pair + '。这个身份只有一张，我会对照两人的发言顺序和理由。', pair + '，两人不能都是真的。'] };
    }
  }
  const position = signals.findLast(o => o.actor === actor && ['vote', 'suspect', 'trust'].includes(o.kind));
  if (position) {
    const verb = { vote: '说要投', suspect: '怀疑', trust: '相信' }[position.kind];
    const stance = `${actor}号${verb}${position.target}号`;
    return { kind: 'position', fact: stance, position: position.kind, other: position.target, eventIndices: [position.eventIndex],
      text: [stance + '。光有表态还定不了身份，我想听他给出具体理由。', stance + '，仅此难定性。'] };
  }
}

// 同一个争点只交付一次。对立报验同时核对两位发言者、目标和实际出处，
// 两段话包含多晚查验时不能只按出处合并。
function sharesBasis(plan, subject, proof) {
  const { stance, target, point } = plan;
  const { kind, eventIndices, reportTarget, signed } = proof;
  if (stance?.basis) {
    const same = stance.drivers.includes(kind) && reportTarget === stance.reportTarget;
    const accused = kind === 'report' && stance.drivers.includes('accused') &&
      point?.by === subject && target === reportTarget;
    if (same && kind === 'conflict') return stance.evidenceRefs.every(i => eventIndices.includes(i));
    return (same || accused) && new Set(eventIndices).size === stance.evidenceRefs.length &&
      eventIndices.every(i => stance.evidenceRefs.includes(i));
  }
  if (!point) return false;
  if (kind === 'conflict' && point.kind === 'conflict') {
    return reportTarget === target && signed.includes(point.by) && signed.includes(point.against);
  }
  if (kind === 'report' && point.kind === 'accused') return subject === point.by && reportTarget === target;
  if (kind === 'switch' && point.kind === 'switch') {
    return subject === target && eventIndices[0] === point.promiseEventIndex && eventIndices[1] === point.eventIndex;
  }
  if (kind !== 'position') return false;
  if (point.kind === 'pressure') return subject === point.by && proof.other === target &&
    proof.position === point.position && eventIndices[0] === point.eventIndex;
  return subject === target && proof.position === point.kind && proof.other === point.other;
}

// 只回答提问所指的关系。提问者给出的前提不能充当报验、站边或投票证据。
function positionAnswer(q, plan, evidence, signals, view, sources) {
  const position = view && claimPosition(q, plan, evidence, signals, view, sources);
  if (position) return position;
  const [a, b] = q.aspect === 'comparison' ? q.about.toSorted((x, y) => x - y) : q.about ?? [];
  const proof = (fact, text, rows = []) => ({ kind: q.aspect, fact,
    eventIndices: rows.map(r => r.eventIndex), text: [text] });
  if (q.aspect === 'counterclaim') {
    const claims = evidence.statements.filter(s => direct(s, s.actor) && s.kind === 'claim' &&
      s.role === 'SEER' && evidence.claims[s.actor] === s.role);
    const names = [...new Set(claims.map(c => c.actor))].map(seat => seat + '号').join('、');
    const text = names ? '我能核实的公开跳预有' + names + '。' : '我暂时核不准有谁对跳。';
    return proof(text, text, claims);
  }
  if (q.aspect === 'comparison') {
    const votes = comparisonBallots(evidence);
    const contrast = contrastAnswer(plan, q.about, sources, votes);
    if (contrast) return contrast;
    const left = votes.findLast(v => v.actor === a &&
      votes.some(o => o.actor === b && o.day === v.day && o.round === v.round));
    const right = left && votes.findLast(v => v.actor === b && v.day === left.day && v.round === left.round);
    const pair = a + '号和' + b + '号';
    const focus = plan.stance?.strength === 'attention' && q.about.includes(plan.target)
      ? '我优先核对' + plan.target + '号的理由，' : '';
    if (!right) return proof(pair, pair + '缺少同轮放逐票对照，' + focus + '仅凭点名不能定性。');
    const fact = voteAt(left) + (left.target === right.target ? pair + '都' + cast(left) :
      a + '号' + cast(left) + '，' + b + '号' + cast(right));
    // 两席比较和本轮判断指向同一张放逐票时，只交付一次。排序由决策层给出，
    // 按同日同轮补齐被投者自己的实投，不能把同票当成阵营相同或先发制人的证据。
    const { stance, target, self } = plan;
    const exile = stance?.exile;
    if (exile && stance.suspicion === target && q.about.includes(target) && !q.about.includes(self) &&
        q.about.every(s => stance.suspicionSeats?.includes(s)) && stance.evidenceRefs.includes(exile.eventIndex) &&
        left.day === exile.day && left.round === exile.round && left.target === exile.seat &&
        right.target === exile.seat && !q.about.includes(exile.seat) &&
        Math.max(left.eventIndex, right.eventIndex) < exile.eventIndex &&
        [left, right].some(v => v.actor === target && stance.evidenceRefs.includes(v.eventIndex))) {
      const outgoing = votes.find(v => v.actor === exile.seat && v.day === left.day && v.round === left.round);
      const rows = [left, right];
      let detail = fact;
      if (outgoing && q.about.includes(outgoing.target)) {
        rows.push(outgoing);
        detail += `，${exile.seat}号投了${outgoing.target}号`;
      }
      const subject = `${exile.seat}号随后被放逐`;
      const opinion = `两人里我更怀疑${target}号，不能凭同票把两人都定狼。`;
      rows.push(exile);
      const result = proof(detail + '，' + subject, detail + '。' + subject + '。' + opinion, rows);
      result.text.push(fact + '，' + subject + '。' + opinion);
      result.shared = true;
      result.suspicion = target;
      return result;
    }
    return proof(fact, fact + '。' + focus + '仅凭这轮票型还不能定狼。', [left, right]);
  }
  if (q.aspect === 'scope' || q.aspect === 'frameworks') {
    const what = b ? a + '号和' + b + '号的框架' : a + '号的范围';
    return proof(what, what + (b ? '我分开看，不整套接受。' : '我不照搬，提范围不能自证。'));
  }
  const align = q.aspect === 'alignment';
  const checks = signals.filter(s => isCheck(s) && (align ? s.actor : s.target) === a);
  if (checks.length === 1) {
    const fact = report(checks[0]);
    const { actor, target } = checks[0];
    return proof(fact, fact + '。' + actor + '号不能靠报验自证。对' + target + '号，先核对发言和实投。', checks);
  }
  const text = align ? '我不单凭声明认' + a + '号是真预言家。' : '对' + a + '号，先核对发言和实投。';
  return proof(text, text);
}

export function assessmentsFor(plan, evidence, view, sources) {
  const requested = plan.questions.filter(q => q.aspect || q.about?.length === 1 &&
    (q.topics.includes('assessment') || q.topics.includes('suspicion') &&
      ![plan.livingHit, plan.target].includes(q.about[0])));
  if (!requested.length || !evidence.statements) return [];
  const signals = evidence.signals.filter(s => s.actor !== plan.self && confirmed(s, evidence.statements) &&
    (s.kind !== 'vote' || evidence.announced[s.actor] === s.target));
  const groups = new Map();
  for (const q of requested) {
    if (!currentOpinion(q) && (q.aspect === 'comparison' || q.topics.includes('suspicion'))) continue;
    const subject = q.about?.[0];
    if (subject === plan.self) continue;
    const proof = q.aspect ? positionAnswer(q, plan, evidence, signals, view, sources) :
      evaluate(subject, q.relation, evidence, signals, plan.self);
    if (!proof) continue;
    const doubt = q.topics.includes('suspicion');
    // “两人里更怀疑谁”需要一个明确的比较。仅复述同票没有回答这个问题。
    if (doubt && q.aspect === 'comparison' && !proof.suspicion) continue;
    if (doubt && (plan.reports?.some(c => c.seat === subject) ||
        evidence.events.some(e => e.type === 'reveal' && e.seat === subject))) continue;
    const key = JSON.stringify([proof.kind, proof.fact, proof.eventIndices, proof.text]);
    if (!groups.has(key)) groups.set(key, { proof, questions: [], doubts: new Set() });
    const group = groups.get(key);
    group.questions.push(q);
    if (doubt && !proof.suspicion) group.doubts.add(subject);
  }

  const result = [];
  // 一个专用栏目只能放进一组完整答复。其余争点交给“回应提问”按题号独立取舍。
  const assigned = new Set();
  for (const { proof, questions, doubts } of groups.values()) {
    const { kind, fact, eventIndices, reportTarget } = proof;
    const shared = !assigned.has('判断依据') &&
      (proof.shared || questions.some(q => !q.aspect && sharesBasis(plan, q.about[0], proof)));
    const opposite = plan.contrary;
    const response = !assigned.has('回应质疑') && opposite &&
      opposite.target === reportTarget && eventIndices.includes(opposite.eventIndex) &&
      (kind === 'conflict' ? proof.signed.includes(opposite.actor) :
        kind === 'report' && questions.some(q => q.about[0] === opposite.actor));
    const field = response ? '回应质疑' : shared ? '判断依据' : undefined;
    if (response) assigned.add('回应质疑');
    if (shared) assigned.add('判断依据');
    // “为什么怀疑某席”带有前提。每种长短句都明确回答的是哪一席，不能借用另一人的评价。
    const subjects = [...doubts].sort((a, b) => a - b).map(n => n + '号').join('、');
    let text = proof.text;
    if (response) {
      const conflict = fact + '，其中' + opposite.actor + '号的说法与我的查验冲突。';
      text = [conflict + (subjects ? '只凭这点，我还不能把' + subjects + '认作狼。' : '')];
    } else if (subjects) {
      const premise = fact + (kind === 'conflict' ? '，两边说法冲突' : '');
      text = [premise + '。只凭这点，我还不能把' + subjects + '认作狼。', premise + '，据此判' + subjects + '是狼太早。'];
    }
    for (const q of questions) {
      result.push({ id: q.id, actor: q.actor, ...(q.about && { subject: q.about[0] }), kind, fact, eventIndices, ...(reportTarget && { reportTarget }),
        ...(field && { field }), ...(shared && { shared: true }),
        ...(proof.impact && { impact: proof.impact }),
        ...(proof.suspicion && !subjects && { suspicion: proof.suspicion }), text });
    }
  }
  return result;
}
