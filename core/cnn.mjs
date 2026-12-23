// 本地中文发言分类。输入只有公开原文、发言人和是否遗言，输出只提供待核对的语义线索。
// 训练端将卷积的归一化参数折入权重。推理端只做数值计算，不加载可执行模型代码。
import { Buffer } from 'node:buffer';
import { speechTokens } from './seat-text.mjs';

const ROLES = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF'];
const TARGETS = ['good', 'wolf', 'save', 'poison', 'suspect', 'trust', 'vote',
  'lean', 'conditional', 'reported', 'denied', 'withdraw'];
const FIELDS = [...ROLES, ...TARGETS];

function requireFormat(valid) {
  if (!valid) throw new Error('INVALID_SEMANTIC_MODEL');
}

function floats(encoded, count) {
  requireFormat(typeof encoded === 'string' && encoded.length === Math.ceil(4 * count / 3) * 4);
  const bytes = Buffer.from(encoded, 'base64');
  requireFormat(bytes.length === count * 4 && bytes.toString('base64') === encoded);
  const values = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const n = bytes.readFloatLE(i * 4);
    requireFormat(Number.isFinite(n) && Math.abs(n) <= 64);
    values[i] = n;
  }
  return values;
}

function validate(data) {
  requireFormat(data && typeof data === 'object');
  const { format, dim, alphabet, threshold, fields, layers } = data;
  const size = data.boardSize;
  requireFormat(size === 8 || size === 12);
  requireFormat(format === 'seat-cnn-v1' && Number.isInteger(dim) && dim >= 8 && dim <= 96);
  requireFormat(Array.isArray(alphabet) && alphabet.length && alphabet.length <= 6144 &&
    new Set(alphabet).size === alphabet.length && alphabet.every(c => typeof c === 'string' && [...c].length === 1));
  requireFormat(Array.isArray(fields) && fields.length === FIELDS.length && fields.every((k, i) => k === FIELDS[i]));
  requireFormat(Array.isArray(threshold) && threshold.length === FIELDS.length && threshold.every(x => x === null || Number.isFinite(x) && Math.abs(x) <= 64));
  requireFormat(Array.isArray(layers) && layers.length > 0 && layers.length <= 8);
  return {
    dim, size, vocab: new Map(alphabet.map((c, i) => [c, i + 4])), threshold: [...threshold],
    embedding: floats(data.embedding, (alphabet.length + 4) * dim),
    layers: layers.map(layer => {
      requireFormat(layer && typeof layer === 'object');
      const { dilation, kernel, bias } = layer;
      requireFormat(Number.isInteger(dilation) && dilation > 0 && dilation <= 64);
      return { dilation, bias: floats(bias, dim), kernel: floats(kernel, 3 * dim * dim) };
    }),
    head: floats(data.head, dim * FIELDS.length), bias: floats(data.bias, FIELDS.length),
  };
}

// 每层读取左右两个相邻位置和本位置。空白边界补零，间隔由该层参数决定。
function convolve(x, y, dim, { kernel, bias, dilation }) {
  const step = dilation * dim;
  for (let out = 0; out < x.length; out += dim) {
    y.set(bias, out);
    let k = 0;
    for (let pos = out - step; pos <= out + step; pos += step) {
      if (pos < 0 || pos >= x.length) {
        k += dim * dim;
        continue;
      }
      for (let i = pos; i < pos + dim; i++) {
        const a = x[i];
        // 连续处理八个输出通道。末段单独计算，保留逐项累加的舍入次序。
        let j = out;
        for (; j + 7 < out + dim; j += 8, k += 8) {
          y[j] += a * kernel[k];
          y[j + 1] += a * kernel[k + 1];
          y[j + 2] += a * kernel[k + 2];
          y[j + 3] += a * kernel[k + 3];
          y[j + 4] += a * kernel[k + 4];
          y[j + 5] += a * kernel[k + 5];
          y[j + 6] += a * kernel[k + 6];
          y[j + 7] += a * kernel[k + 7];
        }
        for (; j < out + dim; j++) y[j] += a * kernel[k++];
      }
    }
    for (let j = out; j < out + dim; j++) y[j] = 0.5 * x[j] + Math.max(0, y[j]);
  }
}

function encode(model, { seat, text }) {
  const { dim, vocab, embedding, layers, head, bias, size } = model;
  if (!Number.isInteger(seat) || seat < 1 || seat > size) throw new Error('INVALID_SPEECH');
  const chars = speechTokens(text, size);
  let x = new Float32Array(chars.length * dim);
  let y = new Float32Array(x.length);
  for (const [i, { target, c }] of chars.entries()) {
    const token = target ? (target === seat ? 2 : 3) : (vocab.get(c) ?? 1);
    x.set(embedding.subarray(token * dim, (token + 1) * dim), i * dim);
  }
  for (const layer of layers) {
    convolve(x, y, dim, layer);
    [x, y] = [y, x];
  }
  const logits = chars.map((_, i) => {
    const row = bias.slice();
    for (let j = 0; j < dim; j++) {
      const a = x[i * dim + j];
      for (let k = 0; k < FIELDS.length; k++) row[k] += a * head[j * FIELDS.length + k];
    }
    requireFormat(row.every(Number.isFinite));
    return row;
  });
  return { chars, targets: chars.map(c => c.target), logits };
}

export function createEncoder(data) {
  const model = validate(data);
  return Object.freeze(Object.assign(speech => encode(model, speech), { boardSize: model.size }));
}

function scores({ threshold, size }, { chars, logits }) {
  const stride = size + 1;
  const best = new Map();
  for (const [i, { target, start, end }] of chars.entries()) {
    const width = target ? FIELDS.length : ROLES.length;
    for (let k = 0; k < width; k++) {
      const score = logits[i][k];
      if (threshold[k] === null || score < threshold[k]) continue;
      const slot = k * stride + (k < ROLES.length ? 0 : target);
      if (best.has(slot) && best.get(slot).score >= score) continue;
      best.set(slot, { kind: FIELDS[k], score, target: slot % stride, anchor: [start, end] });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

// anchor 是分数最高的原文码位，以 UTF-16 半开区间表示。它仅供定位，不等于完整论据。
export function createClassifier(data) {
  const model = validate(data);
  const classify = ({ text, seat, lastWord }) => {
    const matches = scores(model, encode(model, { text, seat }));
    const selected = [];
    const slots = new Set();
    for (const match of matches) {
      const { kind, target } = match;
      const voting = TARGETS.indexOf(kind) >= 6;
      if (lastWord && voting) continue;
      if (target === seat && ['suspect', 'trust'].includes(kind)) continue;
      const slot = !target ? 'claim' : ['vote', 'lean'].includes(kind) ? 'intent' :
        ['good', 'wolf'].includes(kind) ? 'check' + target :
        ['suspect', 'trust'].includes(kind) ? 'stance' + target : kind + target;
      if (slots.has(slot)) continue;
      slots.add(slot);
      selected.push(match);
    }
    return selected;
  };
  return Object.freeze(Object.assign(classify, { boardSize: model.size }));
}
