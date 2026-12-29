import { historyDay, maySeeCheck, maySeeSkill } from './visibility.mjs';
import { confirmedSpeaking } from './speaking.mjs';
import { boardSize, isSeatKey, isTwelve, isWolf } from './board.mjs';
import { isTwelveAction, twelveData } from './twelve-actions.mjs';
import { readTable } from './evidence.mjs';
import { citationTable, standingPressure } from './citations.mjs';
import { pressureOn } from './suspicion.mjs';
import { permitsForecast } from './language.mjs';
import { forecastVotes } from './forecast.mjs';
import { estimateVoteTable, voteChanges } from './table-vote.mjs';
import { speechEvidence } from './speech-evidence.mjs';
import { villagerCalibration } from './twelve-likelihood.mjs';
import { infer, weight } from './worlds.mjs';
import { evaluateCandidates, rankCandidates, scoreAction, strategy, twelveStrategyVersion } from './candidates.mjs';
import { reviewPlan, planSpeech, nextPlanSpeech } from './plans.mjs';
import { wrapKing } from './twelve-king-election.mjs';
import { wolfMajority, avoidSecondNightGuard } from './wolf-majority.mjs';
import { deliver } from './speech.mjs';
import { ballotImpact } from './ballot-impact.mjs';
import { claimImpact } from './claim-impact.mjs';

const daytime = new Set(['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN']);
const strikeShot = new Set(['WOLF_STRIKE', 'HUNTER_SHOOT', 'HUNTER_PASS']);
const semanticScopes = new Map([
  ['strike-shot-v1', strikeShot],
  ['skills-v1', new Set([...strikeShot, 'WOLF_KING_PASS', 'WOLF_KING_EXPLODE', 'GUARD_ACT', 'GUARD_PASS',
    'WITCH_SAVE', 'WITCH_SKIP_SAVE', 'WITCH_POISON', 'WITCH_SKIP_POISON', 'SEER_CHECK', 'SEER_SKIP_CHECK'])],
]);
export const isSemanticScope = scope => semanticScopes.has(scope);

export const versions = Object.freeze({ algorithmVersion: 'local-rules-35', strategyVersion: strategy.version });
export const twelveVersions = Object.freeze({ ...versions, strategyVersion: twelveStrategyVersion });

// 替换函数仅用于受控的本地对照。任务解析、合法性、可见性和提交仍由同一条路径负责。
export function createDecider({ algorithmVersion, strategyVersion, semanticVersion, semanticScope, classify, tableVersion, tableModel,
  evidenceVersion, scoreSpeeches, claimVersion, coordinationVersion, predict = forecastVotes, weigh = weight,
  value = scoreAction, rank = rankCandidates, research = true, plan = research ? nextPlanSpeech : planSpeech }) {
  if (typeof research !== 'boolean') throw new Error('策略配置无效');
  if (![algorithmVersion, strategyVersion].every(id => typeof id === 'string' && id.trim())) {
    throw new Error('需要算法和参数版本');
  }
  if (![predict, weigh, value, rank, plan].every(fn => typeof fn === 'function')) throw new Error('决策方法无效');
  if (classify !== undefined || semanticVersion !== undefined) {
    if (typeof classify !== 'function' || typeof semanticVersion !== 'string' || !semanticVersion.trim()) {
      throw new Error('发言理解方法与版本必须同时指定');
    }
  }
  if (semanticScope !== undefined && (!isSemanticScope(semanticScope) || !classify ||
      strategyVersion !== twelveStrategyVersion)) throw new Error('语义作用域需要配套的十二人模型');
  if (tableModel !== undefined || tableVersion !== undefined) {
    if (typeof tableModel !== 'function' || typeof tableVersion !== 'string' || !tableVersion.trim() ||
        predict !== forecastVotes || value !== scoreAction || rank !== rankCandidates || weigh !== weight) {
      throw new Error('整桌票向需要独立版本和标准计票方法');
    }
  }
  if (scoreSpeeches !== undefined || evidenceVersion !== undefined) {
    if (typeof scoreSpeeches !== 'function' || typeof evidenceVersion !== 'string' || !evidenceVersion.trim() ||
        weigh !== weight) throw new Error('发言识狼需要独立版本和标准身份权重');
  }
  if (claimVersion !== undefined && (claimVersion !== villagerCalibration || !scoreSpeeches ||
      strategyVersion !== twelveStrategyVersion)) throw new Error('报民校准需要配套的十二人发言识狼模型');
  if (coordinationVersion !== undefined && (coordinationVersion !== 'shared-v1' ||
      strategyVersion !== twelveStrategyVersion || value !== scoreAction || rank !== rankCandidates)) {
    throw new Error('夜刀协商需要受支持的版本和十二人标准评分方法');
  }
  const methods = { algorithmVersion, strategyVersion, semanticVersion, semanticScope, classify, tableVersion, tableModel, coordinationVersion,
    evidenceVersion, scoreSpeeches, claimVersion,
    predict, weigh, value, rank, plan, research };
  return wrapKing(view => evaluate(view, methods), research ? 'combined' : 'off');
}

