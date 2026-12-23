import { disclosure } from './disclosure.mjs';
import { roleFields, addressAnswer } from './role-fields.mjs';
import { confirmedChange, correctionText, reasonText, wolfStatus } from './commitments.mjs';
import { boardSize } from './board.mjs';
import { speechTokens } from './seat-text.mjs';

export { reviewPlan } from './commitments.mjs';

// 先决定这段话的接收者和任务，再选取该任务需要的证据。
function purpose({ role, pk }, actionType) {
  switch (actionType) {
    case 'LAST_WORD': return { audience: 'survivors', goal: 'advise' };
    case 'DAY_VOTE':
    case 'DAY_VOTE_ABSTAIN': return { audience: 'self', goal: 'explain-vote' };
    case 'DAY_SPEAK':
      if (pk) return { audience: 'voters', goal: 'defend' };
      return { audience: 'table', goal: role === 'SEER' ? 'review-check' : 'assess' };
    case 'WOLF_KILL': return { audience: 'pack', goal: 'coordinate' };
    default: return { audience: 'skill', goal: 'confirm' };
  }
}

function publicPoint(target, evidence, alive) {
  const revealed = evidence.events.findLast(e => e.type === 'reveal' && e.seat === target);
  if (revealed) return { kind: 'revealed', wolf: revealed.role === 'WOLF' };
  const accusation = evidence.signals.findLast(s => s.kind === 'checkWolf' && s.target === target);
  if (accusation) {
    const defense = evidence.signals.findLast(s => s.kind === 'checkGood' && s.target === target);
    if (defense) return { kind: 'conflict', by: accusation.actor, against: defense.actor };
  }
  const moved = evidence.ballots.findLast(b => b.actor === target && b.promised && b.promised !== b.target);
  if (moved) return { kind: 'switch', day: moved.day, from: moved.promised, to: moved.target,
    eventIndex: moved.eventIndex, promiseEventIndex: moved.promiseEventIndex };
  if (accusation) return { kind: 'accused', by: accusation.actor };
  if (evidence.claims[target] === 'SEER') {
    const rival = Object.keys(evidence.claims).map(Number).find(s => s !== target && evidence.claims[s] === 'SEER');
    if (rival) return { kind: 'rival', rival };
  }
  const push = evidence.signals.findLast(s => s.actor === target && ['suspect', 'vote'].includes(s.kind));
  if (push) return { kind: push.kind, other: push.target };
  if (evidence.tentative?.[target]) return { kind: 'lean', other: evidence.tentative[target] };
  const ballot = evidence.ballots.findLast(b => b.actor === target && b.target);
  if (ballot) return { kind: 'ballot', day: ballot.day, to: ballot.target };
  const stance = evidence.signals.findLast(s => s.target === target && ['suspect', 'vote'].includes(s.kind));
  if (stance) return { kind: 'pressure', by: stance.actor, position: stance.kind, eventIndex: stance.eventIndex };
  if (alive.length <= 4) return { kind: 'endgame' };
  return { kind: 'question' };
}

// 只在技能窗口生成该渠道允许的内容。白天发言不会复用夜间计划。
function skillPlan(view, chosen, evidence) {
  const { actionType, target } = chosen;
  const self = target === view.selfSeat;
  const skill = (move, short, reason = '') => ({
    actionType, target, required: ['行动计划'],
    fields: { 行动计划: [move + reason, move, short] },
  });
  switch (actionType) {
    case 'WOLF_KILL': {
      const proposal = view.privateInfo.proposal;
      const intro = !proposal ? '我提议' : chosen.proposed ? '同意，' : '换刀，';
      const reason = chosen.ally ? '' :
        chosen.wolfFinish === 1 ? '这一刀有机会直接屠边。' :
        evidence.claims[target] === 'SEER' ? '这位跳过预言家，先防下一次查验。' :
        evidence.claims[target] === 'WITCH' ? '这位跳过女巫，先防后续用药。' :
        chosen.wolfFinish > 0 ? '这位可能是最后一神或最后一民。' : '先统一目标。';
      return skill(intro + (self ? '我自刀。' : `刀${target}号。`), `刀${target}`, reason);
    }
    case 'SEER_CHECK':
      return skill(`我验${target}号。`, `验${target}`, chosen.known ? '这个目标的阵营已明确。' :
        chosen.attention ? '这里已有争议，先验清楚。' : '好人就换方向，验出狼就把票往这里收。');
    case 'WITCH_SAVE':
      return skill(self ? '我自救。' : `我救${target}号。`, `救${target}`, '争取给白天留一票。');
    case 'WITCH_POISON':
    case 'HUNTER_SHOOT': {
      const verb = actionType === 'WITCH_POISON' ? '毒' : '带走';
      return skill(`我${verb}${target}号。`, `${verb}${target}`,
        chosen.goodFinish > 0 ? '有机会除掉最后一狼。' : '这里嫌疑较大，但有误判风险。');
    }
    case 'WITCH_SKIP_POISON':
      return skill('我先留毒。', '留毒', view.options.some(o => o.targets.length) ?
        '毒错会再少一张好人票。' : '这轮没有合法目标。');
    case 'WITCH_SKIP_SAVE':
      return skill('我不救。', '不救');
    case 'SEER_SKIP_CHECK':
      return skill('这轮不验。', '不验');
    case 'HUNTER_PASS':
      return skill('我不开枪。', '不开枪');
    default:
      throw new Error('没有对应的技能计划');
  }
}

