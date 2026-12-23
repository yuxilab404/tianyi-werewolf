import { createSequence } from './sequence.mjs';
import { createRelations } from './relations.mjs';

const quotes = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]);
function inQuote(text, end) {
  const stack = [];
  for (let i = 0; i < end; i++) {
    const c = text[i];
    if (c === stack.at(-1)) stack.pop();
    else if (quotes.has(c)) stack.push(quotes.get(c));
  }
  return stack.length > 0;
}

const key = m => m.kind + '/' + m.target;

// 两路分数分别使用各自的尺度。关系模型可以补足转述的来源或目标，
// 不能独自给本人增加一张票。所有互斥候选一并交给 observations。
export function combine(sequence, relations, speech, limits, format = 'seat-ensemble-v1') {
  const supports = new Map(relations.map(m => [key(m), m]));
  const reported = new Set();
  const out = [];
  for (const m of sequence) {
    const evidence = supports.get(key(m));
    const hit = { ...m, source: 'sequence' };
    if (evidence) hit.relationScore = evidence.score;
    if (m.kind === 'reported') {
      reported.add(m.target);
      if (evidence?.owners) hit.owners = evidence.owners;
    } else if (m.kind === 'vote' || m.kind === 'lean') {
      if (inQuote(speech.text, m.anchor[0])) hit.withheld = 'quotation';
      // 关系模型可以否决这一候选。它本身不能撤销此前的票意。
      else if (supports.has('denied/' + m.target)) hit.withheld = 'denied';
      else if (supports.has('conditional/' + m.target)) hit.withheld = 'conditional';
      else if (m.kind === 'vote' && m.score < limits.sequenceVote &&
          !(evidence && evidence.score >= limits.relationVote)) hit.withheld = 'insufficientSupport';
    }
    // 标记只请求证据层核对，不能直接解除转述冲突。
    if (format === 'seat-ensemble-v2' && m.kind === 'vote' && !hit.withheld) hit.checkSpeaker = true;
    out.push(hit);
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
  if (!['seat-ensemble-v1', 'seat-ensemble-v2'].includes(format) || ![8, 12].includes(boardSize) ||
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
