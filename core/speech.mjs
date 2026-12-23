const columns = ['身份声明', '查验结果', '用药记录', '守护记录', '开枪结果', '回应质疑', '改票说明',
  '当前判断', '判断依据', '行动计划', '改票条件', '追问'];
const lengthOf = text => [...text].length;

// 只拼装规划层已经批准的完整语句，不读取局面、改写立场或截断句子。
export function renderFields(fields, limit, required) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('发言上限不足');
  if (!fields || typeof fields !== 'object' || !Array.isArray(required) || !required.length ||
      required.some(key => !columns.includes(key) || !Object.hasOwn(fields, key)) ||
      new Set(required).size !== required.length) throw new Error('缺少必选发言栏目');
  const options = Object.create(null);
  for (const [key, content] of Object.entries(fields)) {
    const texts = Array.isArray(content) ? [...content] : [content];
    if (!columns.includes(key) || !texts.length ||
        texts.some(s => typeof s !== 'string' || !s.trim() || /[【】\u0000-\u001f\u007f\u2028\u2029]/.test(s))) {
      throw new Error('无效发言栏目');
    }
    options[key] = texts;
  }
  // 先为每个必选项预留最短完整句，避免较早的长句挤掉后面的必选项。
  const selected = new Map();
  // 标签放不下时，句间分隔也要计入上限，避免“不同意”和“投4”连成“不同意投4”。
  const join = labeled => columns.filter(k => selected.has(k)).map(k =>
    (labeled ? `【${k}】` : '') + selected.get(k)
  ).reduce((text, next) => text + (labeled || !text || /[。！？.!?]$/.test(text) ? '' : '。') + next, '');
  for (const key of required) {
    if (!options[key]) throw new Error('缺少必选发言栏目');
    selected.set(key, options[key].reduce((a, b) => lengthOf(a) <= lengthOf(b) ? a : b));
  }
  const labeled = lengthOf(join(true)) <= limit;
  if (!labeled && lengthOf(join(false)) > limit) throw new Error('发言上限不足');
  const priority = new Set([...required, ...(labeled ? columns : [])]);
  for (const key of priority) {
    if (!options[key]) continue;
    const before = selected.get(key);
    for (const text of options[key]) {
      selected.set(key, text);
      if (lengthOf(join(labeled)) <= limit) break;
      if (before) selected.set(key, before);
      else selected.delete(key);
    }
  }
  return join(labeled);
}

export function express({ fields, required }, limit) {
  return renderFields(fields, limit, required);
}