function publicBasis(point, target, self) {
  const name = seat => seat === self ? '我' : `${seat}号`;
  switch (point.kind) {
    case 'revealed':
      return `平台已公布${target}号是${point.wolf ? '狼' : '好人'}。`;
    case 'conflict':
      return `${name(point.by)}报${target}号查杀，${name(point.against)}却报同一人金水，两种说法冲突。`;
    case 'switch':
      return `${target}号第${point.day}天说投${name(point.from)}，实际${point.to ? '投了' + name(point.to) : '弃票'}。`;
    case 'accused':
      return `${name(point.by)}报过${target}号查杀，这条说法需要核对。`;
    case 'rival':
      return `${target}号和${name(point.rival)}都自称预言家。`;
    case 'vote':
      return `${target}号说要投${name(point.other)}。`;
    case 'lean':
      return `${target}号倾向投${name(point.other)}，还没定票。`;
    case 'suspect':
      return `${target}号怀疑${name(point.other)}。`;
    case 'ballot':
      return `第${point.day}天${target}号投给了${name(point.to)}。`;
    case 'pressure':
      return `${point.by}号${point.position === 'vote' ? '说要投' : '怀疑'}${target}号，这只是他的表态。`;
    case 'endgame':
      return '存活人数已经不多，一票就可能改变结果。';
  }
}

// 票向只用于判断某个公开表态是否可能与本票合流。没有表态时不查询预测。
function voteOutlook(target, { announced, tentative }, sources, { alive, selfSeat, pk, pkSeats }) {
  const actor = alive.find(s => s !== selfSeat && !(pk && pkSeats?.includes(s)) &&
    (announced?.[s] ?? tentative?.[s]) === target && sources.prediction?.(s) === target);
  if (!actor) return;
  const result = sources.consequences?.();
  if (!result?.support || !result.leaders?.includes(target)) return;
  return { actor, tied: result.leaders.length > 1 };
}

