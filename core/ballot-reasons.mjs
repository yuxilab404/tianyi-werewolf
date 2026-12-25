import { boardSize, isSeatKey, isSeatNumber, isTwelve, isWolf } from './board.mjs';
import { rankCandidates, scoreAction, strategy, twelveStrategyVersion } from './candidates.mjs';
import { pastContrast } from './past-contrast.mjs';
import { verifyClaimImpact } from './claim-impact.mjs';

const voteType = target => target === null ? 'DAY_VOTE_ABSTAIN' : 'DAY_VOTE';

// 只定位同席、同日、同轮的有效行动。公开票型决定发生了什么，本地记录只说明当时怎么选。
// 有多个相互冲突的尝试或轮次不明时，不靠目标碰巧相等选一份审计。
export function ballotRecord(view, ballot) {
  if (ballot.actor !== view.selfSeat || ballot.sheriff || ![1, 2].includes(ballot.round)) return;
  const indices = [];
  for (const [index, row] of (view.prior ?? []).entries()) {
    if (row?.day !== ballot.day || !['DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(row.action?.actionType)) continue;
    if (row.round == null) return;
    if (row.round === ballot.round) indices.push(index);
  }
  if (indices.length !== 1) return;
  const index = indices[0];
  const { action, audit } = view.prior[index];
  const { target } = ballot;
  const selected = audit?.selected;
  if (action.actionType !== voteType(target) || (action.actionData?.targetSeat ?? null) !== target ||
      selected && (selected.actionType !== action.actionType || selected.target !== target ||
        selected.actionData && (selected.actionData.targetSeat ?? null) !== target)) return;
  return { index, audit };
}

const rounded = n => Math.round(n * 1e6) / 1e6;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const probability = (p, certain) => Number.isFinite(p) &&
  (certain === null ? p > 0 && p < 1 : typeof certain === 'boolean' && p === Number(certain));

// scoreAction 使用未舍入的身份估计和出局分支。只对最终得分按原精度取整，
// 避免拿已舍入的 own、impact 相加，把末位误差误判为改分。
function replay(view, ballot) {
  const row = ballotRecord(view, ballot);
  if (!row?.audit?.selected) return;
  const { audit, index: voteIndex } = row;
  const { selfSeat, counts, role } = view;
  const { target, day, round } = ballot;
  const { alternatives, strategyVersion, plan, roleCertainty, wolfProbabilities, votePredictions } = audit;
  // 狼方估值还要用预言家、女巫概率，投票记录未保存，不能从狼面倒推。
  if (isWolf(role) || audit.phaseConflict !== false || !Number.isInteger(day) || day < 1 ||
      Object.hasOwn(audit, 'ballotMethod') && audit.ballotMethod !== 'scoreVote' ||
      strategyVersion !== (isTwelve(counts) ? twelveStrategyVersion : strategy.version) ||
      plan?.goal !== 'explain-vote' || plan.self !== selfSeat || plan.audience !== 'self' ||
      plan.target !== target || plan.actionType !== voteType(target) ||
      !Array.isArray(audit.constraints) ||
      !audit.constraints.some(c => c?.source === 'self' && c.seat === selfSeat && c.role === role) ||
      !Array.isArray(alternatives) || !alternatives.length || alternatives[0]?.target !== target ||
      !record(votePredictions)) return;
  const size = boardSize(counts);
  const estimates = {};
  const targets = new Set();
  for (const a of alternatives) {
    if (!a || a.actionType !== voteType(a.target) || Object.hasOwn(a, 'valuation') ||
        targets.has(a.target) || ![a.score, a.own, a.impact, a.support].every(Number.isFinite)) return;
    targets.add(a.target);
    if (a.target === null) continue;
    const { goodFinish, wolfFinish } = a;
    const wolf = wolfProbabilities?.[a.target], certain = roleCertainty?.[a.target];
    if (!isSeatNumber(a.target, size) || !probability(wolf, certain?.wolf) ||
        !probability(goodFinish, certain?.goodFinish) || !probability(wolfFinish, certain?.wolfFinish)) return;
    estimates[a.target] = { wolf, goodFinish, wolfFinish, certain };
  }
  const predictions = Object.entries(votePredictions);
  if (predictions.some(([actor, seat]) => !isSeatKey(actor, size) || +actor === selfSeat ||
    !targets.has(seat) || round === 2 && targets.has(+actor))) return;
  // 旧账本只保留加权票数。若有半票，同一目标的预测票在评分时等价，
  // 只还原这一组的票权，不推定当时持徽人，更不能借用今天的警徽。
  const weighted = alternatives.filter(a => !Number.isInteger(a.support));
  const extra = predictions.find(([, seat]) => seat === weighted[0]?.target);
  if (weighted.length && (!isTwelve(counts) || weighted.length !== 1 || !extra)) return;
  const context = { selfSeat, counts, role, day, sheriffSeat: extra ? +extra[0] : null };
  const exile = (ways, total) => record(ways) && Object.entries(ways).every(([seat, n]) =>
    Object.hasOwn(estimates, seat) && Number.isSafeInteger(n) && n > 0 && n <= total);
  for (const a of alternatives) {
    const c = a.consequences, branches = c?.branches;
    if (c?.round !== round || !record(c.assumed) || predictions.length !== Object.keys(c.assumed).length ||
        predictions.some(([actor, seat]) => c.assumed[actor] !== seat) ||
        !Array.isArray(c.unknown) || !Number.isSafeInteger(branches?.total) ||
        branches.total !== alternatives.length ** c.unknown.length ||
        !exile(branches.exile, branches.total) || !exile(c.withoutOwnExile, branches.total)) return;
    const result = scoreAction(a, context, votePredictions, estimates, c);
    if (rounded(result.score) !== a.score || result.own !== a.own ||
        result.impact !== a.impact || result.support !== a.support) return;
  }
  const rank = items => rankCandidates(items, context);
  if (!rank(alternatives).every((a, i) => a === alternatives[i])) return;
  // 每次只移除一个评分项。保留当时的票型分支，用原投票日的同分顺序重排全部候选。
  const without = factor => rank(alternatives.map(a => {
    const votes = factor === 'support' ? {} : votePredictions;
    const effects = factor === 'impact' ? { ...a.consequences, branches: null } : a.consequences;
    const { score } = scoreAction(a, context, votes, estimates, effects);
    return { target: a.target, actionType: a.actionType, score: rounded(score) };
  }))[0].target;
  return { voteIndex, audit, without, context };
}

// 只有两席查杀均获准公开，且去掉合票项确会改回原目标，才可用合票解释换人。
export function checkedVoteSupport(view, plan, check) {
  const { day, round, from, to, voteIndex } = check;
  if (view.role !== 'SEER' || plan.identity !== 'SEER' || !Array.isArray(plan.reports) || from === to) return false;
  const result = replay(view, { actor: view.selfSeat, day, round, target: to });
  if (!result || result.voteIndex !== voteIndex) return false;
  const { audit, without } = result;
  const { alternatives, constraints, change } = audit;
  if (change?.reason !== 'another-check' || change.wasProbe !== false || change.from !== from || change.to !== to ||
      audit.plan.reconsider?.from !== from || audit.plan.reconsider.reason !== change.reason ||
      ![from, to].every(seat => audit.roleCertainty?.[seat]?.wolf === true &&
        constraints.some(c => c?.source === 'check' && c.seat === seat && c.wolf === true && c.day <= day &&
          plan.reports.some(r => r?.seat === seat && r.wolf === true && r.day === c.day)))) return false;
  const original = alternatives.find(a => a.target === from);
  return !!original && alternatives[0].support > original.support && alternatives[0].score > alternatives[1].score &&
    without('support') === from;
}

// 当前局势、后来发言、本席投票理由和当时公开发言的措辞都不参与归因。
export function ballotReason(view, ballot) {
  const result = replay(view, ballot);
  if (!result) return;
  const { voteIndex, audit, without } = result;
  const { alternatives, roleCertainty, wolfProbabilities } = audit;
  const { target } = ballot;
  const [winner, runner] = alternatives;
  const explain = (driver, text) => ({ voteIndex, driver, text });
  if (!runner) return explain('only-option', '当时只有这一种合法投法。');
  if (winner.score === runner.score) {
    return explain('tie', '当时几种投法打平，我按顺序选了一种。');
  }
  if (target === null) return explain('abstain', '当时比较完出局风险，我觉得弃票比投任何一席都合适。');
  const uncertain = seat => seat != null && seat !== view.selfSeat && roleCertainty[seat]?.wolf === null;
  if (!runner.target || !uncertain(target) || !uncertain(runner.target)) return;
  const noSupport = without('support');
  if (noSupport !== target) {
    if (!uncertain(noSupport)) return;
    return explain('support', '当时我预计能和别人合票，只看身份和这一票对出局的影响，我会选另一人。');
  }
  const noImpact = without('impact');
  if (noImpact !== target) {
    if (!uncertain(noImpact)) return;
    return explain('impact', '当时我比较了自己这一票能改变谁出局，去掉这点考虑，我会选另一人。');
  }
  if (winner.own <= runner.own) {
    if (winner.support > runner.support && winner.impact > runner.impact) {
      return explain('support-and-impact', '当时我预计这边更容易合票，也比较了这一票能改变谁出局。');
    }
    return;
  }
  if (wolfProbabilities[target] > wolfProbabilities[runner.target] &&
      winner.goodFinish === runner.goodFinish && winner.wolfFinish === runner.wolfFinish) {
    const close = rounded(winner.own - runner.own) < strategy.support;
    const contrast = pastContrast(view, ballot, audit);
    const pair = `${target}号比${runner.target}号`;
    if (contrast?.source) {
      const effect = verifyClaimImpact(result.context, audit, ballot, contrast.source);
      if (effect) {
        const decision = `当时${contrast.fact}，我才把${target}号排在${runner.target}号前。`;
        const otherwise = effect === 'tie' ? '不算这点我分不出。' : `不算这点我更怀疑${runner.target}号。`;
        return explain('claim', decision + otherwise + (close ? '依据偏弱。' : ''));
      }
    }
    if (contrast) return explain('estimate', '当时' + contrast.fact + '，只作参考。' + (close
      ? `我看${pair}狼面稍高，依据偏弱。`
      : `我估计${pair}狼面更高，算上票型仍排第一。`));
    return explain('estimate', close
      ? `当时我觉得${pair}狼面稍高，这一票依据偏弱。`
      : `当时我估计${target}号狼面更高，算上票型仍排第一。`);
  }
  return explain('consequence', '当时比较两种出局结果，我觉得让' + target + '号出局更有利。');
}
