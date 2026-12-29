import { isWolf } from './board.mjs';
import { scoreAction } from './candidates.mjs';
import { citationTable } from './citations.mjs';
import { claimSource, publicSource, pairDigest } from './claim-source.mjs';

const roundScore = x => Math.round(x * 1e6) / 1e6;
const tie = (x, y) => Math.abs(x - y) < 1e-12;
const uncertain = (view, x) => x?.actionType === 'DAY_VOTE' && x.target && x.target !== view.selfSeat;

// 同一票型分支、同一预测和同一候选。只改变估计，不重复枚举未知投票。
function score(view, audit, estimates) {
  return audit.alternatives.map(row =>
    roundScore(scoreAction(row, view, audit.votePredictions, estimates, row.consequences).score));
}

// 在原行动窗口做试算。只检验一条有效声明，不删除同段的报验、评价或投票。
// 试算时仍保留发言记录，因此仍能从报验推断身份的局面不能硬说自述改变了排序。
export function claimImpact(view, table, audit, estimate) {
  const { alternatives, roleCertainty, wolfProbabilities, phaseConflict } = audit;
  const [a, b] = alternatives;
  if (phaseConflict || isWolf(view.role) || !uncertain(view, a) || !uncertain(view, b) ||
      a.score <= b.score || a.own <= b.own || a.goodFinish !== b.goodFinish ||
      a.wolfFinish !== b.wolfFinish || wolfProbabilities[a.target] <= wolfProbabilities[b.target] ||
      [a, b].some(x => roleCertainty[x.target].wolf !== null)) return;
  const pair = [a.target, b.target];
  const actors = pair.filter(s => table.claims[s]);
  if (actors.length !== 1) return;
  const [actor] = actors;
  const source = claimSource(table, actor);
  const approved = publicSource(citationTable(table.confirmed ?? table, view.counts), actor);
  if (!source?.exclusive || !approved?.exclusive) return;
  const { statement } = source;
  if (statement.role !== approved.statement.role || statement.eventIndex !== approved.statement.eventIndex) return;
  const claims = { ...table.claims };
  delete claims[actor];
  const result = estimate({ ...table, claims });
  if (result.phaseConflict || result.worlds !== audit.worlds) return;
  const after = result.estimates;
  const scores = score(view, audit, after);
  if (scores[0] > scores[1]) return;
  const estimates = {};
  for (const { target } of alternatives) {
    if (target == null) continue;
    const { wolf, goodFinish, wolfFinish, certain } = after[target];
    if (['wolf', 'goodFinish', 'wolfFinish'].some(k => certain[k] !== roleCertainty[target][k])) return;
    estimates[target] = { wolf, goodFinish, wolfFinish };
  }
  const original = alternatives.map(({ target, score }) =>
    ({ target, score, wolf: target == null ? null : wolfProbabilities[target] }));
  return { day: view.day, round: view.round, pair, actor, role: statement.role, eventIndex: statement.eventIndex,
    digest: pairDigest(table, pair), original, estimates, scores };
}

// 原实投、候选、身份边界及公开前缀由调用方核实。这里再按原策略核算试算记录。
// 只能说出两席间的取舍，不能把平分时的轮换次序或其他候选的变化说成确定的改投。
export function verifyClaimImpact(context, audit, ballot, source) {
  const trial = audit.claimImpact;
  if (!trial || audit.ballotMethod !== 'scoreVote' || trial.day !== ballot.day || trial.round !== ballot.round ||
      trial.actor !== source.actor || trial.role !== source.role || trial.eventIndex !== source.eventIndex ||
      trial.digest !== source.digest ||
      !Array.isArray(trial.pair) || trial.pair.length !== 2 || !Array.isArray(trial.scores) ||
      trial.scores.length !== audit.alternatives.length || !trial.estimates || !Array.isArray(trial.original) ||
      trial.original.length !== audit.alternatives.length) return;
  const [a, b] = trial.pair;
  if (a !== audit.alternatives[0].target || b !== audit.alternatives[1].target) return;
  const next = {};
  for (const [index, { target, score: before }] of audit.alternatives.entries()) {
    const prior = trial.original[index];
    if (prior?.target !== target || prior.score !== before ||
        prior.wolf !== (target === null ? null : audit.wolfProbabilities[target])) return;
    if (target === null) continue;
    const values = trial.estimates[target], certain = audit.roleCertainty[target];
    if (['wolf', 'goodFinish', 'wolfFinish'].some(k => {
      const p = values?.[k];
      return !Number.isFinite(p) || (certain[k] === null ? p <= 0 || p >= 1 : p !== Number(certain[k]));
    })) return;
    next[target] = { ...values, certain };
  }
  const scores = score(context, audit, next);
  if (!scores.every((v, i) => v === trial.scores[i]) || scores[0] > scores[1]) return;
  const left = next[a], right = next[b];
  if (!tie(left.goodFinish, right.goodFinish) || !tie(left.wolfFinish, right.wolfFinish)) return;
  if (scores[0] === scores[1] && tie(left.wolf, right.wolf)) return 'tie';
  if (scores[0] < scores[1] && left.wolf < right.wolf && !tie(left.wolf, right.wolf)) return 'flip';
}
