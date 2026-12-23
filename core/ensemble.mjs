import { createSequence } from './sequence.mjs';
import { createRelations } from './relations.mjs';

const quotes = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
const apostrophe = (text, i) => text[i] === "'" && /[A-Za-z0-9]/.test(text[i - 1] ?? '') && /[A-Za-z]/.test(text[i + 1] ?? '');

// 返回引文内容的区间。漏写后引号时只算到本句末，不能让后文全部变成引述。
function quotations(text) {
  const spans = [];
  const open = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (apostrophe(text, i)) continue;
    const depth = open.findLastIndex(q => q.end === c);
    if (depth >= 0) {
      spans.push([open[depth].start, i]);
      open.length = depth;
    } else if (quotes.has(c)) open.push({ end: quotes.get(c), start: i + 1 });
  }
  for (const { start } of open) {
    const stop = text.slice(start).search(/[。！!？?；;\n]/);
    spans.push([start, stop < 0 ? text.length : start + stop]);
  }
  return spans;
}

// 只给席号加引号是强调，例如：我的票投“4号”。
function inQuote(text, [start, end]) {
  return quotations(text).some(([from, to]) => from <= start && start < to &&
    !/^\s*(?:号(?:玩家)?)?\s*$/.test(text.slice(from, start) + text.slice(end, to)));
}

const key = m => m.kind + '/' + m.target;

// 三版只在同一目标既有转述又有本人票意时不同：v1 一律按冲突处理，v2 核对整段发言，v3 看是否落在两次提及上。
export const formats = Object.freeze(['seat-ensemble-v1', 'seat-ensemble-v2', 'seat-ensemble-v3']);

// 两路分数分别使用各自的尺度。关系模型可以补足转述的来源或目标，
// 不能独自给本人增加一张票。所有互斥候选一并交给 observations。
export function combine(sequence, relations, speech, limits, format = 'seat-ensemble-v1') {
  const supports = new Map(relations.map(m => [key(m), m]));
  const reported = new Set();
  const weak = [];
  const out = [];
  for (const m of sequence) {
    const evidence = supports.get(key(m));
    const hit = { ...m, source: 'sequence' };
    if (evidence) hit.relationScore = evidence.score;
    if (m.kind === 'reported') {
      reported.add(m.target);
      if (evidence?.owners) hit.owners = evidence.owners;
    } else if (m.kind === 'vote' || m.kind === 'lean') {
      if (inQuote(speech.text, m.anchor)) hit.withheld = 'quotation';
      // 关系模型可以否决这一候选。它本身不能撤销此前的票意。
      else if (supports.has('denied/' + m.target)) hit.withheld = 'denied';
      else if (supports.has('conditional/' + m.target)) hit.conditional = true;
      if (!hit.withheld && !hit.conditional && m.kind === 'vote' && m.score < limits.sequenceVote &&
          !(evidence && evidence.score >= limits.relationVote)) weak.push(hit);
    }
    out.push(hit);
  }
  // 已过序列模型阈值但支持不足的唯一票意降为倾向。已有明确方向或彼此不同时只留审计。
  const settled = out.some(m => (m.kind === 'vote' || m.kind === 'lean') && !m.withheld && !weak.includes(m));
  for (const hit of weak) {
    if (settled || weak.some(m => m.target !== hit.target)) hit.withheld = 'insufficientSupport';
    else Object.assign(hit, { kind: 'lean', demoted: true });
  }
  // 标记只请求证据层核对，不能直接解除转述冲突。降级和附条件的票意不在此列。
  if (format === 'seat-ensemble-v2') {
    for (const m of out) if (m.kind === 'vote' && !m.withheld && !m.conditional) m.checkSpeaker = true;
  } else if (format === 'seat-ensemble-v3') {
    for (const m of out) if ((m.kind === 'vote' || m.kind === 'lean') && !m.withheld) m.separateMentions = true;
  }
  for (const m of relations) {
    if (m.kind === 'reported' && !reported.has(m.target) && m.score >= limits.relationReport) {
      out.push({ ...m, source: 'relations' });
      reported.add(m.target);
    }
  }
  return out;
}

export function createEnsemble(data) {
  const { boardSize, sequence, relations, limits, format } = data ?? {};
  const cuts = ['sequenceVote', 'relationVote', 'relationReport'];
  if (!formats.includes(format) || ![8, 12].includes(boardSize) ||
      sequence?.boardSize !== boardSize || !limits || Object.keys(limits).length !== cuts.length ||
      !cuts.every(k => Number.isFinite(limits[k]) && limits[k] > 0 && limits[k] <= 1)) {
    throw new Error('INVALID_SEMANTIC_MODEL');
  }
  const primary = createSequence(sequence);
  const links = createRelations(relations, boardSize);
  const fixed = { ...limits };
  const classify = speech => combine(primary(speech), links(speech), speech, fixed, format);
  return Object.assign(classify, { boardSize });
}
