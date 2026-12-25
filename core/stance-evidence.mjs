import { isExile, ballotTopic } from './ballot-scope.mjs';
import { isTwelve } from './board.mjs';
import { wolfStatus } from './commitments.mjs';

// 本轮排序只能说明优先级。引用在当时能核实的线索，不把其中某条硬说成模型打分的原因。
const when = b => `第${b.day}天${b.round === 1 ? '首投' : '复投'}`;
const cast = (b, name) => b.target === null ? '弃票' : '投了' + name(b.target);

// 两处对照共用可见实投。原事件保留票种标记，投票摘要不一定包含这些标记。
export function comparisonBallots(evidence) {
  const sources = new Map(evidence.events.map((e, i) => [evidence.eventIndices?.[i] ?? i, e]));
  return evidence.ballots.filter(b => {
    const e = sources.get(b.eventIndex);
    return e?.type === 'vote' && isExile(e) && isExile(b) && e.seat === b.actor && e.target === b.target &&
      Number.isInteger(b.day) && b.day > 0 && [1, 2].includes(b.round) && b.day === e.day && b.round === e.round;
  });
}

// 试算所引的来票可能已经是两席对照中的一票。按原事件去重，保留另一席的实投和已核实的结算。
export function ballotRemainder(stance, evidence, omitted, self) {
  const remaining = stance.evidenceRefs.filter(ref => !omitted.includes(ref));
  const name = seat => seat === self ? '我' : seat + '号';
  const lines = comparisonBallots(evidence).filter(b => remaining.includes(b.eventIndex))
    .map(b => when(b) + name(b.actor) + cast(b, name));
  if (stance.exile && remaining.includes(stance.exile.eventIndex)) {
    lines.push(name(stance.exile.seat) + '随后被放逐');
  }
  return { refs: remaining, lines: [lines.length ? lines.join('，') + '。票型不能定狼。' : ''] };
}

function exileAfter(view, evidence, ballots, left) {
  const { day, round, target: seat } = left;
  if (view.alive.includes(seat)) return;
  // 即使没有复投票线，PK 发言、待复投名单或系统未投票也能证明首投不是放逐轮。
  const laterRound = e => e.type === 'exileRunoff' || e.round === 2 &&
    ['vote', 'missedVote', 'speech', 'missedSpeech'].includes(e.type);
  if (evidence.events.some(e => e.day === day && isExile(e) &&
      (e.type === 'noExile' || round === 1 && laterRound(e)))) return;
  const index = evidence.events.findIndex(e => e.type === 'death' && e.cause === 'exile' &&
    e.seat === seat && e.day === day && (e.round == null || e.round === round) && (!e.pk || round === 2));
  if (index === -1) return;
  const eventIndex = evidence.eventIndices?.[index] ?? index;
  // 放逐要晚于同日票线，复投候选本人没有投票权。
  if (ballots.some(b => b.day === day && (b.eventIndex >= eventIndex || b.round === 2 && b.actor === seat))) return;
  return { day, round, seat, eventIndex };
}

function ballotPair(view, evidence, target, rival, name) {
  const ballots = comparisonBallots(evidence).filter(b => b.day < view.day);
  const left = ballots.findLast(b => b.actor === target);
  if (!left) return;
  const right = ballots.find(b => b.actor === rival && b.day === left.day && b.round === left.round);
  const a = name(target) + cast(left, name);
  const line = !right ? a : left.target === right.target ?
    name(target) + '和' + name(rival) + '都' + cast(left, name) : a + '，' + name(rival) + cast(right, name);
  const refs = [left.eventIndex];
  if (right) refs.push(right.eventIndex);
  const subject = left.target === null ? '弃票' : '投' + name(left.target);
  const record = { kind: 'ballot', refs, fact: when(left) + line, paired: !!right,
    review: `我想先听${name(target)}当时为什么${subject}。` };
  record.condition = [`若${name(target)}当时${subject}的理由经得起核对，我会重新考虑。`,
    `若${name(target)}当时${subject}有据，我再考虑。`];
  if (!right || !left.target || left.target === right.target) return record;
  const exile = exileAfter(view, evidence, ballots, left);
  if (!exile) return record;
  refs.push(exile.eventIndex);
  record.exile = exile;
  record.fact += '，' + name(left.target) + '随后被放逐';
  return record;
}

// 十二席的同段竞选与放逐票已按分句隔离。其余板型未标分句时，整段含竞选话题就不引票意。
function publicDirection(view, evidence, statement) {
  const source = evidence.events.find((_, i) => (evidence.eventIndices?.[i] ?? i) === statement.eventIndex);
  if (source?.type !== 'speech' || source.lastWord || source.sheriff) return false;
  if (isTwelve(view.counts)) return true;
  const topic = ballotTopic(source.text.replace(/\s/gu, ''));
  return !topic || topic === 'exile';
}

