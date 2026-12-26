import { boardSize, isSeatNumber, isTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { deliver } from '../core/speech.mjs';
import { twelveData } from '../core/twelve-actions.mjs';
import { inWindow } from '../core/visibility.mjs';
import { createDayKing } from './twelve-king-day.mjs';

// 离线单席试验。只接受天弈当下的任务与本席默认算法的当次审计。
// 具体标准板由本局计数核实。私有审计中的阵营核对不会进入行动文本。
const explode = 'WOLF_KING_EXPLODE', pass = 'WOLF_KING_PASS', talk = 'SHERIFF_SPEAK';
const unique = xs => Array.isArray(xs) && xs.length === new Set(xs).size;
const same = (xs, ys) => unique(xs) && xs.length === ys.length && ys.every(s => xs.includes(s));
const check = s => s.kind === 'checkGood' || s.kind === 'checkWolf';
const strategyVersion = 'election-king-v2';

function campaign(v) {
  const { day, phase, role, selfSeat, alive, options, sheriffPk, sheriffEntrants, sheriffCandidates,
    limits, round, counts: c, windowKey, privateInfo } = v;
  if (role !== 'WHITE_WOLF_KING' || day !== 1 || phase !== 'day' || v.pk !== false || v.pkSeats?.length ||
      v.sheriffSeat != null || typeof sheriffPk !== 'boolean' || round !== (sheriffPk ? 2 : 1) ||
      options?.length !== 2 || options[1].actionType !== explode || ![talk, pass].includes(options[0].actionType) ||
      !Number.isSafeInteger(limits?.speech) || limits.speech < 1 || Object.keys(limits).length !== 1) return;
  if (!isTwelve(c)) return;
  const size = boardSize(c);
  const valid = xs => unique(xs) && xs.every(s => isSeatNumber(s, size));
  const mates = privateInfo?.teammates;
  if (!valid(alive) || alive.length !== size || !valid(mates) || mates.length !== c.WOLF ||
      !valid([selfSeat, ...mates]) || !valid(sheriffEntrants) || sheriffEntrants.length < 2 ||
      sheriffEntrants.length >= size || !valid(sheriffCandidates) ||
      !sheriffCandidates.every(s => sheriffEntrants.includes(s)) ||
      sheriffPk && (sheriffCandidates.length < 2 || sheriffCandidates.length > size - sheriffEntrants.length)) return;
  const targets = options[1].targets, schema = options[1].actionDataSchema;
  if (!valid(targets) || targets.includes(selfSeat) || !targets.length || !same(schema?.required, ['targetSeat']) ||
      !same(schema?.properties?.targetSeat?.enum, targets) || schema.properties.targetSeat.type !== 'integer') return;
  const merged = options[0].actionType === talk;
  if (merged ? windowKey != null || !sheriffCandidates.includes(selfSeat) : !/^sheriff-(0|[1-9]\d*)$/.test(windowKey)) return;
  const talks = [];
  const withdrawn = [];
  for (const [eventIndex, e] of v.events.entries()) {
    if (!inWindow(v, e) || e.phase === 'night' || e.lastWord) continue;
    if (e.type === 'sheriffWithdraw') withdrawn.push(e.seat);
    if (e.sheriff && ['speech', 'missedSpeech'].includes(e.type)) {
      if (![1, 2].includes(e.round)) return;
      talks.push({ eventIndex, seat: e.seat, round: e.round, type: e.type });
    }
  }
  const initial = talks.filter(e => e.round === 1).map(e => e.seat);
  if (!unique(initial) || !unique(withdrawn) || withdrawn.some(s => !initial.includes(s))) return;
  const active = sheriffEntrants.filter(s => !withdrawn.includes(s));
  if (sheriffPk ? !sheriffCandidates.every(s => active.includes(s)) : !same(active, sheriffCandidates)) return;
  const sorted = sheriffEntrants.toSorted((a, b) => a - b);
  const first = sorted.indexOf(initial[0]);
  const seatAt = i => sorted[(first + i) % sorted.length];
  if (initial.length && (first < 0 || !initial.every((s, i) => seatAt(i) === s))) return;
  // 仅初选能从首位推回顺位。PK 不假设顺时针，也不用未公布的发言队列。
  const queue = sheriffPk ? sheriffCandidates : sheriffEntrants;
  const spoken = talks.filter(e => e.round === round).map(e => e.seat);
  if (!unique(spoken) || !spoken.every(s => queue.includes(s)) ||
      sheriffPk && initial.length !== sheriffEntrants.length ||
      !sheriffPk && spoken.length && merged !== (spoken.length < queue.length && seatAt(spoken.length) === selfSeat) ||
      merged && spoken.includes(selfSeat) ||
      !merged && (windowKey !== 'sheriff-' + spoken.length ||
        spoken.length === queue.length && spoken.at(-1) === selfSeat ||
        spoken.length + 1 === queue.length && queue.includes(selfSeat) && !spoken.includes(selfSeat))) return;
  const pending = queue.filter(s => !spoken.includes(s) && (!merged || s !== selfSeat));
  return { merged, talks, pending, team: [selfSeat, ...mates], targets,
    final: pending.length === 0, progress: spoken.length, round };
}

function choose(v, audit, ctx) {
  const { team, talks, targets } = ctx;
  const { statements, signals, claims } = audit.evidence;
  const rows = talks.filter(e => e.type === 'speech');
  const sources = new Map(rows.map(e => [e.eventIndex, e.seat]));
  const own = s => sources.get(s.eventIndex) === s.actor;
  const reporters = [...new Set(rows.map(e => e.seat))].filter(a =>
    claims[a] === 'SEER' ||
    signals.some(s => own(s) && s.actor === a && check(s)));
  const rivals = reporters.filter(s => !team.includes(s));
  if (rivals.length !== 1) return;
  const [target] = rivals;
  if (!targets.includes(target) || !v.sheriffCandidates.includes(target) ||
      claims[target] !== 'SEER') return;
  // 先核对报验与本席已知狼队是否相容，再查原句归属和撤回。队伍相容不代表已证实身份。
  const reports = signals.filter(s => own(s) && s.actor === target && check(s));
  if (reports.length !== 1) return;
  const { target: checked, kind, eventIndex } = reports[0];
  if (target === checked || !v.alive.includes(checked) || team.includes(checked) !== (kind === 'checkWolf')) return;
  const acts = statements.filter(s => own(s) && s.speaker === target && s.sheriff && s.actor === target);
  const direct = s => s.mode === 'direct' && !s.tentative && !s.estimate;
  if (!acts.some(s => s.eventIndex === eventIndex && s.target === checked && s.kind === kind && direct(s)) ||
      acts.some(s => ['claim', 'check'].includes(s.scope) ||
        s.kind === 'claim' && (!direct(s) || s.role !== 'SEER') ||
        check(s) && (!direct(s) || s.target !== checked || s.kind !== kind || s.night != null && s.night !== 1))) return;
  const allyClaim = reporters.some(s => team.includes(s));
  return { target, checked, eventIndex, kind, allyClaim, selfAccused: v.selfSeat === checked,
    allyAccused: v.privateInfo.teammates.includes(checked), claimed: claims[target] === 'SEER',
    merged: ctx.merged, final: ctx.final, progress: ctx.progress, round: ctx.round,
    unheard: ctx.pending.filter(s => !team.includes(s)).length };
}

// 决策只批准一栏完整长短句。优先使用放得下的第一句，有余量才加栏目名。
function compose(audit, limit, goal, choices, election) {
  const { actionType, actionData, target } = audit.selected;
  const plan = { actionType, target, goal, audience: actionType === talk ? 'voters' : 'skill',
    fields: { 行动计划: choices }, required: ['行动计划'], priority: [] };
  const out = deliver(plan, limit);
  return { action: { actionType, actionData: { ...actionData }, speech: out.text },
    audit: { ...audit, strategyVersion, plan, delivery: { speech: out.delivery }, election } };
}

function interrupt(v, original, evidence) {
  const { target } = evidence;
  const { audit } = original;
  const chosen = audit.alternatives.find(c => c.actionType === explode && c.target === target && !c.ally && c.otherWolves > 0);
  if (!chosen) return;
  const selected = { actionType: explode, target, actionData: twelveData(v, chosen) };
  const choices = ['我选择自爆带走' + target + '号，争取中止警选和今天的放逐，降低后续查验风险。',
    '自爆带走' + target + '号，争取吞徽。', '争取吞徽。', '吞徽', '爆'];
  const alternatives = [chosen, ...audit.alternatives.filter(c => c !== chosen)];
  return compose({ ...audit, alternatives, selected }, v.limits.speech, 'interruptElection', choices, evidence);
}

// E 隔离警选，P 只放宽同伴被查杀一项。组合实验 H 在警选之后仍按普通白天方案判断。
export function createElectionKing({ mode = 'off', day = false } = {}) {
  if (!['off', 'main', 'probe'].includes(mode) || day && mode === 'probe') throw new Error('未知的警选自爆策略组合');
  const base = createDayKing({ enabled: day });
  if (mode === 'off') return base;
  return v => {
    const ctx = campaign(v);
    if (!ctx) return base(v);
    const limit = v.limits.speech;
    // 极短窗口只向基线要选择和证据，避免先渲染一份放不下的长稿。实际交付始终核对原上限。
    const short = limit < 12;
    const original = base(short ? { ...v, limits: {} } : v);
    const { action, audit } = original;
    const fallback = () => {
      if (!short) return original;
      if (!ctx.merged && limit >= 3) return base(v);
      const choices = !ctx.merged ? ['不自爆', '过'] :
        action.actionData.withdraw ? ['我退水。', '退水', '退'] : ['我争警徽。', '竞选', '争'];
      return compose(audit, limit, audit.plan.goal, choices, { mode, short: true });
    };
    if (audit.phaseConflict || ![pass, talk].includes(action.actionType) ||
        v.prior?.some(p => p.day === 1 && p.round <= v.round && p.action?.actionType === explode)) return fallback();
    const p = choose(v, audit, ctx);
    // 末窗之前还有对跳、改口或撤回机会。队友被查杀时，主方案保留王和技能。
    if (!p || !p.final || mode === 'main' && p.allyAccused) return fallback();
    // 原始估值可保留已否认的报验。出手前按同一条原文再核对撤回与转述。
    const active = citationTable(readTable(v), v.counts);
    if (active.claims[p.target] !== 'SEER' || !active.signals.some(s => s.eventIndex === p.eventIndex && s.actor === p.target &&
        s.target === p.checked && s.kind === p.kind)) return fallback();
    return interrupt(v, original, { mode, ...p }) ?? fallback();
  };
}
