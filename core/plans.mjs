import { selectReport } from './disclosure.mjs';

function wolfStatus(estimate) {
  if (estimate?.certain) return estimate.certain.wolf;
  return estimate?.wolf === 0 ? false : estimate?.wolf === 1 ? true : null;
}

export function reviewPlan(view, target, ballotTargets, estimates) {
  const before = view.prior?.findLast(p => p.day === view.day &&
    ['DAY_SPEAK', 'DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(p.action.actionType));
  const previous = before?.audit?.plan;
  const from = before?.action.actionType === 'DAY_SPEAK' ? previous?.target : before?.action.actionData?.targetSeat;
  if (!from || from === target) return null;
  const wasProbe = Boolean(previous?.probe || previous?.defense || previous?.committed === false);
  const priorWolf = before.audit?.wolfProbabilities?.[from];
  let reason;
  if (!ballotTargets.includes(from)) reason = 'candidate-removed';
  else if (view.role !== 'WOLF' && wolfStatus(estimates[from]) === false) reason = 'known-good';
  else if (view.role !== 'WOLF' && target && wolfStatus(estimates[target]) === true) reason = 'known-wolf';
  else if (priorWolf != null && priorWolf !== estimates[from]?.wolf) reason = 'evidence-updated';
  else reason = 'vote-shift';
  return { from, to: target, reason, wasProbe };
}

// 先决定这段话的接收者和任务，再选取该任务需要的证据。
function purpose({ role, pk }, actionType) {
  switch (actionType) {
    case 'LAST_WORD': return { audience: 'survivors', goal: 'advise' };
    case 'DAY_VOTE':
    case 'DAY_VOTE_ABSTAIN': return { audience: 'table', goal: 'explain-vote' };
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

function publicFields(plan) {
  const { self, report, target, probe, reconsider, defense, point, actionType, outlook } = plan;
  const fields = {};
  const last = actionType === 'LAST_WORD';
  const speaking = actionType === 'DAY_SPEAK';
  if (report) {
    fields.身份声明 = [`我是预言家。我第${report.day}晚验${report.seat}号是${report.wolf ? '狼' : '好人'}。`,
      `预言家，${report.seat}号${report.wolf ? '查杀' : '金水'}。`];
  }
  if (point?.kind === 'opening') {
    fields.当前判断 = ['我还没定票。', '待定', '过'];
    fields.行动计划 = '我会对照大家的发言和实际投票。';
    fields.追问 = '请说出你最怀疑的对象和理由。';
    return { fields, required: ['当前判断'] };
  }
  if (reconsider) {
    const earlier = reconsider.from === self ? '我' : `${reconsider.from}号`;
    fields.当前判断 = reconsider.removed ? `${earlier}已不在候选里。` : `我重新评估了之前对${earlier}的判断。`;
  }
  if (actionType === 'DAY_VOTE_ABSTAIN') {
    fields.行动计划 = ['这轮我弃票。', '弃票', '弃'];
  } else if (actionType === 'DAY_VOTE' && target === self) {
    fields.行动计划 = ['这票给我自己。', '自票'];
  } else if (!target || target === self) {
    if (last) fields.行动计划 = ['建议大家核对票型后再决定。', '请对票'];
    else if (defense) fields.行动计划 = ['请先复查上一轮投我的理由。', '请复查'];
    else if (!report) fields.当前判断 = ['我还没定票。', '待定', '过'];
  } else {
    const basis = publicBasis(point, target, self);
    if (basis) fields.判断依据 = basis;
    if (last) fields.行动计划 = [`我建议大家重点看${target}号。`, `看${target}号`];
    else if (defense) fields.行动计划 = [`请把我留下，这轮我建议出${target}号。`, `建议出${target}`];
    else if (probe) fields.当前判断 = [`我想先核对${target}号的判断，还没定票。`, '还没定票。', '待定', '过'];
    else fields.行动计划 = [`我投${target}号。`, `投${target}`];
    if (speaking && !defense && !report?.wolf) {
      const when = plan.alreadySpoke ? '下轮有机会请回答。' : '';
      if (point.kind === 'switch' && !probe) {
        fields.改票条件 = '如果有新证据能解释改票，我会重新考虑。';
        fields.追问 = `${when}${target}号，哪句话让你改了主意？`;
      } else if (probe) {
        fields.追问 = `${when}${target}号，你最怀疑谁，哪条证据最重要？`;
      }
    }
    if (outlook) {
      const state = outlook.tied ? '可能并列领先' : '可能领先';
      fields.判断依据 = `若${outlook.actor}号按表态投${target}号，加上我的票，${target}号${state}。`;
    }
  }
  const required = report ? ['身份声明'] : [];
  if (plan.committed || !report) required.push(probe ? '当前判断' : '行动计划');
  return { fields, required };
}

export function planSpeech(view, chosen, evidence, checks = [], change, sources = {}) {
  const { actionType, target } = chosen;
  const intent = purpose(view, actionType);
  if (intent.audience === 'pack' || intent.audience === 'skill') {
    return { ...intent, ...skillPlan(view, chosen, evidence) };
  }
  const { day, selfSeat, alive, role } = view;
  const speaking = actionType === 'DAY_SPEAK';
  const plan = { actionType, target, ...intent, self: selfSeat, defense: intent.goal === 'defend' };
  if (change && !change.wasProbe && change.to === target) {
    plan.reconsider = { from: change.from, removed: change.reason === 'candidate-removed' };
  }
  const report = selectReport(view, plan, checks);
  if (report) plan.report = report;

  const opening = speaking && !plan.defense && !report &&
    !evidence.events.some(e => ['speech', 'vote', 'reveal'].includes(e.type));
  if (opening) {
    plan.point = { kind: 'opening' };
    plan.alreadySpoke = false;
  } else if (target && target !== selfSeat) {
    plan.point = publicPoint(target, evidence, alive);
    if (speaking) {
      plan.alreadySpoke = evidence.events.some(e => e.type === 'speech' && e.day === day && e.seat === target);
    }
    if (actionType === 'DAY_VOTE' && plan.point.kind === 'question') {
      const outlook = voteOutlook(target, evidence, sources, view);
      if (outlook) plan.outlook = outlook;
    }
  }
  if (speaking && !plan.defense) {
    const hit = report?.wolf && report.seat === target;
    const knownWolf = plan.point?.kind === 'revealed' && plan.point.wolf;
    const concern = !report && ['switch', 'accused', 'rival'].includes(plan.point?.kind);
    const contradicted = concern && role !== 'WOLF' && wolfStatus(sources.estimate?.(target)) === false;
    plan.probe = !(hit || knownWolf || concern && !contradicted);
  }
  plan.committed = actionType === 'DAY_VOTE' || actionType === 'DAY_VOTE_ABSTAIN' ||
    speaking && !plan.defense && !plan.probe;
  return { ...plan, ...publicFields(plan) };
}
