import { currentOpinion } from './questions.mjs';

// 这里只把规划器批准的角色信息转成完整长短句，不读原始任务或整份本席视图。
const names = { SEER: '预言家', WITCH: '女巫', VILLAGER: '平民', HUNTER: '猎人', GUARD: '守卫' };

function checks({ reports, report }, space) {
  if (!report) return ['目前没有可报告的查验结果。', '暂无查验'].map(text => ({ text, included: [], dated: false }));
  const result = c => c.seat + '号' + (c.wolf ? '查杀' : '金水');
  const variant = (text, included = reports, dated = false) => ({ text, included, dated });
  const choices = [
    variant(reports.map(c => `我第${c.day}晚验${c.seat}号是${c.wolf ? '狼' : '好人'}。`).join(''), reports, true),
    variant(reports.map(c => `第${c.day}晚验${result(c)}。`).join(''), reports, true),
  ];
  // 仅当省去标签与称呼后仍无法交代全部夜次，才允许省略时间。
  if (choices.at(-1).text.length <= space) return choices;
  choices.push(variant(reports.map(result).join('。')));
  // 先保全部结果，再保最新结果和承诺对象。标签不能挤掉本来放得下的查验。
  if (choices.at(-1).text.length > space) {
    const recent = reports.at(-1);
    if (recent !== report) choices.push(variant([report, recent].map(result).join('。'), [report, recent]));
    if (choices.at(-1).text.length > space) choices.push(variant(result(report), [report]));
  }
  return choices;
}

function medicines(potions) {
  const used = potions.map(({ day, seat, kind }) =>
    `第${day}晚我用${kind === 'save' ? '解药救了' : '毒药毒了'}${seat}号。`).join('');
  const warning = potions.some(p => p.kind === 'save') ? '用药不能确认阵营。' : '';
  return [used + warning, used, potions.map(p => `${p.day}晚${p.kind === 'save' ? '救' : '毒'}${p.seat}号`).join('、')];
}

function respond({ rivalRole, rivals, challenges, contrary, assessments, rebuttal }) {
  const parts = [];
  if (rivals) {
    const role = names[rivalRole];
    parts.push(`${rivals.join('号、')}号与我对跳${role}，本局只有一名${role}。`);
  }
  if (contrary) {
    const { actor, target, kind } = contrary;
    const conflict = assessments?.find(a => a.field === '回应质疑');
    if (conflict) parts.push(conflict.text[0]);
    else parts.push(`${actor}号报${target}号${kind === 'checkWolf' ? '查杀' : '金水'}，与我的查验冲突。`);
  }
  let review = false, clarify;
  for (const kind of new Set(challenges?.map(issue => issue.kind))) {
    const by = challenges.filter(issue => issue.kind === kind).map(issue => issue.actor + '号').join('、');
    switch (kind) {
      case 'checkWolf': parts.push(`${by}报我查杀，我不认可这次指认。`); break;
      case 'suspect': parts.push(`${by}怀疑我。`); review = true; break;
      case 'vote': parts.push(`${by}说要投我。`); review = true; break;
      case 'lean': parts.push(`${by}倾向投我。`); review = true; break;
      case 'mention': clarify = `${by}提到投我，指的是这轮放逐吗？`; break;
    }
  }
  if (review) {
    const check = rebuttal?.speech != null
      ? rebuttal.ballot != null ? '请核对我的发言和票型。' : '请核对我前后表态。'
      : rebuttal?.ballot != null ? '请核对我投过的票。' : '请指出我哪里像狼。';
    parts.push('我不同意，' + check);
  }
  // 语境未核准的提及只能请人澄清，不能把警徽票和条件票当成对本席的质疑。
  if (clarify) parts.push(clarify);
  return parts.join('');
}

// 一项答复可回应多席。称呼跟着被问的主张，便于缩短时单独省去称呼。
const address = actors => '回应' + [...new Set(actors)].join('号、') + '号';
const options = field => Array.isArray(field) ? field : [field];

