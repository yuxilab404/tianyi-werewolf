// 按完整短句缩写，避免截断否定词、座位号或查验结果。
function fit(limit, choices) {
  const result = choices.find(text => text && text.length <= limit);
  if (!result) throw new Error('发言上限不足');
  return result;
}

function argument({ point: p, target, variant, report, actionType, self }) {
  const seat = s => s === self ? '我' : `${s}号`;
  if (report?.wolf && report.seat === target) {
    return ['大家尽量把票集中。', ''];
  }
  switch (p.kind) {
    case 'switch': {
      const result = p.to ? `票却给了${seat(p.to)}` : '最后却弃了票';
      return [`${target}号第${p.day}天说投${seat(p.from)}，${result}。`, '哪句话让你改了主意？说得通我就重新考虑。'];
    }
    case 'accused':
      return [`${seat(p.by)}报过${target}号查杀，我愿意先听这条线。`, `${target}号，你觉得这份查杀想保谁？`];
    case 'rival':
      return [`${target}号和${seat(p.rival)}都跳过预言家。`, '我想听验人顺序，再把两边的票摊开看。'];
    case 'vote':
    case 'suspect':
      return [`${target}号${p.kind === 'vote' ? '说要投' : '怀疑'}${seat(p.other)}。`, `如果${seat(p.other)}是好人，你还会看谁？`];
    case 'ballot':
      return [`第${p.day}天${target}号投给了${seat(p.to)}。`, '当时你在谁和谁之间犹豫？我想听取舍。'];
    case 'endgame':
      return ['这轮票少，一票就能改结果。', '别只说谁像好人，先把想出的名字亮出来。'];
    default: {
      const prompts = [
        '先听你点两个互相不太像队友的人，理由比名字重要。',
        '说一个你不愿意投的人，再说说什么情况会让你回头。',
        '我想听你先选一边。要是选错了，下一步你会怎么找？',
      ];
      return [actionType === 'DAY_VOTE' ? '这是我目前的判断。' : '', `${target}号，${prompts[variant]}`];
    }
  }
}

function speak(plan, limit) {
  const { actionType, target, report, reconsider, defense, self, probe } = plan;
  const last = actionType === 'LAST_WORD';
  const reveal = report ? `我是预言家。我第${report.day}晚验${report.seat}号是${report.wolf ? '狼' : '好人'}。` : '';
  const brief = report ? `预言家，${report.seat}号${report.wolf ? '查杀' : '金水'}。` : '';
  const from = reconsider?.from === self ? '我' : `${reconsider?.from}号`;
  const change = reconsider?.removed
    ? `${from}已不在候选里。` : reconsider ? `我重新想过投${from}这件事。` : '';
  if (!target) {
    const line = last ? '剩下的人请把票对一遍再决定。' :
      defense ? '请先把上一轮投我的理由摊开说，别因为平票就认定我有问题。' : '这一轮我先弃票。';
    return fit(limit, [reveal + change + line, reveal, brief, line, '过']);
  }
  if (target === self) return fit(limit, ['这票给我自己。', '自票', '我']);
  const move = defense ? `请把我留下，这轮我建议出${target}号。` :
    last ? `我建议大家重点看${target}号。` :
    probe ? `我先看${target}号，还没定票。` : `我投${target}号。`;
  const short = last || defense || probe ? `看${target}号` : `投${target}号`;
  const [reason, question] = argument(plan);
  let ask = '';
  if (!last && !defense && actionType !== 'DAY_VOTE' && question) {
    ask = (plan.alreadySpoke ? '下轮有机会再聊。' : '') + question;
    if (probe) ask += '理由能对上，我就换个方向找。';
  }
  return fit(limit, [reveal + change + reason + move + ask, reveal + change + reason + move,
    reveal + move, brief + move, reveal, brief, move, short, String(target)]);
}

function knife({ target, response, basis }, limit) {
  const start = { agree: '同意，', new: '我提议', change: '换刀，', invalid: '换刀，原目标不在可选范围内。' }[response];
  const why = {
    self: '可选的位置都避不开自己人。',
    forced: '这轮没有能避开自己人的目标。',
    finish: '按还活着的人算，这刀有机会直接屠边。',
    seer: '这位跳过预言家，真是预言家的话，留着就可能再报一验。',
    witch: '这位跳过女巫，先压住后续用药的机会。',
    edge: '这个位置有机会是最后一神或最后一民，值得试一刀。',
    coordination: '还看不清谁是神，先把刀口对齐，别在空猜上耗轮次。',
  }[basis];
  const pick = basis === 'self' ? '我自刀。' : `刀${target}号。`;
  return fit(limit, [start + pick + why, start + pick, pick, String(target)]);
}

export function express(plan, limit) {
  const { actionType, target, basis, hasAlternative } = plan;
  switch (actionType) {
    case 'DAY_SPEAK':
    case 'LAST_WORD':
    case 'DAY_VOTE':
    case 'DAY_VOTE_ABSTAIN':
      return speak(plan, limit);
    case 'WOLF_KILL':
      return knife(plan, limit);
    case 'SEER_CHECK': {
      const why = {
        self: '可选项只有我自己。', known: '这轮没有能补充新信息的目标。',
        disputed: '有人把票指向这里，先验清楚，免得白天跟错票。',
        unknown: '这张还分不清，验出好人就换方向，验出狼就把票往这里收。',
      }[basis];
      return fit(limit, [basis === 'self' ? '我验自己。' + why : `我验${target}号。${why}`, `验${target}号`, String(target)]);
    }
    case 'SEER_SKIP_CHECK':
      return fit(limit, [hasAlternative ? '可验的身份都清楚了，这轮不重复验。' : '没有可查验的目标，这轮跳过。', '不验', '过']);
    case 'WITCH_SAVE':
      return fit(limit, [basis === 'self' ? '我自救，争取留下白天这一票。' :
        `我救${target}号。先保住这个位置，天亮多听一个人的判断。`, `救${target}号`, String(target)]);
    case 'WITCH_SKIP_SAVE':
      return fit(limit, [hasAlternative ? '这张我有疑虑，先留解药。' : '这轮没有能救的目标，跳过。', '不救', '过']);
    case 'WITCH_POISON':
    case 'HUNTER_SHOOT': {
      const move = `我${actionType === 'WITCH_POISON' ? '毒' : '带走'}${target}号。`;
      const why = basis === 'finish' ? '我怀疑这里可能是最后一狼，值得出手。' : '这张我更怀疑是狼，愿意承担误判的风险。';
      return fit(limit, [move + why, move, String(target)]);
    }
    case 'WITCH_SKIP_POISON':
      return fit(limit, [hasAlternative ? '我先留毒。现在没把握，毒错一张会再少一张好人票。' : '没有能毒的目标，跳过。', '不毒', '过']);
    case 'HUNTER_PASS':
      return fit(limit, ['没把握带走狼，这枪不开。', '不开枪', '过']);
    default:
      throw new Error('缺少对应的发言计划');
  }
}