const eight = createDecider(versions);
const twelve = createDecider(twelveVersions);
export const decide = view => isTwelve(view.counts) ? twelve(view) : eight(view);

// 旧研究工厂保留原规则对照，线上回退使用配套发行及权重。
const priorEight = createDecider({ ...versions, algorithmVersion: 'local-rules-33', research: false });
const priorTwelve = createDecider({ ...twelveVersions, algorithmVersion: 'local-rules-33', research: false });
export const baselineDecide = view => isTwelve(view.counts) ? priorTwelve(view) : priorEight(view);

// 只传当前窗口需要的字段。原始任务、平台标识和赛后标签均留在核心以外。
function visibleView(input, events) {
  const { role, selfSeat, day, phase, round, pk, pkSeats, lastWordNight, counts, alive,
    options, limits, privateInfo, prior = [] } = input;
  const checks = role === 'SEER' ? privateInfo.checks.filter(c => maySeeCheck(input, c)) : [];
  const speaking = confirmedSpeaking({ ...input, events });
  const large = isTwelve(counts);
  const { sheriffSeat, sheriffPk, sheriffCandidates, sheriffEntrants, phaseName, windowKey } = input;
  const cutoff = historyDay(input);
  const coordinating = large && isWolf(role) && round === 2 && options.some(o => o.actionType === 'WOLF_STRIKE');
  return { role, selfSeat, day, phase, round, pk, pkSeats, lastWordNight, counts, alive, events,
    ...(large && { sheriffSeat, sheriffPk, sheriffCandidates, sheriffEntrants, phaseName, windowKey }),
    ...(speaking && { speaking }),
    ...(input.publicHunter === true && { publicHunter: true }),
    options, limits, prior: prior.filter(p => p.day != null && p.day <= cutoff),
    privateInfo: {
      checks, teammates: isWolf(role) ? privateInfo.teammates : [],
      ...(large && isWolf(role) && privateInfo.teammateRoles && {
        teammateRoles: Object.fromEntries(privateInfo.teammates.map(s => [s, privateInfo.teammateRoles[s]])),
      }),
      ...(coordinating && alive.includes(privateInfo.selfProposal) && { selfProposal: privateInfo.selfProposal }),
      ...(coordinating && privateInfo.proposals && {
        proposals: privateInfo.proposals.filter(p => privateInfo.teammates.includes(p.seat) &&
            alive.includes(p.seat) && alive.includes(p.target))
          .map(({ seat, target }) => ({ seat, target })),
      }),
      ...(large && role === 'GUARD' && {
        guards: (privateInfo.guards ?? []).filter(g => maySeeSkill(input, g, 'GUARD'))
          .map(({ day, seat }) => ({ day, seat })),
      }),
      victim: role === 'WITCH' ? privateInfo.victim : null,
      ...(role === 'WITCH' && privateInfo.potions && {
        potions: privateInfo.potions.filter(p => maySeeSkill(input, p, 'WITCH'))
          .map(({ day, seat, kind }) => ({ day, seat, kind })),
      }),
      proposal: coordinating || !large && role === 'WOLF' ? privateInfo.proposal : null,
    } };
}