// 多人问同一件事时合答。每个版本保留若干完整的答复及对应题号，裁短时整项取舍。
function combineAssessments(items, limit) {
  const groups = new Map();
  for (const item of items) {
    if (item.field) continue;
    const key = JSON.stringify(item.text);
    if (!groups.has(key)) groups.set(key, { text: item.text, actors: new Set(), ids: [] });
    const group = groups.get(key);
    group.actors.add(item.actor);
    group.ids.push(item.id);
  }
  const choices = [];
  const ids = new Set();
  let full = '', short = '', plain = '';
  for (const group of groups.values()) {
    const prefix = address(group.actors) + '，';
    full += prefix + group.text[0];
    short += prefix + group.text.at(-1);
    plain += group.text.at(-1);
    for (const id of group.ids) ids.add(id);
    if ([...plain].length > limit && choices.length) break;
    for (const text of [plain, short, full]) choices.push({ text, ids: new Set(ids) });
  }
  return choices.reverse();
}

// 好人说真实首嫌，狼人说单列为虚构的对象。两者的门槛和句式必须一致，否则语气就能分出阵营。
export const suspectOf = ({ stance }) => stance?.suspicion ??
  (stance?.fiction?.kind === 'suspicion' && stance.comparison?.close === false ? stance.fiction.seat : undefined);

// 本轮说出了投票方向。末位或被问票向时给的方向不改变争票强度，但同样算回答了票向。
export const leaning = plan => plan.lean || plan.committed ||
  plan.stance?.strength === 'attention' && plan.stance.direction === plan.target;

