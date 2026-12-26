import { isTwelve, seatsFor, wolfCount } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { ballotWeight } from '../core/consequences.mjs';
import { decide, readWindow } from '../core/engine.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { deliver } from '../core/speech.mjs';
import { twelveData } from '../core/twelve-actions.mjs';

const explode = 'WOLF_KING_EXPLODE', pass = 'WOLF_KING_PASS', speak = 'DAY_SPEAK';
const strategyVersion = 'king-risk-v1';
const check = s => s.kind === 'checkWolf' || s.kind === 'checkGood';
const sum = xs => xs.reduce((n, x) => n + x, 0);

// 不可逆技能再查本人逐条报验。即使核心已隔离某夜的冲突，也不能只拿其余夜次作证。
function consistent({ statements, events }, actor, team, roster) {
  const byNight = new Map(), known = new Set();
  for (const s of statements) {
    if (s.actor !== actor || s.speaker !== actor || s.mode !== 'direct' || s.tentative) continue;
    if (s.kind === 'claim' && s.role !== 'SEER') return false;
    if (!check(s)) continue;
    const { day, night, target } = s;
    if (!roster.includes(target) || target === actor || team.includes(target) !== (s.kind === 'checkWolf')) return false;
    const death = events.find(e => e.type === 'death' && e.seat === target);
    if (night != null) {
      if (!Number.isSafeInteger(night) || night < 1 || night > day || death && death.day < night) return false;
      if (byNight.has(night) && byNight.get(night) !== target) return false;
      byNight.set(night, target);
    }
    known.add(target);
    if (known.size > day) return false;
  }
  return true;
}

// 只在本轮可引用的本人表态上估压力。各项系数是实验排序权重，不是票数或概率。
function pressureOf(view, table, pub, spoken, indices, target, reports) {
  const { alive, selfSeat, sheriffSeat } = view;
  const { predictions, reasons } = forecastVotes(view, pub, alive);
  const pressure = Object.fromEntries(alive.map(s => [s, 0]));
  const evidence = [];
  for (const actor of spoken) {
    if (actor === selfSeat) continue;
    const reason = reasons[actor];
    let aim, mass, source, ref;
    if (reason && indices.has(reason.eventIndex)) {
      aim = predictions[actor];
      mass = reason.source === 'announced' ? 0.85 : 0.60;
      source = reason.source;
      ref = reason.eventIndex;
    } else {
      // 已撤回、否认、弃票或条件票不靠报验补回。查杀只能算弱信号，不能算定票。
      if (table.statements.some(s => s.actor === actor && s.speaker === actor && indices.has(s.eventIndex) &&
          (s.kind === 'abstain' || s.kind === 'vote' || s.scope === 'vote'))) continue;
      const signal = pub.signals.find(s => s.actor === actor && s.kind === 'suspect' && indices.has(s.eventIndex)) ??
        (actor === target && reports.findLast(s => s.kind === 'checkWolf' && indices.has(s.eventIndex) &&
          alive.includes(s.target)));
      if (!signal) continue;
      aim = signal.target;
      mass = 0.43;
      source = signal.kind;
      ref = signal.eventIndex;
    }
    if (!alive.includes(aim) || aim === actor) continue;
    const weight = ballotWeight(actor, sheriffSeat);
    pressure[aim] += mass * weight;
    evidence.push({ actor, aim, ref, source, weight, mass });
  }
  return { pressure, evidence };
}