// 只处理句首写明受话人的直接提问。问题只选择已有栏目，不能授权亮牌或增加事实。
function addressedQuestion(text, view, ballots) {
  const [seat, suffix] = speechTokens(text, boardSize(view.counts));
  if (seat?.target !== view.selfSeat || suffix?.c !== '号') return;
  const body = text.slice(suffix.end).normalize('NFKC').replace(/[^\S\n\r]/gu, '');
  const question = body.match(/^(?:[,:]|(?=你))([^。!?"'“”‘’「」『』\n\r]+)\?/)?.[1];
  const verb = question?.match(/(投|票)|(验|金水|查杀)|身份|预言家|猎人|女巫|守卫|平民|村民|狼人/);
  if (!verb || /[号我他她]/.test(question.slice(0, verb.index))) return;
  if (!verb[1]) return { topic: verb[2] ? 'checks' : 'identity' };
  const day = /昨天|昨日/.test(question) ? view.day - 1 : /今天|今日/.test(question) ? view.day : null;
  const round = question.includes('首投') ? 1 : question.includes('复投') ? 2 : null;
  // “投给谁了”与“已经决定投谁了”只有前者表示已投。缺少时态时仍按原计划发言。
  const earlier = /昨天|昨日|上(?:一)?轮|上次|刚才|之前/.test(question);
  const intent = /打算|会|准备|计划|决定|倾向|想投|要投/.test(question);
  const cast = /已(?:经)?(?:投|弃票|改票)|实投|投过|(?:投|票)[^,;]*了|弃了/.test(question);
  if (!earlier && (intent || !cast && !round && !question.includes('改票'))) {
    if (intent || /今天|今日|本轮|这轮|下轮|现在/.test(question)) return { topic: 'plan' };
    return;
  }
  const ballot = ballots.findLast(b => b.actor === view.selfSeat && (day === null || b.day === day)
    && (!round || b.round === round));
  return { topic: 'ballot', ...(ballot && { ballot }) };
}

// 优先回应对本席的直接查杀、怀疑和票向。
function responseTo(view, evidence) {
  const { day, selfSeat } = view;
  for (const kind of ['checkWolf', 'suspect', 'vote']) {
    const issue = evidence.signals?.findLast(s => s.target === selfSeat && s.day === day && s.kind === kind);
    if (issue) return { actor: issue.actor, kind, eventIndex: issue.eventIndex };
  }
  const lean = Object.keys(evidence.tentative ?? {}).map(Number)
    .find(actor => actor !== selfSeat && evidence.tentative[actor] === selfSeat);
  if (lean) return { actor: lean, kind: 'lean' };
  for (let index = evidence.events.length - 1; index >= 0; index--) {
    const e = evidence.events[index];
    if (e.type !== 'speech' || e.day !== day || e.seat === selfSeat || !/[?？]/.test(e.text)) continue;
    const question = addressedQuestion(e.text, view, evidence.ballots);
    if (question) return { actor: e.seat, kind: 'address', eventIndex: evidence.eventIndices[index], ...question };
  }
}

function requiredFields(plan) {
  if (plan.goal === 'explain-vote') return ['行动计划'];
  const required = [];
  if (plan.identity && plan.identity !== 'VILLAGER') required.push('身份声明');
  if (plan.report) required.push('查验结果');
  if (plan.potions) required.push('用药记录');
  if (plan.guards) required.push('守护记录');
  if (plan.committed || plan.defense || plan.actionType === 'LAST_WORD' && !required.length) {
    required.push('行动计划');
  } else if (!required.length) required.push('当前判断');
  return required;
}

function ballotBasis(plan) {
  const { target, self, point, outlook } = plan;
  if (plan.actionType === 'DAY_VOTE_ABSTAIN') {
    return plan.noTargets ? '本轮没有可投的候选人。' : '比较候选和弃票的出局风险后，我选择不投。';
  }
  if (target === self) return '在本轮允许的选项中，我选择自票。';
  if (plan.checkedWolf) return `我的查验已确认${target}号是狼。`;
  if (outlook) {
    const state = outlook.tied ? '可能并列领先' : '可能领先';
    return `若${outlook.actor}号按表态投${target}号，加上我的票，${target}号${state}。`;
  }
  if (plan.rivals?.includes(target)) return '对方的身份声明与我的身份冲突。';
  if (point?.kind === 'question') {
    if (plan.tied) return '候选同分，没有能区分这些席位的依据，按席位轮序选择。';
    return '按当前身份估计和票型比较了出局风险，结果仍有不确定性。';
  }
  return publicBasis(point, target, self);
}

function opposedBy(plan, seat) {
  return plan.rivals?.includes(seat) || plan.response?.kind === 'checkWolf' && plan.response.actor === seat ||
    plan.contrary?.actor === seat;
}

function publicFields(plan, limit) {
  const { self, target, probe, reconsider, defense, point, actionType, correction } = plan;
  const fields = {};
  const last = actionType === 'LAST_WORD';
  if (correction) fields.改票说明 = correctionText(correction, self);
  if (plan.goal === 'explain-vote') {
    if (reconsider) fields.改票说明 = reasonText(reconsider, self);
    fields.判断依据 = ballotBasis(plan);
    fields.行动计划 = actionType === 'DAY_VOTE_ABSTAIN' ? ['这轮我弃票。', '弃票', '弃'] :
      target === self ? ['这票给我自己。', '自票'] : [`我投${target}号。`, `投${target}`];
  } else {
    const basis = target && target !== self && publicBasis(point, target, self);
    const focused = plan.checkedWolf || opposedBy(plan, target);
    if (basis && !(plan.response?.actor === target && point.kind === plan.response.kind) &&
        !(plan.rivals && point.kind === 'rival')) fields.判断依据 = basis;
    if (last) {
      fields.行动计划 = target && target !== self && (basis || focused)
        ? [`我建议大家重点看${target}号。`, `看${target}号`]
        : ['建议大家核对票型后再决定。', '请对票'];
    } else if (defense) {
      fields.行动计划 = target && target !== self
        ? [`请把我留下，这轮我建议出${target}号。`, `建议出${target}`]
        : ['请先复查上一轮投我的理由。', '请复查'];
    } else if (!probe) {
      fields.行动计划 = [`我投${target}号。`, `投${target}`];
      if (plan.otherHit) fields.改票条件 = '若另一名查杀更有机会出局，我会重新考虑合票。';
    } else if (plan.lean) {
      fields.当前判断 = [`我倾向投${target}号，尚未定票。`, `倾向${target}号`, '待定', '过'];
      if (point.kind === 'switch') {
        fields.改票条件 = '如果有新证据能解释改票，我会重新考虑。';
        if (!plan.alreadySpoke) fields.追问 = `${target}号，哪条信息让你改票？`;
      } else if (plan.rivals?.includes(target)) {
        fields.改票条件 = '若对方退水，我会重新评估。';
      } else if (point.kind === 'accused' || focused) {
        fields.改票条件 = '若查验说法被撤回或出现反证，我会重新评估。';
      }
    } else {
      fields.当前判断 = ['我还没定票。', '待定', '过'];
      if (plan.tied && !basis) fields.判断依据 = '现有信息不足以区分并列候选。';
      fields.行动计划 = '我会对照大家的发言和实际投票。';
      if (point?.kind === 'opening' && !plan.reports) fields.追问 = '请说出你最怀疑的对象和理由。';
    }
  }
  const required = requiredFields(plan);
  const action = required.includes('行动计划') ? fields.行动计划 : undefined;
  const approved = { ...roleFields(plan, limit, action), ...fields };
  return { fields: addressAnswer(plan, approved), required };
}

export function planSpeech(view, chosen, evidence, checks = [], change, sources = {}) {
  const { actionType, target } = chosen;
  const intent = purpose(view, actionType);
  if (intent.audience === 'pack' || intent.audience === 'skill') {
    return { ...intent, ...skillPlan(view, chosen, evidence) };
  }
  const { day, selfSeat, alive, role } = view;
  const speaking = actionType === 'DAY_SPEAK';
  const ballot = intent.goal === 'explain-vote';
  const plan = { actionType, target, ...intent, self: selfSeat, defense: intent.goal === 'defend' };
  if (ballot && change && !change.wasProbe && change.to === target) {
    plan.reconsider = { from: change.from, reason: change.reason };
  }
  if (!ballot) {
    const correction = confirmedChange(view, evidence);
    if (correction) plan.correction = correction;
  }
  const response = responseTo(view, evidence);
  if (response) plan.response = response;
  Object.assign(plan, disclosure(view, plan, evidence, checks));
  if (plan.reports) {
    const conflict = evidence.signals?.findLast(s => ['checkWolf', 'checkGood'].includes(s.kind) &&
      plan.reports.some(c => c.seat === s.target && c.wolf !== (s.kind === 'checkWolf')));
    if (conflict) plan.contrary = conflict;
  }
  if (plan.reports?.some(c => c.seat === target && c.wolf) ||
      ballot && role === 'SEER' && target && Array.isArray(checks) &&
      checks.some(c => c.seat === target && c.wolf === true && c.day >= 1 && c.day <= day)) plan.checkedWolf = true;
  const opening = speaking && !plan.defense && !plan.reports &&
    !evidence.events.some(e => ['speech', 'vote', 'reveal'].includes(e.type));
  if (opening) {
    plan.point = { kind: 'opening' };
    plan.alreadySpoke = false;
  } else if (target && target !== selfSeat) {
    plan.point = publicPoint(target, evidence, alive);
    if (speaking) {
      plan.alreadySpoke = evidence.events.some(e => e.type === 'speech' && e.day === day && e.seat === target);
    }
    if (Number.isFinite(chosen.score) && plan.point.kind === 'question' && sources.tied?.()) plan.tied = true;
    if (actionType === 'DAY_VOTE' && ['question', 'pressure'].includes(plan.point.kind)) {
      const outlook = voteOutlook(target, evidence, sources, view);
      if (outlook) plan.outlook = outlook;
    }
  }
  if (actionType === 'DAY_VOTE_ABSTAIN') plan.noTargets = !view.options.some(o => o.targets.length);
  if (speaking && !plan.defense) {
    const knownWolf = plan.point?.kind === 'revealed' && plan.point.wolf;
    plan.probe = !(plan.checkedWolf || knownWolf);
    const other = plan.reports?.find(c => c.wolf && c.seat !== target && alive.includes(c.seat));
    if (plan.checkedWolf && other) plan.otherHit = other.seat;
    const concern = ['switch', 'accused', 'rival'].includes(plan.point?.kind);
    if (plan.probe && (opposedBy(plan, target) || concern) && !(role !== 'WOLF' &&
        wolfStatus(sources.estimate?.(target)) === false)) plan.lean = true;
  }
  plan.committed = speaking && !plan.defense && !plan.probe;
  return { ...plan, ...publicFields(plan, view.limits?.speech) };
}
