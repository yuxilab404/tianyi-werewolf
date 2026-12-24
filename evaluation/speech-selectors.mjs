const columns = ['身份声明', '查验结果', '用药记录', '守护记录', '开枪结果', '回应质疑', '改票说明',
  '票型核对', '回应提问', '当前判断', '判断依据', '行动计划', '改票条件', '争票', '追问', '跟进'];
const lengthOf = text => [...text].length;

function join(selected, labeled) {
  // 标签放不下时，句间分隔也要计入上限，避免“不同意”和“投4”连成“不同意投4”。
  return columns.filter(k => selected.has(k)).map(k =>
    (labeled ? `【${k}】` : '') + selected.get(k)
  ).reduce((text, next) => text + (labeled || !text || /[。！？.!?]$/.test(text) ? '' : '。') + next, '');
}

// 原版离线基线。只对同批已批准的合成计划使用，保留优先放栏目标题的做法。
export function legacyExpress({ fields, required }, limit) {
  const options = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, [value].flat()]));
  // 先为每个必选项预留最短完整句，避免较早的长句挤掉后面的必选项。
  const selected = new Map();
  for (const key of required) {
    if (!options[key]) throw new Error('缺少必选发言栏目');
    selected.set(key, options[key].reduce((a, b) => lengthOf(a) <= lengthOf(b) ? a : b));
  }
  const labeled = lengthOf(join(selected, true)) <= limit;
  if (!labeled && lengthOf(join(selected, false)) > limit) throw new Error('发言上限不足');
  const priority = new Set([...required, ...(labeled ? columns : [])]);
  for (const key of priority) {
    if (!options[key]) continue;
    const before = selected.get(key);
    for (const text of options[key]) {
      selected.set(key, text);
      if (lengthOf(join(selected, labeled)) <= limit) break;
      if (before) selected.set(key, before);
      else selected.delete(key);
    }
  }
  return join(selected, labeled);
}

// 逐项对照。先给必选和依赖预留最短句，随后逐栏确定句式，已选长句不再压缩。
export function greedyExpress({ fields, required, priority = [], dependsOn = {} }, limit) {
  const options = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, [value].flat()]));
  function reserve(selected, key) {
    if (selected.has(key)) return;
    selected.set(key, options[key].reduce((a, b) => lengthOf(a) <= lengthOf(b) ? a : b));
    for (const dependency of dependsOn[key] ?? []) reserve(selected, dependency);
  }
  let selected = new Map();
  for (const key of required) reserve(selected, key);
  if (lengthOf(join(selected, false)) > limit) throw new Error('发言上限不足');
  for (const key of new Set([...required, ...priority, ...columns])) {
    if (!options[key]) continue;
    const trial = new Map(selected);
    reserve(trial, key);
    for (const sentence of options[key]) {
      trial.set(key, sentence);
      if (lengthOf(join(trial, false)) <= limit) {
        selected = trial;
        break;
      }
    }
  }
  const labeled = join(selected, true);
  return lengthOf(labeled) <= limit ? labeled : join(selected, false);
}
