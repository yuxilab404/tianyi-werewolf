// 投票理由只有本人可见。公开说明必须有平台票型，不能用本地提交代替。
const voting = type => type === 'DAY_VOTE' || type === 'DAY_VOTE_ABSTAIN';

export function wolfStatus(estimate) {
  if (estimate?.certain) return estimate.certain.wolf;
  return estimate?.wolf === 0 ? false : estimate?.wolf === 1 ? true : null;
}

export function reviewPlan(view, target, ballotTargets, estimates) {
  const before = view.prior?.findLast(p => p.day === view.day &&
    (p.action.actionType === 'DAY_SPEAK' || voting(p.action.actionType)));
  const previous = before?.audit?.plan;
  const speech = before?.action.actionType === 'DAY_SPEAK';
  const from = speech ? previous?.target : before?.action.actionData?.targetSeat;
  if (!from || from === target) return null;
  const wasProbe = Boolean(speech && (!previous?.committed || previous.probe || previous.defense));
  const priorWolf = before.audit?.wolfProbabilities?.[from];
  let reason;
  if (!ballotTargets.includes(from)) reason = 'candidate-removed';
  else if (view.role !== 'WOLF' && wolfStatus(estimates[from]) === false) reason = 'known-good';
  else if (view.role === 'SEER' && target && [from, target].every(seat =>
    previous?.reports?.some(c => c.wolf && c.seat === seat))) reason = 'another-check';
  else if (view.role !== 'WOLF' && target && wolfStatus(estimates[target]) === true) reason = 'known-wolf';
  else if (priorWolf != null && Math.abs(priorWolf - estimates[from]?.wolf) > 1e-9) reason = 'evidence-updated';
  else reason = 'vote-shift';
  return { from, to: target, reason, wasProbe };
}

export function reasonText({ from, reason }, self) {
  const earlier = from === self ? '我' : `${from}号`;
  switch (reason) {
    case 'candidate-removed': return `${earlier}已不在候选里。`;
    case 'known-good': return `我已确认${earlier}是好人。`;
    case 'another-check': return '两席都是我的查杀，按更新后的票型合票。';
    case 'known-wolf': return '有可投的确定狼人。';
    case 'evidence-updated': return `我对${earlier}的身份判断有变化。`;
    case 'vote-shift': return '我重新比较了各票向的出局风险。';
  }
}

// 只说明最近一次已核实的失约。跨天只追溯到上一天，不重复交代。
export function confirmedChange(view, evidence) {
  const { prior, day, selfSeat } = view;
  if (!prior?.length) return;
  for (let index = prior.length - 1; index >= 0; --index) {
    const row = prior[index];
    if (row.day < day - 1) break;
    if (!voting(row.action.actionType)) continue;
    const change = row.audit?.change;
    if (!change || change.wasProbe || !reasonText(change, selfSeat)) continue;
    const pledged = prior[index - 1];
    if (pledged?.day !== row.day || pledged.action.actionType !== 'DAY_SPEAK' ||
        !pledged.audit?.plan?.committed || pledged.audit.plan.target !== change.from) continue;
    const target = row.action.actionData?.targetSeat ?? null;
    if (target !== change.to || target === change.from) continue;
    const spoken = evidence.events.some(e => e.type === 'speech' && e.seat === selfSeat &&
      e.day === row.day && !e.lastWord && e.text === pledged.action.speech);
    const ballot = evidence.ballots.find(b => b.actor === selfSeat && b.day === row.day &&
      b.round === 1 && b.target === target);
    if (!spoken || !ballot) continue;
    if (prior.slice(index + 1).some(p => p.audit?.plan?.correction?.day === row.day &&
      p.action.speech?.includes('【改票说明】'))) return;
    return { day: row.day, from: change.from, to: target, reason: change.reason, eventIndex: ballot.eventIndex };
  }
}

export function correctionText(change, self) {
  const cast = change.to ? `实际投了${change.to}号` : '实际弃票';
  return `第${change.day}天我说投${change.from}号，${cast}。` + reasonText(change, self);
}
