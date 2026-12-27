import { appealContext, approveRequests, compareSpeechActions } from './appeal-action.mjs';
import { confirmedSpeaking } from './speaking.mjs';
import { comparisonBallots } from './stance-evidence.mjs';

// 只有获准讨论的同一轮放逐票能用来追问。听众已说完仍能改票，但不能替本席继续追问。
function ballotQuestion(plan, table, pending) {
  const { target, outreach, stance } = plan;
  const question = outreach.inquiry;
  if (question?.kind !== 'comparison' || question.target !== target ||
      !pending.includes(question.actor) || !plan.fields.追问 || !stance.drivers.includes('ballot')) return plan;
  const ballot = comparisonBallots(table).find(b => b.actor === target && b.target &&
    stance.evidenceRefs.includes(b.eventIndex));
  if (!ballot) return plan;
  const when = '第' + ballot.day + '天' + (ballot.round === 1 ? '首投' : '复投');
  const probe = [question.actor + '号，请核对' + when + target + '号投给' + ballot.target +
    '号的那一票。你怎么看' + target + '号？那一票有依据吗？', ...outreach.probe];
  return { ...plan, fields: { ...plan.fields, 追问: probe }, outreach: { ...outreach, probe,
    inquiry: { ...question, ballotEventIndex: ballot.eventIndex } } };
}

// 记录本轮选择和压力假设，省去重复文案与模拟整桌投法。只把选中的栏目交回渲染器。
function selectedPlan(approved, result) {
  const { selected, model, candidates, plan } = result;
  if (!model || !candidates.some(c => c.admissible && c.kind === 'appeal')) return approved;
  const { kind, actors, gain, prediction, expected, example } = selected;
  const outreach = { ...approved.outreach };
  const { selection } = outreach;
  outreach.action = { model, kind, actors, gain, prediction, expected,
    example: { changed: example.changed, before: example.before, after: example.after },
    alternatives: candidates.filter(c => c.admissible).map(c => ({
      kind: c.kind, actors: c.actors, gain: c.gain, runoff: c.expected.runoff,
      selfOut: c.expected.selfOut, targetOut: c.expected.targetOut,
    })) };
  if (kind === 'appeal') {
    outreach.appeal = plan.fields.争票;
    outreach.audience = actors[0];
    const same = selection?.actors.length === actors.length && actors.every((a, i) => selection.actors[i] === a);
    if (!same) outreach.selection = { actors, target: approved.target, method: 'response' };
  } else {
    delete outreach.appeal;
    delete outreach.audience;
    delete outreach.selection;
  }
  if (selection && selection !== outreach.selection) outreach.exileSelection = selection;
  return { ...approved, ...plan, outreach };
}

export function selectAppeal(view, approved, table) {
  const { outreach, stance, questions, defense } = approved;
  const limit = view.limits?.speech;
  // 只有原争票器核实票权、方向和逐席资格后才比较改票。发言和投票混在同一菜单时，
  // 不假定后续还会开放整桌普通票。末位已有明确两边压力时沿用逐席核验的防守方案。
  if (!outreach?.listeners || outreach.pressure || approved.degraded ||
      view.phase !== 'day' || view.round !== (defense ? 2 : 1) ||
      !Number.isSafeInteger(limit) || view.options.some(o => o.actionType.startsWith('DAY_VOTE'))) return approved;
  const order = confirmedSpeaking(view);
  if (stance?.strength === 'attention') return ballotQuestion(approved, table, order?.pending.slice(1) ?? []);
  if (!outreach.scenario || !defense && stance?.strength !== 'lean') return approved;
  const ctx = appealContext(view, approved, table, order, questions, outreach.listeners);
  const expanded = approveRequests(ctx, approved);
  if (expanded === approved) return approved;
  return selectedPlan(approved, compareSpeechActions(ctx, expanded, limit, { baseline: approved }));
}
