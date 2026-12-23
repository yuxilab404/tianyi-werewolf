// 这里只把规划器批准的角色信息转成完整长短句，不读原始任务或整份本席视图。
const names = { SEER: '预言家', WITCH: '女巫', VILLAGER: '平民', HUNTER: '猎人', GUARD: '守卫' };

function checks({ reports, report }, space) {
  if (!report) return ['目前没有可报告的查验结果。', '暂无查验'];
  const result = c => c.seat + '号' + (c.wolf ? '查杀' : '金水');
  const choices = [
    reports.map(c => `我第${c.day}晚验${c.seat}号是${c.wolf ? '狼' : '好人'}。`).join(''),
    reports.map(c => `第${c.day}晚验${result(c)}。`).join(''),
    reports.map(result).join('。'),
  ];
  // 先保全部结果，再保最新结果和承诺对象。标签不能挤掉本来放得下的查验。
  if (choices.at(-1).length > space) {
    const recent = reports.at(-1);
    if (recent !== report) choices.push([report, recent].map(result).join('。'));
    if (choices.at(-1).length > space) choices.push(result(report));
  }
  return choices;
}

function medicines(potions) {
  const used = potions.map(({ day, seat, kind }) =>
    `第${day}晚我用${kind === 'save' ? '解药救了' : '毒药毒了'}${seat}号。`).join('');
  const warning = potions.some(p => p.kind === 'save') ? '用药不能确认阵营。' : '';
  return [used + warning, used, potions.map(p => `${p.day}晚${p.kind === 'save' ? '救' : '毒'}${p.seat}号`).join('、')];
}

function respond({ rivalRole, rivals, response, contrary }) {
  const parts = [];
  if (rivals) {
    const role = names[rivalRole];
    parts.push(`${rivals.join('号、')}号与我对跳${role}，本局只有一名${role}。`);
  }
  if (contrary) {
    const { actor, target, kind } = contrary;
    parts.push(`${actor}号报${target}号${kind === 'checkWolf' ? '查杀' : '金水'}，与我的查验冲突。`);
  }
  if (response) {
    const by = response.actor + '号';
    switch (response.kind) {
      case 'checkWolf': parts.push(`${by}报我查杀，我不认可这次指认。`); break;
      case 'suspect': parts.push(`${by}怀疑我。我不同意，请核对我的发言和票型。`); break;
      case 'vote': parts.push(`${by}说要投我。我不同意，请核对我前后表态。`); break;
      case 'lean': parts.push(`${by}倾向投我，我不同意这个判断。`); break;
    }
  }
  return parts.join('');
}

// 在获准的栏目中标明答复对象。保留未加称呼的版本，不挤掉短上限内的查验和定票。
export function addressAnswer({ response, goal }, fields) {
  if (response?.kind !== 'address' || goal === 'explain-vote') return fields;
  const { actor, topic, ballot } = response;
  const key = { identity: '身份声明', checks: '查验结果', plan: fields.当前判断 ? '当前判断' : '行动计划' }[topic];
  const texts = fields[key];
  if (Array.isArray(texts)) return { ...fields, [key]: [`回应${actor}号。${texts[0]}`, ...texts] };
  let answer;
  if (topic === 'identity') answer = '我暂不公开具体身份。';
  else if (topic === 'checks') answer = '我没有可以公开的查验结果。';
  else if (topic === 'ballot') {
    answer = ballot ? `第${ballot.day}天${ballot.round === 2 ? '复投' : '首投'}我${ballot.target ? '投了' + ballot.target + '号' : '弃票'}。`
      : '还没有可核对的本席投票记录。';
  }
  return answer ? { ...fields, 回应质疑: (fields.回应质疑 ?? '') + `回应${actor}号，${answer}` } : fields;
}

export function roleFields(plan, limit, action) {
  const { identity, reports, potions, guards, hunt } = plan;
  const fields = {};
  if (identity) fields.身份声明 = [`我是${names[identity]}。`, names[identity]];
  if (reports) {
    const reserve = action ? 1 + Math.min(...action.map(s => [...s].length)) : 0;
    fields.查验结果 = checks(plan, limit - names[identity].length - 1 - reserve);
  }
  if (potions) fields.用药记录 = medicines(potions);
  if (guards) fields.守护记录 = [
    guards.map(g => `第${g.day}晚我守护了${g.seat}号。`).join(''),
    guards.map(g => `${g.day}晚守${g.seat}号`).join('、'),
  ];
  if (hunt?.outcome === 'shot') fields.开枪结果 = `我已开枪带走${hunt.target}号。`;
  if (hunt?.outcome === 'pass') fields.开枪结果 = '我选择不开枪。';
  if (hunt?.outcome === 'timeout') fields.开枪结果 = '开枪窗口超时，未开枪。';
  if (hunt?.outcome === 'circuit' || hunt?.outcome === 'error') fields.开枪结果 = '本次开枪未执行。';
  const reply = respond(plan);
  if (reply) fields.回应质疑 = reply;
  return fields;
}