function forecast(view, table, targets, predict) {
  const { alive, selfSeat, pk, day, round = pk ? 2 : 1 } = view;
  const { announced, tentative, cast, ballots, statements } = table;
  const result = predict({ alive: [...alive], selfSeat, pk, day, round },
    structuredClone({ announced, tentative, cast, ballots, statements }), [...targets]);
  const predictions = result?.predictions ?? result;
  const size = boardSize(view.counts);
  const allowAbstain = view.options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  if (!predictions || Object.getPrototypeOf(predictions) !== Object.prototype) throw new Error('非法票向预测');
  for (const [actor, target] of Object.entries(predictions)) {
    if (!isSeatKey(actor, size) || !alive.includes(+actor) || +actor === selfSeat ||
        pk && targets.includes(+actor) || !targets.includes(target) && !(allowAbstain && target === null) ||
        ballots.some(b => b.actor === +actor && b.day === day && b.round === round)) {
      throw new Error('非法票向预测');
    }
  }
  return { predictions, reasons: result.reasons ?? {} };
}

function ordered(candidates, view, rank) {
  if (!candidates.length) throw new Error('缺少合法行动');
  if (rank === rankCandidates) return rank(candidates, view);
  // 外部排序只能选择排列。返回的目标和评分一律取自原候选。
  const copy = structuredClone(candidates);
  const original = new Map(copy.map((item, i) => [item, candidates[i]]));
  const result = rank(copy, structuredClone(view));
  if (!Array.isArray(result) || result.length !== original.size || new Set(result).size !== original.size ||
      !Array.from(result).every(v => original.has(v))) throw new Error('非法候选排序');
  return result.map(v => original.get(v));
}

// 可替换的选择器只在当前决策已批准的语句中取舍。即使目标字段没变，也不允许换掉主张文字。
function checkSelection(plan, approved) {
  if (plan?.actionType !== approved.actionType || plan.target !== approved.target || !plan.fields ||
      !Array.isArray(plan.required) || approved.required.some(k => !plan.required.includes(k))) {
    throw new Error('发言规划与已选动作不符');
  }
  for (const [key, items] of Object.entries(plan.fields)) {
    const allowed = [approved.fields[key]].flat();
    if (!Object.hasOwn(approved.fields, key) || [items].flat().some(text => !allowed.includes(text)) ||
        approved.dependsOn?.[key]?.some(k => !plan.dependsOn?.[key]?.includes(k))) {
      throw new Error('发言规划包含未批准的主张');
    }
  }
  // 筛选器不能把试探写入跨轮承诺，也不能伪造历史答复。按获准原句重新映射下标。
  const { fields, required, priority, dependsOn } = plan;
  const answers = approved.answers?.map(item => {
    const remap = indices => {
      const texts = indices.map(i => [approved.fields[item.field]].flat()[i]);
      return [fields[item.field]].flat().flatMap((s, i) => texts.includes(s) ? [i] : []);
    };
    return { ...item, variants: remap(item.variants), ...(item.named && { named: remap(item.named) }) };
  });
  return { ...approved, fields, required, priority, dependsOn, ...(answers && { answers }) };
}

function answerDelivery(plan, selected) {
  return plan.questions.flatMap(q => q.topics.map(topic => {
    const approvals = plan.answers.filter(a => a.id === q.id && a.topic === topic);
    const approved = approvals.find(a => selected.some(s => s.field === a.field && a.variants.includes(s.variant))) ??
      approvals.find(a => selected.some(s => s.field === a.field)) ?? approvals[0];
    const kept = selected.find(item => item.field === approved?.field);
    const delivered = Boolean(kept && approved.variants.includes(kept.variant));
    const result = { id: q.id, actor: q.actor, eventIndex: q.eventIndex, topic, delivered };
    if (approved) result.field = approved.field;
    if (delivered && approved.withheld) result.withheld = true;
    if (!delivered) result.reason = !approved ? 'not-approved' : kept ? 'variant' : 'omitted';
    return result;
  }));
}

// 行动和离线估计先验必须看到同一份事件、技能和轮次。
export function readWindow(input, classify) {
  const table = readTable(input, classify);
  return { table, view: visibleView(input, table.events) };
}

export function semanticActive(input, semanticScope) {
  const scope = semanticScopes.get(semanticScope);
  if (scope && !isTwelve(input.counts)) throw new Error('语义作用域只适用于十二人');
  // 整个合法菜单都须在范围内。发言可附带王爆，不能单凭其中一项启动模型。
  return !scope || (input.options.length > 0 && input.options.every(o => scope.has(o.actionType)));
}

