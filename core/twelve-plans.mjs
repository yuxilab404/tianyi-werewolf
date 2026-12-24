import { citationTable } from './citations.mjs';
import { disclosure } from './disclosure.mjs';
import { roleFields } from './role-fields.mjs';

// 警上只讨论警徽与公开查验。包括退水者在内，候选人没有本次选举的投票权。
function campaign(view, chosen, evidence, checks) {
  const { actionType, target, withdraw } = chosen;
  const plan = { actionType, target, audience: 'voters', goal: withdraw ? 'withdraw' : 'campaign' };
  Object.assign(plan, disclosure(view, plan, citationTable(evidence, view.counts), checks));
  const action = withdraw ? ['我退水。请警下把票留给能把查验和后续打算说清楚的人。', '我退水。', '退水'] :
    plan.identity === 'SEER' ? ['请警下把警徽给我，后续我会逐晚报验，也请大家按我的查验核对票型。', '我争警徽。', '竞选'] :
      ['我争警徽。归票前我会先核对各家的查验和票型，把对不上的地方摆出来。', '我争警徽。', '竞选'];
  const fields = { ...roleFields(plan, view.limits.speech, action), 行动计划: action };
  // 首轮说过话的人可以参加警选 PK。只扣掉本轮已经发言或错过窗口的人。
  const canReply = seat => seat !== view.selfSeat && view.sheriffCandidates?.includes(seat) &&
    !evidence.events.some(e => e.sheriff && e.day === view.day && e.seat === seat &&
      e.round === (view.sheriffPk ? 2 : 1) && ['speech', 'missedSpeech'].includes(e.type));
  const rivals = plan.rivals?.filter(canReply);
  if (plan.report?.wolf && canReply(plan.report.seat)) fields.追问 = `请${plan.report.seat}号回应我的查杀。`;
  else if (rivals?.length) {
    const topic = plan.rivalRole === 'SEER' ? '选验理由' : plan.rivalRole === 'GUARD' ? '守护思路' : '身份依据';
    fields.追问 = `请${rivals.join('号、')}号说清${topic}和下一步打算。`;
  }
  const required = ['身份声明', '查验结果', '行动计划'].filter(key => fields[key]);
  return { ...plan, fields, required, priority: ['回应质疑', '追问'].filter(key => fields[key]) };
}

function coordinate(view, chosen) {
  const { target, previous, proposed, support, ally, finish } = chosen;
  const name = seat => seat === view.selfSeat ? '我' : `${seat}号`;
  const answer = previous ? `上轮提议刀${name(previous)}，我${proposed ? '同意' : '不同意'}。` : '';
  const move = target === view.selfSeat ? '我提议自刀。' : `我提议刀${target}号。`;
  const reason = ally ? '本轮没有队外目标可选。' : finish ? '如果这一刀生效，就能屠边。' :
    support ? '先集中刀票，避免分散。' :
      view.day === 1 ? '首夜先在存活的队外座位里选一位。' :
        chosen.wolfFinish > 0 ? '这位可能是最后一神或最后一民。' :
          chosen.seer > chosen.witch && chosen.seer > chosen.guard ? '这位有预言家可能，优先防后续查验。' :
            '先统一队外目标，避免分刀。';
  return [answer + move + reason, answer + move + '先统一刀口。'];
}

function defend(view, chosen) {
  if (chosen.actionType === 'GUARD_PASS') {
    return [!view.options.some(o => o.actionType === 'GUARD_ACT' && o.targets.length) ? '本轮只能空守。' :
      chosen.opening ? '首夜先空守，避开与女巫同守同救的风险。' : '没有把握守对好人，今晚空守。', '空守'];
  }
  const move = chosen.target === view.selfSeat ? '我自守。' : `我守${chosen.target}号。`;
  const reason = chosen.wolfFinish > 0 ? '这位出局有屠边风险。' :
    chosen.sheriff ? '我想保住警长的票权。' :
      chosen.seer > 0.5 ? '我判断这里可能是预言家，想争取多一晚查验。' : '争取让好人多留一票。';
  return [move + reason, move];
}

function election(chosen) {
  if (chosen.target === null) return ['我弃票，没有哪位候选人让我放心交出警徽。', '我没把握，弃票。'];
  const move = `我投${chosen.target}号。`;
  const reason = chosen.information > 0.05 ? '我认为这位更可能是预言家，愿意让他归票并继续报验。' :
      '按我目前的判断，我更愿意让这位最后发言，听完各方再归票。';
  return [move + reason, move + '我更信任这位。'];
}

export function twelvePlan(view, chosen, evidence, checks = []) {
  const { actionType, target } = chosen;
  const plan = { actionType, target };
  const text = (audience, goal, choices) => ({
    ...plan, audience, goal, fields: { 行动计划: choices }, required: ['行动计划'],
  });
  switch (actionType) {
    case 'SHERIFF_SPEAK':
      return campaign(view, chosen, evidence, checks);
    case 'SHERIFF_VOTE':
      return text('self', 'elect', election(chosen));
    case 'WOLF_STRIKE':
      return text('pack', 'coordinate', coordinate(view, chosen));
    case 'GUARD_PASS':
    case 'GUARD_ACT':
      return text('skill', 'protect', defend(view, chosen));
    case 'WOLF_KING_PASS':
      return text('skill', 'wait', ['这一轮我不自爆，还没有把握直接结束对局。', '不自爆']);
    case 'WOLF_KING_EXPLODE':
      return text('skill', 'explode', [`我自爆带走${target}号，争取直接屠边。`, `自爆带走${target}号`]);
    case 'SHERIFF_JOIN':
    case 'SHERIFF_DECLINE':
    case 'SHERIFF_ORDER':
    case 'SHERIFF_BADGE':
      return { ...plan, audience: 'self', goal: actionType, fields: {}, required: [] };
    default:
      throw new Error('未知的十二人发言窗口');
  }
}
