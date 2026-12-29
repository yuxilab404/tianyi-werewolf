const columns = ['身份声明', '查验结果', '用药记录', '守护记录', '开枪结果', '回应质疑', '改票说明',
  '票型核对', '回应提问', '当前判断', '判断依据', '行动计划', '改票条件', '争票', '追问', '跟进'];
const reversedColumns = columns.toReversed();
const lengthOf = text => [...text].length;
const endsSentence = text => /[。！？.!?]$/.test(text);

function approved({ fields, required, priority = [], dependsOn = {}, answers = [] }, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('发言上限不足');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('缺少必选发言栏目');
  const options = Object.create(null);
  for (const [key, content] of Object.entries(fields)) {
    const texts = Array.isArray(content) ? [...content] : [content];
    if (!columns.includes(key) || !texts.length ||
        texts.some(s => typeof s !== 'string' || !s.trim() || /[【】\u0000-\u001f\u007f\u2028\u2029]/.test(s))) {
      throw new Error('无效发言栏目');
    }
    options[key] = texts.map((text, variant) => ({ text, variant, length: lengthOf(text) }));
  }
  const validList = keys => Array.isArray(keys) && new Set(keys).size === keys.length &&
    [...keys].every(key => typeof key === 'string' && Object.hasOwn(options, key));
  if (!validList(required) || !required.length) throw new Error('缺少必选发言栏目');
  if (!validList(priority)) throw new Error('无效发言优先级');
  if (!dependsOn || typeof dependsOn !== 'object' || Array.isArray(dependsOn) ||
      Object.entries(dependsOn).some(([key, keys]) => !options[key] || !validList(keys))) {
    throw new Error('无效发言依赖');
  }
  return { options, required, priority, dependsOn: { ...dependsOn }, answers };
}

// 依赖只约束栏目是否出现。彼此依赖的栏目一起保留或一起放弃。
function include(fields, dependsOn, key) {
  if (fields.has(key)) return;
  fields.add(key);
  for (const other of dependsOn[key] ?? []) include(fields, dependsOn, other);
}

function assemble(selected, labeled) {
  return columns.filter(key => selected.has(key)).map(key =>
    (labeled ? '【' + key + '】' : '') + selected.get(key).text
  ).reduce((text, next) => text + (labeled || !text || endsSentence(text) ? '' : '。') + next, '');
}

// 固定栏目集合后，每句的代价只取决于是否末句及排版，剩余栏目取最小代价即为精确下界。
// 按优先顺序逐项试选，只有仍存在整份可行稿时才锁定，避免穷举全部长短句的笛卡尔积。
function choose({ options, required, priority, dependsOn, answers }, limit, labeledFirst) {
  let fields = new Set();
  const selected = new Map();
  const allowed = { ...options };
  for (const key of required) include(fields, dependsOn, key);
  function fits(keys, labeled) {
    let length = 0;
    let last = true;
    for (const key of reversedColumns) {
      if (!keys.has(key)) continue;
      const heading = labeled ? lengthOf(key) + 2 : 0;
      const cost = choice => choice.length + heading + (labeled || last || endsSentence(choice.text) ? 0 : 1);
      const fixed = selected.get(key);
      length += fixed ? cost(fixed) : Math.min(...allowed[key].map(cost));
      if (length > limit) return false;
      last = false;
    }
    return true;
  }
  if (!fits(fields, false)) throw new Error('发言上限不足');
  const labelsRequired = labeledFirst && fits(fields, true);
  function offer(key) {
    if (fields.has(key) || !options[key]) return;
    const trial = new Set(fields);
    include(trial, dependsOn, key);
    if (fits(trial, labelsRequired)) fields = trial;
  }
  function refine(key) {
    if (!fields.has(key) || selected.has(key)) return;
    for (const choice of allowed[key]) {
      selected.set(key, choice);
      if (fits(fields, labelsRequired)) return;
    }
    throw new Error('发言上限不足');
  }
  // 先预留真实答复的最短可行版本，再考虑低优先级栏目和修饰。
  // 同一题可由多个栏目回答。只需要为其中一个留位，不因缩写重复计算。
  const responseFields = new Set(answers.map(a => a.field));
  for (const key of priority) {
    if (responseFields.has(key)) break;
    offer(key);
  }
  const covered = new Set();
  for (const item of answers) {
    const key = item.field;
    if (!allowed[key] || !item.variants.length) continue;
    const id = JSON.stringify([item.id, item.topic]);
    if (covered.has(id)) continue;
    const before = allowed[key];
    allowed[key] = before.filter(c => item.variants.includes(c.variant));
    const trial = new Set(fields);
    include(trial, dependsOn, key);
    if (allowed[key].length && fits(trial, labelsRequired)) {
      fields = trial;
      covered.add(id);
    } else allowed[key] = before;
  }
  // 多人追问时先保留回答内容，还有空间再说明是回答谁，不能让称呼挤掉另一题。
  if (new Set(answers.map(a => a.actor)).size > 1) {
    for (const item of answers) {
      if (!item.named?.length || !fields.has(item.field)) continue;
      const before = allowed[item.field];
      allowed[item.field] = before.filter(c => item.named.includes(c.variant));
      if (!allowed[item.field].length || !fits(fields, labelsRequired)) allowed[item.field] = before;
    }
  }
  for (const key of priority) offer(key);
  for (const key of required) refine(key);
  for (const key of priority) refine(key);
  if (!labeledFirst || labelsRequired) {
    for (const key of columns) offer(key);
  }
  for (const key of columns) refine(key);
  return { selected, labeled: fits(fields, true) };
}