function position(view, evidence, actor, name, against) {
  const own = evidence.statements.filter(s => s.actor === actor && s.speaker === actor &&
    s.day === view.day && (s.round ?? 1) === (view.round ?? 1) && isExile(s) && Number.isInteger(s.eventIndex));
  const firm = evidence.announced?.[actor];
  const lean = evidence.tentative?.[actor];
  const vote = own.findLast(s => s.kind === 'vote' && s.target && publicDirection(view, evidence, s) &&
    (s.mode === 'direct' && !s.tentative && s.target === firm || s.tentative && s.target === lean));
  const signal = evidence.signals.findLast(s => s.actor === actor && ['suspect', 'trust'].includes(s.kind) &&
    own.some(o => o.mode === 'direct' && o.eventIndex === s.eventIndex && o.kind === s.kind && o.target === s.target));
  const stated = vote ?? signal;
  if (!stated || against && (stated.target !== against || stated.kind === 'trust')) return;
  const verb = stated.tentative ? '倾向投' : { vote: '说要投', suspect: '怀疑', trust: '相信' }[stated.kind];
  const fact = name(actor) + verb + name(stated.target);
  if (against) return { kind: 'pressure', fact, refs: [stated.eventIndex],
    condition: [`若${name(actor)}给不出独立依据，我会降低对这条指认的重视。`, '若指认没依据，我会重看。'] };
  return { kind: 'position', fact, refs: [stated.eventIndex],
    condition: [`若${name(actor)}对${name(stated.target)}的判断有独立依据，我会重新考虑。`,
      `若${name(actor)}能给出依据，我会重看。`] };
}

// 逐席复核当前可引的自述，不把识别到的子集当成全场人数。
export function statedRoles(evidence, actors) {
  return actors.map(actor => evidence.statements?.findLast(s => s.actor === actor && s.speaker === actor &&
    s.kind === 'claim' && !s.estimate && s.mode === 'direct' && s.role && s.role === evidence.claims?.[actor] &&
    Number.isInteger(s.eventIndex) && s.eventIndex >= 0)).filter(Boolean);
}

function claims(view, evidence, target, rival, name) {
  const active = statedRoles(evidence, view.alive.filter(actor => actor !== view.selfSeat));
  const direct = active.filter(s => s.actor === target || s.actor === rival);
  if (!direct.length) return;
  // 另一人的声明只能用于两人对照。单凭它不能把当前排序解释成对目标的指控。
  const contrast = direct.some(s => s.actor === target) ? {} :
    { limit: `不能凭自述排除${name(rival)}，这些话也不能作为指认${name(target)}的依据` };
  // 数的是仍在生效的本人自述，不补本席身份，不从剩余人数倒推谁在说谎。
  const villagers = active.filter(s => s.role === 'VILLAGER');
  if (direct.some(s => s.role === 'VILLAGER') && villagers.length > view.counts?.VILLAGER) {
    const count = view.counts.VILLAGER;
    const group = villagers.map(s => name(s.actor)).join('、');
    const named = direct.filter(s => s.role === 'VILLAGER').map(s => name(s.actor)).join('和');
    return { kind: 'claims', ...contrast, fact: `${group}都自称平民，本局只有${count}个平民`, refs: villagers.map(s => s.eventIndex),
      condition: [`若有人撤回认民，我会重看${named}的说法。`, '有人改口我再核对。'] };
  }
  const seats = direct.map(s => name(s.actor)).join('和');
  const role = direct.every(s => s.role === 'VILLAGER') ? '自称平民' : '自报身份';
  return { kind: 'claims', ...contrast, fact: seats + (direct.length > 1 ? '都' : '') + role, refs: direct.map(s => s.eventIndex),
    condition: [`若${name(target)}的票和他给出的理由对得上，我会重新考虑。`, `${name(target)}言票相符我再评估。`] };
}

export function comparativeEvidence(view, plan, evidence, stance, sources) {
  const { target, self } = plan;
  const { comparison } = stance;
  if (!comparison || !evidence.statements || !evidence.ballots) return;
  const name = seat => seat === self ? '我' : seat + '号';
  const other = comparison.rival;
  const rival = other && other !== self && view.alive.includes(other) &&
    wolfStatus(sources.estimate?.(other)) === null ? other : undefined;
  const pairing = ballotPair(view, evidence, target, rival, name);
  const cue = (pairing?.paired && pairing) || position(view, evidence, target, name) ||
    pairing || (plan.point?.kind === 'pressure' && position(view, evidence, plan.point.by, name, target)) ||
    claims(view, evidence, target, rival, name);
  if (!cue) return;

  const { kind, fact, refs, condition } = cue;
  const pair = rival ? `${name(target)}和${name(rival)}` : '几个人选';
  const close = comparison.close;
  const summary = close ? `${pair}很接近，` : '';
  const limit = cue.limit ?? { ballot: '票型不能定狼', claims: '不能凭自述排除谁', position: '表态不能定狼', pressure: '被点名不能定狼' }[kind];
  const point = summary + (cue.review ?? (cue.limit ? '' : `我先看${name(target)}。`));
  const short = close ? `${pair}接近，${limit}。` : limit + '。';
  return { strength: 'attention', drivers: [...stance.drivers, kind], evidenceRefs: refs,
    ...(cue.exile && { exile: cue.exile }),
    basis: [`${fact}。${point}${limit}。`, `${fact}。${short}`], condition };
}