function evaluate(input, methods) {
  const scope = semanticScopes.get(methods.semanticScope);
  const active = semanticActive(input, methods.semanticScope);
  const classify = active ? methods.classify : undefined;
  const { table, view } = readWindow(input, classify);
  const { options, selfSeat, alive, privateInfo: { checks } } = view;
  const types = options.map(o => o.actionType);
  if (methods.coordinationVersion && isTwelve(view.counts) && isWolf(view.role) && types.includes('WOLF_STRIKE')) {
    view.coordinateStrike = true;
  }
  const isDay = types.some(type => daytime.has(type));
  if ((isDay || types.some(type => type.startsWith('WOLF_KING_'))) && !alive.includes(selfSeat)) {
    throw new Error('本席已出局，无法进行日间常规行动');
  }
  const voting = types.includes('DAY_VOTE') || types.includes('DAY_VOTE_ABSTAIN');
  const ballotTargets = voting ? options.flatMap(o => o.targets) :
    view.pk && types.includes('DAY_SPEAK') ? (view.pkSeats ?? []).filter(s => alive.includes(s)) : alive;
  const { predictions: votePredictions, reasons: voteReasons } = !isDay && types.some(isTwelveAction) ?
    { predictions: {}, reasons: {} } : forecast(view, table, ballotTargets, methods.predict);
  const speech = voting && methods.scoreSpeeches ? speechEvidence(view, table.eventIndices, methods.scoreSpeeches) : undefined;
  const { estimates, worlds, constraints, excludedByPhase, phaseConflict, reportConflicts, claimEvidence, inferenceMethod } =
    infer(view, table, checks, isDay, methods.weigh, speech, { claimVersion: methods.claimVersion });
  for (const c of constraints) {
    if (c.eventIndex != null) c.eventIndex = table.eventIndices[c.eventIndex];
    if (c.eventIndices) c.eventIndices = c.eventIndices.map(i => table.eventIndices[i]);
  }
  const tableVote = voting && !phaseConflict && methods.tableModel ? estimateVoteTable(view, methods.tableModel) : undefined;
  const changes = tableVote && voteChanges(tableVote, selfSeat, votePredictions);
  const candidates = evaluateCandidates(view, votePredictions, estimates, ballotTargets, methods.value, changes);
  const standardScores = methods.rank === rankCandidates && methods.value === scoreAction;
  const coordinated = methods.research && standardScores && !phaseConflict;
  const ranked = ordered(candidates, view, methods.rank);
  const majority = coordinated && voting && wolfMajority(ranked, view);
  const avoidance = coordinated && view.coordinateStrike && view.day === 2 &&
    avoidSecondNightGuard(ranked, view, citationTable(table.confirmed ?? table, view.counts));
  const alternatives = majority?.alternatives ?? avoidance?.alternatives ?? ranked;
  const selected = alternatives[0];
  const { actionType, target } = selected;
  const change = daytime.has(actionType) ? reviewPlan(view, target, ballotTargets, estimates) : null;
  const customPlan = methods.plan !== planSpeech && methods.plan !== nextPlanSpeech;
  const snapshot = value => customPlan ? structuredClone(value) : value;
  const queries = {
    ballotImpact: actionType === 'DAY_SPEAK' && !phaseConflict && standardScores && methods.weigh === weight
      ? ballotImpact(view, table, estimates, subset => infer(view, subset, checks, isDay).estimates) : undefined,
    estimate: seat => snapshot(estimates[seat]), prediction: seat => votePredictions[seat],
    forecast: seat => {
      const reason = voteReasons[seat];
      if (methods.predict !== forecastVotes || !reason) return;
      const vote = table.statements.find(s => s.eventIndex === reason.eventIndex && s.actor === seat &&
        s.speaker === seat && s.kind === 'vote' && s.target === reason.target &&
        (s.mode === 'direct' || s.tentative));
      if (!vote || vote.estimate?.conditional || vote.estimate?.withheld || vote.estimate?.conflict) return;
      if (vote.estimate && !permitsForecast(input.events[vote.eventIndex], boardSize(view.counts),
        vote.target, vote.estimate.anchor)) return;
      return { ...reason };
    },
    consequences: () => snapshot(selected),
    compare: () => snapshot(alternatives),
    standardScores,
    // 只移除预测票，保留原身份估计、候选、硬约束和同分次序。
    withoutSupport: () => {
      if (!standardScores || actionType !== 'DAY_SPEAK' || voting) return;
      const rows = evaluateCandidates(view, {}, estimates, ballotTargets);
      return rankCandidates(rows, view)[0]?.target;
    },
    supports: (eventIndex, kind, target) => !classify || table.statements.some(s =>
      s.eventIndex === eventIndex && s.actor === s.speaker && s.kind === kind && s.target === target &&
      s.estimate && !s.estimate.withheld && !s.estimate.conflict && !s.estimate.conditional && s.mode === 'uncertain'),
    pressure: () => pressureOn(view, standingPressure(table, view.counts)),
    tied: () => !majority && methods.rank === rankCandidates && alternatives[1]?.score === selected.score,
  };
  // 推测可参与加权和预测。公开举证只用规则与模型都认可的说法，不能仅据模型命中指称某人跳身份或改票。
  const publicTable = table.confirmed ?? table;
  const args = [view, selected, publicTable, checks, change];
  const proposed = methods.plan(...snapshot(args), customPlan ? { ...queries } : queries);
  const plan = customPlan ? checkSelection(proposed, planSpeech(...args, queries)) : proposed;
  const spoken = actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD';
  const actionData = isTwelveAction(actionType) ? twelveData(view, selected) :
    target && !spoken ? { targetSeat: target } : {};
  const action = { actionType, actionData };
  const delivery = {};
  for (const field of ['speech', 'voteReason']) {
    const limit = view.limits?.[field];
    if (limit == null) continue;
    const { fields, required, priority, dependsOn, answers } = plan;
    const result = deliver({ fields, required, priority, dependsOn, answers }, limit);
    action[field] = result.text;
    delivery[field] = result.delivery;
    if (field === 'speech' && plan.questions?.length) {
      delivery[field].answers = answerDelivery(plan, result.delivery.selected);
    }
  }
  const { ballots, signals, claims, statements, announced, tentative, cast } = table;
  const { confirmed } = table;
  const audit = {
    version: 2, algorithmVersion: methods.algorithmVersion, strategyVersion: methods.strategyVersion,
    ...(scope && { semanticScope: methods.semanticScope, semanticActive: active }),
    ...(classify && { semanticVersion: methods.semanticVersion }),
    ...(methods.tableVersion && { tableVersion: methods.tableVersion }),
    ...(methods.coordinationVersion && { coordinationVersion: methods.coordinationVersion }),
    ...(methods.evidenceVersion && { evidenceVersion: methods.evidenceVersion }),
    ...(methods.claimVersion && { claimVersion: methods.claimVersion }),
    ...(speech && methods.claimVersion && isTwelve(view.counts) && {
      calibratedClaims: claimEvidence.filter(c => c.claimed === 'VILLAGER').map(c => c.seat),
    }),
    ...(speech && { speechEvidence: speech }),
    ...(tableVote && { tableVote }),
    worlds, constraints, excludedByPhase, phaseConflict, votePredictions, voteReasons,
    ...(inferenceMethod && { inferenceMethod }),
    ...(claimEvidence && { claimEvidence }),
    ...(reportConflicts && { reportConflicts }),
    evidence: { ballots, signals, statements, claims, announced, tentative, cast,
      ...(table.voteSource && { voteSource: table.voteSource }),
      ...(table.sheriffBallots && { sheriffBallots: table.sheriffBallots }),
      ...(confirmed && { confirmed: { ballots: confirmed.ballots, signals: confirmed.signals, claims: confirmed.claims,
        announced: confirmed.announced, tentative: confirmed.tentative } }) },
    alternatives, selected: { actionType, target, ...(isTwelve(view.counts) && { actionData: { ...actionData } }) },
    plan, delivery, change,
    ...(majority && { wolfMajority: majority.reason }),
    ...(avoidance && { strikeAvoidance: avoidance.reason }),
    ...(voting && { ballotMethod: majority ? 'wolfMajority' : standardScores ? 'scoreVote' : 'custom' }),
    wolfProbabilities: Object.fromEntries(Object.entries(estimates).map(([s, v]) => [s, v.wolf])),
    roleCertainty: Object.fromEntries(Object.entries(estimates).map(([s, v]) => [s, v.certain])),
  };
  if (voting && !speech && standardScores && methods.weigh === weight && methods.predict === forecastVotes) {
    const impact = claimImpact(view, table, audit, reduced => infer(view, reduced, checks, isDay));
    if (impact) audit.claimImpact = impact;
  }
  return { action, audit };
}