function record({ options, required, priority, dependsOn }, { selected, labeled }, limit) {
  const chosen = [];
  const omitted = [];
  for (const field of columns) {
    if (!options[field]) continue;
    const kept = selected.get(field);
    for (const choice of options[field]) {
      const item = { field, variant: choice.variant, length: choice.length };
      if (choice === kept) {
        const needed = [...selected.keys()].some(other => dependsOn[other]?.includes(field));
        const reason = required.includes(field) ? 'required' : needed ? 'dependency' :
          priority.includes(field) ? 'priority' : 'optional';
        chosen.push({ ...item, reason });
      } else {
        const missing = dependsOn[field]?.some(key => !selected.has(key));
        const reason = missing ? 'dependency' : kept && kept.variant < choice.variant ? 'preference' : 'limit';
        omitted.push({ ...item, reason });
      }
    }
  }
  const text = assemble(selected, labeled);
  const delivery = { limit, length: lengthOf(text), labeled, selected: chosen, omitted };
  verify({ options, required, dependsOn }, text, delivery);
  return { text, delivery: { ...delivery, verified: true } };
}

// 只从批准项和审计下标还原成文，另核必选、依赖、栏目次序及实际长度。
function verify({ options, required, dependsOn }, text, { selected, labeled, length, limit }) {
  const present = new Set();
  let rebuilt = '';
  let previous = -1;
  for (const item of selected) {
    const { field, variant } = item;
    const clause = options[field]?.[variant]?.text;
    const index = columns.indexOf(field);
    if (!clause || index <= previous || lengthOf(clause) !== item.length) throw new Error('发言变体核对失败');
    present.add(field);
    previous = index;
    if (labeled) rebuilt += '【' + field + '】';
    else if (rebuilt && !endsSentence(rebuilt)) rebuilt += '。';
    rebuilt += clause;
  }
  if (required.some(key => !present.has(key)) ||
      selected.some(({ field }) => dependsOn[field]?.some(key => !present.has(key))) ||
      rebuilt !== text || lengthOf(rebuilt) !== length || length > limit) throw new Error('发言交付核对失败');
}

export function deliver(plan, limit) {
  const groups = approved(plan, limit);
  // 旧版调用没有声明栏目间的优先关系，沿用原先的标签偏好。
  const result = choose(groups, limit, plan.priority === undefined && plan.dependsOn === undefined);
  return record(groups, result, limit);
}

export function renderFields(fields, limit, required) {
  return deliver({ fields, required }, limit).text;
}

export function express(plan, limit) {
  return deliver(plan, limit).text;
}
