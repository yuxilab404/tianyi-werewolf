import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eightSeats, twelveSeats } from '../../core/board.mjs';
import { semanticActive } from '../../core/engine.mjs';
import { visibleEvents } from '../../core/evidence.mjs';
import { speechTokens } from '../../core/seat-text.mjs';
import { runScorer } from './speech-evidence.mjs';
import { readVerified, verifiedBytes } from './verified.mjs';
import { basicWords, wordPieces } from './wordpiece.mjs';

const worker = fileURLToPath(new URL('./statement-worker.mjs', import.meta.url));
const invalid = 'INVALID_STATEMENT_MODEL';
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const absolute = s => typeof s === 'string' && isAbsolute(s);
const valid = row => Array.isArray(row) && row.length === 14 && row.every(Number.isFinite);
const chinese = '零 一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ');
const seatName = /(?<![零〇一二三四五六七八九十百])(?:十一|十二|[一二三四五六七八九十])(?=号|號)/gu;
const limit = 320;

// 整段模型保留数字及分词边界。词元和席位槽等长，只有提到的他席可以成为报验对象。
// 超长文本、控制词元和一个词元跨多个对象的异常输入沿用原语义，不能截掉否定或撤回。
export function statementTokenizer(vocabulary, size) {
  const { ids: dict, pieces, tokens } = wordPieces(vocabulary, limit);
  if (dict.get('[PAD]') !== 0) throw new Error(invalid);
  return ({ text, seat }) => {
    const normalized = text.normalize('NFKC').replace(seatName, name => String(chinese.indexOf(name)));
    if (/\[(?:PAD|UNK|CLS|SEP|MASK)\]/u.test(normalized)) return;
    // 训练分词保留排版空格，核心会合并同一行的数字。按提及顺序核对完整席号。
    // 两种口径无法逐次对齐时沿用旧估计，不能把空槽或错槽当成模型反证。
    const mentions = speechTokens(text, size).filter(t => t.target && t.target !== seat);
    let next = 0;
    const ids = [dict.get('[CLS]')], slots = [0];
    for (const word of basicWords(normalized.replace(/[\n\t\r]/gu, ' '))) {
      if (!word) continue;
      const numbers = [...word.matchAll(/(?<![0-9])(?:1[012]|[1-9])(?![0-9])/gu)]
        .filter(m => Number(m[0]) <= size && Number(m[0]) !== seat);
      for (const m of numbers) if (Number(m[0]) !== mentions[next++]?.target) return;
      let start = 0;
      for (const id of pieces(word)) {
        const end = id === dict.get('[UNK]') ? word.length : start + tokens[id].replace(/^##/u, '').length;
        const hits = numbers.filter(m => m.index < end && m.index + m[0].length > start);
        if (hits.length > 1 || ids.length >= limit - 1) return;
        ids.push(id);
        slots.push(hits.length ? Number(hits[0][0]) : 0);
        start = end;
      }
    }
    if (ids.length === 1 || next !== mentions.length) return;
    ids.push(dict.get('[SEP]'));
    slots.push(0);
    return { ids, slots };
  };
}

// 仅替换标注覆盖的自称。查杀头只有整席分数，没有出现位置，不能补造一次可引用的报验。
// 原模型同席同时听到金水和查杀时保留两处原文，让核心按夜次、冲突与撤回规则处理。
function refine(matches, logits, size, text, slots) {
  const result = matches.filter(({ kind, target }) => {
    if (kind === 'GUARD' || kind === 'VILLAGER') return false;
    if (kind !== 'wolf' || !slots.includes(target)) return true;
    return logits[target + 1] >= 0 || matches.some(m => m.kind === 'good' && m.target === target);
  });
  const add = (kind, logit) => {
    if (logit >= 0) result.push({ kind, target: 0, anchor: [0, text.length], score: 1 / (1 + Math.exp(-logit)) });
  };
  if (size === twelveSeats.length) add('GUARD', logits[0]);
  add('VILLAGER', logits[1]);
  return result;
}

function createHead(tokenize, run, size, base, scope, evidence) {
  // 缓存仅保存分词与槽位的联合摘要和分数，板型与模型实例隔离。
  const recent = new Map();
  const key = row => createHash('sha256').update(JSON.stringify(row)).digest('base64');
  function save(k, scores) {
    recent.delete(k);
    recent.set(k, scores);
    if (recent.size > 512) recent.delete(recent.keys().next().value);
    return scores;
  }
  function classify(speech) {
    const matches = base(speech);
    const row = tokenize(speech);
    if (!row) return matches;
    const k = key(row);
    const scores = recent.get(k) ?? save(k, run([row])[0]);
    return refine(matches, scores, size, speech.text, row.slots);
  }
  Object.assign(classify, { boardSize: size, ...(base.voteSource && { voteSource: base.voteSource }) });
  let running = 0;
  function prepare(view) {
    const other = evidence?.(view);
    if (!semanticActive(view, scope)) return other;
    const missing = new Map();
    for (const speech of visibleEvents(view).visible) {
      if (speech.type !== 'speech') continue;
      const row = tokenize(speech);
      if (!row) continue;
      const k = key(row);
      if (recent.has(k)) save(k, recent.get(k));
      else missing.set(k, row);
    }
    if (!missing.size) return other;
    return budget => {
      if (running >= 2) throw new Error('STATEMENT_BUSY');
      const started = performance.now();
      function finish(rows) {
        let i = 0;
        for (const k of missing.keys()) save(k, rows[i++]);
        // 两项推理串行共用行动预算，复查账本之前都必须准备完毕。
        if (other) return other({ ...budget, remaining: (budget.remaining ?? Infinity) - (performance.now() - started) });
      }
      if (!budget.async) return finish(run([...missing.values()], budget));
      running++;
      return Promise.resolve().then(() => run([...missing.values()], budget)).then(finish).finally(() => running--);
    };
  }
  return { classify, prepare };
}

export function wrapStatement(env, size, model, prepare) {
  const prefix = size === eightSeats.length ? 'TIANYI_EIGHT_STATEMENT' : 'TIANYI_TWELVE_STATEMENT';
  const file = env[prefix + '_FILE'], sha = env[prefix + '_SHA256'];
  if (file === undefined && sha === undefined) return { ...model, prepare };
  const runtime = env.TIANYI_ONNX_ROOT;
  if (!absolute(file) || !digest(sha) || !absolute(runtime) || !model?.classify ||
      model.classify.boardSize !== size || !model.semanticVersion) throw new Error('STATEMENT_CONFIG');
  const scope = size === twelveSeats.length ? env.TIANYI_TWELVE_SEMANTIC_SCOPE : undefined;
  return readVerified(file, sha, 64 * 1024, ({ format, boardSize, files }) => {
    if (format !== 'statement-v2' || boardSize !== size ||
        !digest(files['model.onnx']) || !digest(files['vocab.txt'])) throw new Error();
    const bytes = verifiedBytes(join(dirname(file), 'vocab.txt'), files['vocab.txt'], 2 * 1024 * 1024, invalid);
    const tokenize = statementTokenizer(new TextDecoder('utf-8', { fatal: true }).decode(bytes), size);
    const options = { runtime, file: join(dirname(file), 'model.onnx'), digest: files['model.onnx'] };
    const run = (batch, budget) => runScorer(worker, options, batch, budget, valid, 'STATEMENT_INFERENCE_FAILED');
    run([tokenize({ seat: 1, text: '我查验2号' })]);
    return { ...createHead(tokenize, run, size, model.classify, scope, prepare),
      semanticVersion: model.semanticVersion + '+statement-v2:' + sha };
  }, invalid);
}
