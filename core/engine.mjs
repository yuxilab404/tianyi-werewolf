import { readTable, predictVotes } from './evidence.mjs';
import { infer } from './worlds.mjs';
import { evaluateCandidates, rankCandidates, strategy } from './candidates.mjs';
import { reviewPlan, planSpeech } from './plans.mjs';
import { express } from './speech.mjs';

const daytime = new Set(['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN']);

export function decide(view) {
  const { role, options, selfSeat, alive, day, privateInfo } = view;
  const types = options.map(o => o.actionType);
  const isDay = types.some(type => daytime.has(type));
  if (isDay && !alive.includes(selfSeat)) throw new Error('本席已出局，无法进行日间常规行动');
  const voting = types.includes('DAY_VOTE') || types.includes('DAY_VOTE_ABSTAIN');
  const ballotTargets = voting ? options.flatMap(o => o.targets) :
    view.pk && types.includes('DAY_SPEAK') ? (view.pkSeats ?? []).filter(s => alive.includes(s)) : alive;
  const table = readTable(view);
  const votePredictions = predictVotes(view, table, ballotTargets);
  const checks = role === 'SEER' ? privateInfo.checks.filter(c => c.day <= day) : [];
  const { estimates, worlds, excludedByPhase, phaseConflict } = infer(view, table, checks, isDay);
  const candidates = evaluateCandidates(view, votePredictions, estimates, ballotTargets);
  const alternatives = rankCandidates(candidates, view);
  if (!alternatives.length) throw new Error('缺少合法行动');
  const selected = alternatives[0];
  const { actionType, target } = selected;
  const change = isDay ? reviewPlan(view, target, ballotTargets, estimates) : null;
  const plan = planSpeech(view, selected, table, checks, change);
  const spoken = actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD';
  const action = { actionType, actionData: target && !spoken ? { targetSeat: target } : {} };
  for (const field of ['speech', 'voteReason']) {
    const limit = view.limits?.[field];
    if (limit != null) action[field] = express(plan, limit);
  }
  const { ballots, signals, claims } = table;
  const audit = {
    version: 1, strategyVersion: strategy.version, worlds, excludedByPhase, phaseConflict, votePredictions,
    evidence: { ballots, signals, claims }, alternatives, plan, change,
    wolfProbabilities: Object.fromEntries(Object.entries(estimates).map(([s, v]) => [s, v.wolf])),
  };
  return { action, audit };
}