export function addressAnswer(plan, fields, required, limit) {
  const questions = plan.questions ?? [];
  const asks = topic => questions.filter(q => q.topics.includes(topic));
  const answers = [];
  const recipients = new Map();
  // 先在获准的原版上按题号核对语义。加称呼只复制变体，不增加获准内容。
  const note = (q, topic, field, covers = () => true) => {
    // 查验或排序只能回答判断本身，不能证明提问者假设的因果关系。
    if (topic === 'basis' && q.proposedCause) return;
    const withheld = topic === 'checks' && !plan.report || topic === 'identity' && !plan.identity;
    const variants = options(fields[field]).flatMap((_, i) => covers(i) ? [i] : []);
    answers.push({ id: q.id, actor: q.actor, topic, field, variants, ...(withheld && { withheld: true }) });
  };
  const name = (field, actor) => {
    if (!recipients.has(field)) recipients.set(field, new Set());
    recipients.get(field).add(actor);
  };
  const current = fields.当前判断 ? '当前判断' : '行动计划';
  const reply = (topic, field, refusal, requests = asks(topic), covers) => {
    if (!requests.length) return;
    if (fields[field] && !refusal) {
      for (const q of requests) {
        name(field, q.actor);
        note(q, topic, field, covers && (i => covers(q, i)));
      }
    } else if (refusal) {
      const key = '回应质疑';
      const prefix = address(requests.map(q => q.actor)) + '，';
      const before = options(fields[key] ?? '');
      fields[key] = [before[0] + prefix + refusal[0], before.at(-1) + prefix + refusal[1],
        before.at(-1) + refusal[1]];
      for (const q of requests) note(q, topic, key);
    }
  };
  reply('identity', '身份声明', fields.身份声明 ? null : ['我暂不公开具体身份。', '我暂不亮身份。']);
  // 只称呼本版报验实际能回答的人。裁掉某一晚的结果时也撤销对应答复。
  const checkOptions = fields.查验结果 ? checks(plan, 0) : [];
  const checkCovers = (q, i) => {
    // 没有可公开结果时，明确说明这项限制。它不能代替任何一次获准的查验。
    if (!plan.report) return true;
    const { included, dated } = checkOptions[i];
    // 问“昨晚的金水”时，昨晚的查杀和首夜的金水不能拼成答案。
    if ((q.checkDay != null || q.checkRange === 'dated') && !dated) return false;
    const wanted = plan.reports.filter(c => (q.checkDay == null || c.day === q.checkDay) &&
      (!q.about || q.about.includes(c.seat)) &&
      (!q.checkKind || q.checkKind === 'both' || c.wolf === (q.checkKind === 'wolf')));
    if (!wanted.length || q.checkKind === 'both' && !wanted.some(c => c.wolf !== wanted[0].wolf)) return false;
    if (q.about?.some(seat => !wanted.some(c => c.seat === seat && included.includes(c)))) return false;
    return q.checkRange ? wanted.every(c => included.includes(c)) : wanted.some(c => included.includes(c));
  };
  reply('checks', '查验结果', fields.查验结果 ? null : ['我没有可以公开的查验结果。', '暂无查验可报。'],
    asks('checks').filter(q => checkCovers(q, 0)), checkCovers);
  const matches = (q, seat) => !q.about || q.about.length === 1 && q.about[0] === seat;
  const byCheck = q => plan.livingHit && matches(q, plan.livingHit);
  const reportsHit = (_, i) => checkOptions[i].included.some(c => c.seat === plan.livingHit && c.wolf);
  const doubts = asks('suspicion').filter(currentOpinion);
  reply('suspicion', '查验结果', null, doubts.filter(byCheck), reportsHit);
  const assessments = plan.assessments ?? [];
  const comparison = assessments.find(a => a.field === '判断依据' && a.suspicion === plan.target && a.suspicion);
  const defending = plan.defense && plan.headToHead && !plan.checkedWolf;
  const survival = defending && plan.point?.kind === 'question' && !assessments.some(a => a.field === '判断依据');
  const compare = suspectOf(plan) === plan.target;
  const known = plan.point?.kind === 'revealed' && plan.point.wolf;
  const opinions = doubts.filter(q => !byCheck(q) && matches(q, plan.target) &&
    (defending ? survival : !q.about || compare || known));
  const original = options(fields[current]);
  if (opinions.length && !defending) {
    // 票向和身份判断分开批准，同分时不靠轮序点人。
    const suspicion = compare ? `我更怀疑${plan.target}号。` :
      known ? `${plan.target}号已翻狼。` : '我还分不出谁最可疑。';
    fields[current] = [...original.map(text => suspicion + text), ...original];
  }
  // 联合提问的 about 可以指向怀疑对象，投票宾语只取当轮 timeRef。
  const plans = asks('plan').filter(q => {
    if (q.timeRef?.ambiguous || plan.defense && (!plan.target || plan.target === plan.self)) return false;
    if (!Object.hasOwn(q.timeRef ?? {}, 'target')) return true;
    return q.timeRef.target != null && q.timeRef.target === plan.target && leaning(plan);
  });
  // 关注版与未定版前两句交代未定票，最短版只保留关注对象或过麦。
  const voteContent = (_, i) => leaning(plan) || plan.defense || i % original.length < 2;
  reply('plan', current, null, plans, voteContent);
  // 复投短版只解释求生。长版还明确区分了建议出谁和身份判断。
  if (survival) reply('suspicion', '判断依据', null, opinions, (_, i) => i === 0);
  else reply('suspicion', current, null, opinions, (_, i) => i < original.length);
  const history = plan.continuity;
  const historyRequest = q => history?.requests?.find(r =>
    r.id === q.id && r.actor === q.actor && r.eventIndex === q.eventIndex);
  if (history?.history) {
    const key = fields.回应质疑 ? '票型核对' : '回应质疑';
    fields[key] = history.history;
    for (const q of asks('history')) {
      const request = historyRequest(q);
      if (!request || request.ballot === 'unknown' || request.missing.length) continue;
      if (q.topics.includes('ballot') && !request.missedEventIndices) note(q, 'ballot', key);
      note(q, 'history', key);
      if (request.driver && q.topics.includes('basis')) note(q, 'basis', key, i => request.basisVariants?.includes(i));
    }
  }
  const reason = plan.checkedWolf ? '查验结果' : fields.判断依据 ? '判断依据' :
    plan.rivals || plan.contrary || plan.response?.kind === 'checkWolf' ? '回应质疑' : undefined;
  const choices = combineAssessments(assessments, limit);
  if (choices.length) fields.回应提问 = choices.map(c => c.text);
  for (const item of assessments) {
    const q = questions.find(q => q.id === item.id);
    if (item.field) name(item.field, q.actor);
    // 回应质疑只有首版采用合并评价，后两版保留反驳和拒答。独立评价逐题裁剪。
    const covers = item.field ? i => item.field === '回应质疑' ? i === 0 : i < item.text.length :
      i => choices[i].ids.has(q.id);
    for (const topic of q.topics) {
      if (topic === 'basis' && !item.eventIndices.length) continue;
      if (['assessment', 'suspicion', 'basis'].includes(topic)) note(q, topic, item.field ?? '回应提问', covers);
    }
  }
  // 同一疑点可由当前判断或完整的两席比较答复。比较没有回答全桌最可疑的人是谁。
  if (comparison) {
    const bound = opinions.filter(q => q.about?.length === 1 && q.about[0] === comparison.suspicion);
    reply('suspicion', comparison.field, null, bound, (_, i) => i < comparison.text.length);
  }
  for (const q of asks('basis')) {
    // 公开结果不含选验理由，投票依据也不能解释为什么查某人或声明身份。
    if (q.topics.some(t => ['assessment', 'checks', 'identity'].includes(t)) ||
        assessments.some(a => a.id === q.id)) continue;
    // 泛问计划可解释当前倾向。指定投法只有在本轮确实表达该倾向或承诺时才有对应理由。
    if (q.topics.includes('plan') && !plans.includes(q)) continue;
    const doubt = q.topics.includes('suspicion');
    if (doubt && (!doubts.includes(q) || !byCheck(q) && !opinions.includes(q))) continue;
    const field = doubt && byCheck(q) ? '查验结果' : reason;
    // 只有问题里明确绑定了当前计划或怀疑对象，才能用本轮依据作答。
    // 单独的“为什么”可能追问的是历史行动或另一条主张。
    if (!q.topics.some(t => t === 'plan' || t === 'suspicion') ||
        q.topics.includes('history') || !fields[field]) continue;
    if (field === '查验结果') note(q, 'basis', field, i => reportsHit(q, i));
    else if (survival && q.topics.includes('suspicion')) note(q, 'basis', field, i => i === 0);
    else note(q, 'basis', field);
  }
  const dependsOn = {};
  const bind = (key, ...refs) => {
    const present = refs.filter(other => fields[other]);
    if (fields[key] && present.length) dependsOn[key] = present;
  };
  const premise = plan.stance?.drivers.includes('contested-report') ? '回应质疑' : reason;
  bind('争票', current, fields.当前判断 && premise);
  bind('改票条件', current, premise);
  if (fields.跟进 && fields.跟进 === plan.stance?.condition) bind('跟进', current, premise);
  if (plan.stance?.topicSeat && fields.当前判断) bind('判断依据', '当前判断');
  // 极短上限由决策层明确降级，普通倾向没有“过”或“待定”这样的等义变体。
  let degraded;
  if (required.includes('当前判断') && limit < Math.min(...fields.当前判断.map(s => [...s].length))) {
    degraded = { field: '当前判断', reason: 'limit', strength: plan.stance?.strength };
    fields.当前判断 = ['待定', '过'];
  }
  for (const [key, actors] of recipients) {
    const claims = answers.filter(a => a.field === key);
    if (degraded?.field === key) {
      for (const item of claims) item.variants = [];
      continue;
    }
    const texts = options(fields[key]);
    const addressed = texts.map((text, i) => {
      const named = [...actors].filter(actor => claims.some(a => a.actor === actor && a.variants.includes(i)));
      return named.length ? address(named) + '。' + text : text;
    });
    fields[key] = [...addressed, ...texts];
    for (const item of claims) {
      if (actors.has(item.actor)) item.named = item.variants;
      item.variants = [...item.variants, ...item.variants.map(i => i + texts.length)];
    }
  }
  // 以计划中的问题顺序分配版面，不能让栏目在代码中的构造顺序替代问题优先级。
  const order = new Map(questions.map((q, i) => [q.id, i]));
  answers.sort((a, b) => order.get(a.id) - order.get(b.id));
  const priority = [...new Set(['改票说明', '票型核对', '回应质疑', current,
    ...answers.map(a => a.field), '判断依据', '身份声明', '改票条件', '争票', '跟进', '追问'])].filter(k => fields[k]);
  return { fields, required, priority, dependsOn, answers, ...(degraded && { degraded }) };
}

export function roleFields(plan, limit, action) {
  const { identity, reports, potions, guards, hunt } = plan;
  const fields = {};
  if (identity) fields.身份声明 = [`我是${names[identity]}。`, names[identity]];
  if (reports) {
    const reserve = action ? 1 + Math.min(...action.map(s => [...s].length)) : 0;
    fields.查验结果 = checks(plan, limit - names[identity].length - 1 - reserve).map(c => c.text);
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
  // 引用其他报验来答问时，保留只反驳与本人查验冲突的短版。短版不算回答了额外的问题。
  if (reply) fields.回应质疑 = plan.assessments?.some(a => a.field === '回应质疑')
    ? [reply, respond({ ...plan, assessments: [] })] : reply;
  return fields;
}
