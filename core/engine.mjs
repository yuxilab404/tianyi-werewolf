import { maySeeCheck } from './visibility.mjs';
import { confirmedSpeaking } from './speaking.mjs';
import { boardSize, isSeatKey } from './board.mjs';
import { readTable } from './evidence.mjs';
import { forecastVotes } from './forecast.mjs';
import { infer, weight } from './worlds.mjs';
import { evaluateCandidates, rankCandidates, scoreAction, strategy } from './candidates.mjs';
import { reviewPlan, planSpeech } from './plans.mjs';
import { express } from './speech.mjs';

const daytime = new Set(['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN']);

export const versions = Object.freeze({ algorithmVersion: 'local-rules-14', strategyVersion: strategy.version });

// 替换函数仅用于受控的本地对照。任务解析、合法性、可见性和提交仍由同一条路径负责。
export function createDecider({ algorithmVersion, strategyVersion, semanticVersion, classify, predict = forecastVotes, weigh = weight,
  value = scoreAction, rank = rankCandidates, plan = planSpeech }) {
  if (![algorithmVersion, strategyVersion].every(id => typeof id === 'string' && id.trim())) {
    throw new Error('需要算法和参数版本');
  }
  if (![predict, weigh, value, rank, plan].every(fn => typeof fn === 'function')) throw new Error('决策方法无效');
  if (classify !== undefined || semanticVersion !== undefined) {
    if (typeof classify !== 'function' || typeof semanticVersion !== 'string' || !semanticVersion.trim()) {
      throw new Error('发言理解方法与版本必须同时指定');
    }
  }
  const methods = { algorithmVersion, strategyVersion, semanticVersion, classify, predict, weigh, value, rank, plan };
  return view => evaluate(view, methods);
}

export const decide = createDecider(versions);

// 只传当前窗口需要的字段。原始任务、平台标识和赛后标签均留在核心以外。
function visibleView(input, events) {
  const { role, selfSeat, day, phase, round, pk, pkSeats, lastWordNight, counts, alive,
    options, limits, privateInfo, prior = [] } = input;
  const checks = role === 'SEER' ? privateInfo.checks.filter(c => maySeeCheck(input, c)) : [];
  const speaking = confirmedSpeaking({ ...input, events });
  return { role, selfSeat, day, phase, round, pk, pkSeats, lastWordNight, counts, alive, events,
    ...(speaking && { speaking }),
    ...(input.publicHunter === true && { publicHunter: true }),
    options, limits, prior: prior.filter(p => p.day <= day),
    privateInfo: {
      checks, teammates: role === 'WOLF' ? privateInfo.teammates : [],
      victim: role === 'WITCH' ? privateInfo.victim : null,
      ...(role === 'WITCH' && privateInfo.potions && {
        potions: privateInfo.potions.filter(p => p.day < day || p.day === day &&
          !options.some(o => o.actionType.startsWith('WITCH_'))).map(({ day, seat, kind }) => ({ day, seat, kind })),
      }),
      proposal: role === 'WOLF' ? privateInfo.proposal : null,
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

function evaluate(input, methods) {
  const table = readTable(input, methods.classify);
  const view = visibleView(input, table.events);
  const { options, selfSeat, alive, privateInfo: { checks } } = view;
  const types = options.map(o => o.actionType);
  const isDay = types.some(type => daytime.has(type));
  if (isDay && !alive.includes(selfSeat)) throw new Error('本席已出局，无法进行日间常规行动');
  const voting = types.includes('DAY_VOTE') || types.includes('DAY_VOTE_ABSTAIN');
  const ballotTargets = voting ? options.flatMap(o => o.targets) :
    view.pk && types.includes('DAY_SPEAK') ? (view.pkSeats ?? []).filter(s => alive.includes(s)) : alive;
  const { predictions: votePredictions, reasons: voteReasons } = forecast(view, table, ballotTargets, methods.predict);
  const { estimates, worlds, constraints, excludedByPhase, phaseConflict, reportConflicts, claimEvidence } =
    infer(view, table, checks, isDay, methods.weigh);
  for (const c of constraints) {
    if (c.eventIndex != null) c.eventIndex = table.eventIndices[c.eventIndex];
    if (c.eventIndices) c.eventIndices = c.eventIndices.map(i => table.eventIndices[i]);
  }
  const candidates = evaluateCandidates(view, votePredictions, estimates, ballotTargets, methods.value);
  const alternatives = ordered(candidates, view, methods.rank);
  const selected = alternatives[0];
  const { actionType, target } = selected;
  const change = isDay ? reviewPlan(view, target, ballotTargets, estimates) : null;
  const customPlan = methods.plan !== planSpeech;
  const snapshot = value => customPlan ? structuredClone(value) : value;
  const queries = {
    estimate: seat => snapshot(estimates[seat]), prediction: seat => votePredictions[seat],
    consequences: () => snapshot(selected),
    tied: () => methods.rank === rankCandidates && alternatives[1]?.score === selected.score,
  };
  // 推测可参与加权和预测。公开举证只用规则与模型都认可的说法，不能仅据模型命中指称某人跳身份或改票。
  const publicTable = table.confirmed ?? table;
  const plan = methods.plan(...snapshot([view, selected, publicTable, checks, change]), queries);
  if (customPlan && (plan?.actionType !== actionType || plan.target !== target)) {
    throw new Error('发言规划与已选动作不符');
  }
  const spoken = actionType === 'DAY_SPEAK' || actionType === 'LAST_WORD';
  const action = { actionType, actionData: target && !spoken ? { targetSeat: target } : {} };
  for (const field of ['speech', 'voteReason']) {
    const limit = view.limits?.[field];
    if (limit != null) action[field] = express({ fields: plan.fields, required: plan.required }, limit);
  }
  const { ballots, signals, claims, statements, announced, tentative, cast } = table;
  const { confirmed } = table;
  const audit = {
    version: 2, algorithmVersion: methods.algorithmVersion, strategyVersion: methods.strategyVersion,
    ...(methods.semanticVersion && { semanticVersion: methods.semanticVersion }),
    worlds, constraints, excludedByPhase, phaseConflict, votePredictions, voteReasons,
    ...(claimEvidence && { claimEvidence }),
    ...(reportConflicts && { reportConflicts }),
    evidence: { ballots, signals, statements, claims, announced, tentative, cast,
      ...(confirmed && { confirmed: { ballots: confirmed.ballots, signals: confirmed.signals, claims: confirmed.claims,
        announced: confirmed.announced, tentative: confirmed.tentative } }) },
    alternatives, selected: { actionType, target }, plan, change,
    wolfProbabilities: Object.fromEntries(Object.entries(estimates).map(([s, v]) => [s, v.wolf])),
    roleCertainty: Object.fromEntries(Object.entries(estimates).map(([s, v]) => [s, v.certain])),
  };
  return { action, audit };
}
