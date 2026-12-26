import { isEight, isTwelve } from './board.mjs';
import { isExile } from './ballot-scope.mjs';
import { citationTable } from './citations.mjs';
import { readTable } from './evidence.mjs';
import { occupiedByOthers, twelveInferenceMethod } from './twelve-likelihood.mjs';
import { inWindow } from './visibility.mjs';
import { claimSource, publicSource, pairDigest } from './claim-source.mjs';

const claims = { VILLAGER: '认民', SEER: '自称预言家', WITCH: '自称女巫', HUNTER: '自称猎人', GUARD: '自称守卫' };

// 原窗口的下标只在原审计内部使用。按本人、日期和轮次在投票前的公开发言中复核，
// 后来的报身份和撤回都不能改写旧判断。警选和遗言没有相同的发言窗口。
function publicPrefix(view, ballot, pair) {
  const { day, round, target } = ballot;
  if (!isExile(ballot) || !Array.isArray(view.events) || !Number.isSafeInteger(view.day) || view.day < day) return;
  const { selfSeat, counts } = view;
  const votes = view.events.filter(e => (e.type === 'vote' || e.type === 'missedVote') &&
    isExile(e) && e.day === day && e.round === round && inWindow(view, e));
  const mine = votes.filter(e => e.seat === selfSeat);
  if (mine.length !== 1 || mine[0].type !== 'vote' || mine[0].target !== target ||
      mine[0].phase != null && mine[0].phase !== 'day') return;
  const events = view.events.slice(0, view.events.indexOf(votes[0])).filter(e =>
    e.type === 'speech' && pair.includes(e.seat) && inWindow(view, e));
  const window = { counts, selfSeat, day, round, phase: 'day', events, options: [{ actionType: 'DAY_VOTE' }] };
  return citationTable(readTable(window));
}

// 只在原身份估计采用、当时允许公开、原话仍能核对三项均成立时陈述比较背景。
// 声明只能说明比较背景。单项来源可供原窗口试算单独复核。
export function pastContrast(view, ballot, audit) {
  const { evidence, claimEvidence, constraints } = audit;
  const twelve = isTwelve(view.counts);
  const phase = constraints.filter(c => c?.source === 'dayAction' || c?.source === 'skillWindow');
  if (!Array.isArray(evidence?.statements) || !Array.isArray(claimEvidence) ||
      phase.length !== 1 || phase[0].source !== 'dayAction' || phase[0].applied !== true ||
      (twelve ? audit.inferenceMethod !== twelveInferenceMethod : !isEight(view.counts))) return;
  const pair = audit.alternatives.slice(0, 2).map(a => a.target);
  const table = publicPrefix(view, ballot, pair);
  if (!table || table.claims[pair[0]] === table.claims[pair[1]]) return;
  if (!evidence.confirmed && (audit.semanticVersion || evidence.statements.some(s => s?.estimate))) return;
  const approved = evidence.confirmed ?? evidence;
  // 比较需要同时复核两边。不能因后续任务缺了一段发言就从相同自述推导差别。
  if (!approved.claims || !evidence.claims || pair.some(actor =>
      approved.claims[actor] !== table.claims[actor] || evidence.claims[actor] !== table.claims[actor])) return;
  function claim(actor) {
    const role = approved?.claims?.[actor];
    if (!Object.hasOwn(claims, role) || !view.counts[role] || evidence.claims?.[actor] !== role ||
        table.claims[actor] !== role) return;
    const entries = claimEvidence.filter(c => c?.seat === actor);
    const [item] = entries;
    if (entries.length !== 1 || item.exiled !== false || item.claimed !== role) return;
    // 按未报计分的声明不能解释原票。只重查原审计，不能借后来翻牌改写旧窗口。
    if (item.scoredAs !== undefined || twelve && occupiedByOthers(view.counts, constraints, item)) return;
    const source = claimSource(evidence, actor);
    const visible = publicSource(table, actor);
    if (!source || !visible) return;
    const { day, round, eventIndex } = source.statement;
    if (!twelve && (item.day !== day || item.eventIndex !== eventIndex)) return;
    if (!Number.isSafeInteger(eventIndex) || eventIndex < 0 || !Number.isSafeInteger(day) || day < 1 ||
        ![1, 2].includes(round) || day > ballot.day || day === ballot.day && round > ballot.round) return;
    if (visible.statement.day !== day || visible.statement.round !== round) return;
    return { role, ref: source.exclusive && visible.exclusive && { actor, role, eventIndex } };
  }
  const checked = pair.map(claim);
  if (checked.some((c, i) => c?.role !== table.claims[pair[i]])) return;
  const facts = checked.flatMap((c, i) => c ? [pair[i] + '号' + claims[c.role]] : []);
  if (!facts.length) return;
  const ref = facts.length === 1 && checked.find(Boolean).ref;
  const source = ref && { ...ref, digest: pairDigest(table, pair) };
  return { fact: facts.join('，'), source };
}