function classify(input, certainty) {
  const { view, table } = readWindow(input);
  const { selfSeat: me, counts, alive, options, day, phase, round, windowKey, sheriffSeat: badge } = view;
  const merged = options[0].actionType === speak;
  if (phase !== 'day' || round !== 1 || view.pk !== false || view.sheriffPk || !Number.isSafeInteger(day) ||
      day < 1 || view.pkSeats?.length || options.length !== 2 || options[1].actionType !== explode ||
      !merged && options[0].actionType !== pass || !Number.isSafeInteger(view.limits.speech) ||
      !alive.includes(me) || badge !== null && !alive.includes(badge)) return;
  const team = [me, ...view.privateInfo.teammates], roster = seatsFor(counts);
  const valid = xs => new Set(xs).size === xs.length && xs.every(s => roster.includes(s));
  if (team.length !== wolfCount(counts) || !valid(team) || !valid(alive)) return;
  const voters = alive.filter(s => team.includes(s)), outside = alive.filter(s => !team.includes(s));
  if (voters.length < 2 || outside.length < 2) return;

  const ordinary = e => e.day === day && e.round === 1 && !e.lastWord && !e.sheriff &&
    (e.type === 'speech' || e.type === 'missedSpeech');
  const spoken = table.events.filter(ordinary).map(e => e.seat);
  const remaining = alive.length - spoken.length;
  if (remaining > 1 || remaining < 0 || !valid(spoken) || !spoken.every(s => alive.includes(s))) return;
  if (merged) {
    if (view.speaking?.pending.length !== 1 || remaining !== 1 || spoken.includes(me)) return;
  } else if (windowKey !== 'day-' + spoken.length || !spoken.includes(me) ||
      remaining === 0 && spoken.at(-1) === me) return;

  // 先从全局可见声明找唯一相容的队外预言家，再核对菜单。警徽和合法目标不替对跳定真伪。
  const pub = citationTable(table, counts);
  const rivals = roster.filter(s => !team.includes(s) && pub.claims[s] === 'SEER' && certainty[s]?.seer !== false);
  if (rivals.length !== 1) return;
  const [target] = rivals;
  if (!outside.includes(target) || !options[1].targets.includes(target) || !consistent(table, target, team, roster)) return;
  const reports = pub.signals.filter(s => s.actor === target && check(s));
  if (!reports.length) return;
  const indices = new Set(table.eventIndices.filter((_, j) => ordinary(table.events[j])));
  const { pressure, evidence } = pressureOf(view, table, pub, spoken, indices, target, reports);
  const danger = Math.max(...voters.map(s => pressure[s]));
  const opportunity = Math.max(...outside.map(s => pressure[s]));
  const ownWeight = ballotWeight(me, badge);
  if (danger < 1 || danger <= opportunity + ownWeight) return;

  // 假设所有未定者都能合投一位队外席。仅看队外明确表态，是否仍有狼承受过半票权。
  const total = sum(alive.map(s => ballotWeight(s, badge)));
  const committed = Math.max(...voters.map(s => sum(evidence
    .filter(e => e.aim === s && e.source === 'announced' && outside.includes(e.actor)).map(e => e.weight))));
  const majority = committed > total - committed;
  const fatalShot = voters.length === 2 && certainty[target]?.hunter !== false && certainty[target]?.wolfFinish !== true;
  if (fatalShot && !majority) return;
  // 末席可能补出另一位预言家或打开反票。只在己方末席尚未发言且已过半时提前中断。
  if (!merged && remaining && (!majority || outside.some(s => !spoken.includes(s)))) return;
  return { target, merged, remaining, danger, opportunity, ownWeight, evidence, fatalShot, committed, total, majority,
    reports: reports.map(s => ({ kind: s.kind, eventIndex: s.eventIndex, target: s.target, night: s.night })) };
}

function intervene(input, original, option) {
  const { target } = option;
  const text = '我自爆带走' + target + '号。对方自称预言家并报过查验，我想中断本轮放逐，减少后续查验风险。';
  const limit = input.limits.speech;
  if ([...('【行动计划】' + text)].length > limit) return original;
  const { audit } = original;
  const chosen = audit.alternatives.find(c => c.actionType === explode && c.target === target && !c.ally && c.otherWolves > 0);
  if (!chosen) return original;
  const actionData = twelveData(input, chosen);
  const plan = { actionType: explode, target, audience: 'skill', goal: 'explode',
    fields: { 行动计划: [text] }, required: ['行动计划'] };
  const out = deliver(plan, limit);
  // 沿用基线候选和分数，只改顺序。合并窗口不保留原发言的计划、改票解释或送达记录。
  const alternatives = [chosen, ...audit.alternatives.filter(c => c !== chosen)];
  return { action: { actionType: explode, actionData, speech: out.text },
    audit: { ...audit, strategyVersion, alternatives, selected: { actionType: explode, target, actionData: { ...actionData } },
      plan, change: null, delivery: { speech: out.delivery }, option: { version: strategyVersion, ...option } } };
}

export function createDayKing({ enabled = false } = {}) {
  if (typeof enabled !== 'boolean') throw new Error('普通白天自爆实验开关需为布尔值');
  if (!enabled) return decide;
  return input => {
    const original = decide(input);
    if (input.role !== 'WHITE_WOLF_KING' || !isTwelve(input.counts) || original.audit.phaseConflict ||
        ![speak, pass].includes(original.action.actionType) || !input.options.some(o => o.actionType === explode)) {
      return original;
    }
    const option = classify(input, original.audit.roleCertainty);
    return option ? intervene(input, original, option) : original;
  };
}
