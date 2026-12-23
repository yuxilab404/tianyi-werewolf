// 单层双向 LSTM。输入和输出按字符对齐，模型只读本轮公开发言。
import { Buffer } from 'node:buffer';
import { speechTokens } from './seat-text.mjs';

const fields = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF', 'good', 'wolf',
  'save', 'poison', 'suspect', 'trust', 'vote', 'lean', 'conditional', 'reported',
  'denied', 'withdraw', 'weak_vote'];
const hidden = 64;
const gates = 4 * hidden;

function check(ok) {
  if (!ok) throw new Error('INVALID_SEMANTIC_MODEL');
}

function unpack(value, n, width) {
  check(typeof value === 'string' && value.length === 4 * Math.ceil(n * 4 / 3));
  const b = Buffer.from(value, 'base64');
  check(b.byteLength === n * 4 && b.toString('base64') === value);
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = b.readFloatLE(i * 4);
    check(Number.isFinite(v) && Math.abs(v) <= 64);
    a[i] = v;
  }
  if (!width) return a;
  // 同一输入对应的八个输出通道连续存放，内层乘加只读一次输入。
  const packed = a.slice();
  let k = 0;
  for (let block = 0; block + 8 * width <= n; block += 8 * width) {
    for (let j = 0; j < width; j++) {
      for (let row = 0; row < 8; row++) packed[k++] = a[block + row * width + j];
    }
  }
  return packed;
}

function dense(x, offset, w, n, out, bias) {
  let k = 0, row = 0;
  const end = offset + n;
  for (; row + 8 <= out.length; row += 8) {
    let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0;
    for (let j = offset; j < end; j++) {
      const v = x[j];
      a += v * w[k];
      b += v * w[k + 1];
      c += v * w[k + 2];
      d += v * w[k + 3];
      e += v * w[k + 4];
      f += v * w[k + 5];
      g += v * w[k + 6];
      h += v * w[k + 7];
      k += 8;
    }
    out[row] = a + (bias ? bias[row] : 0);
    out[row + 1] = b + (bias ? bias[row + 1] : 0);
    out[row + 2] = c + (bias ? bias[row + 2] : 0);
    out[row + 3] = d + (bias ? bias[row + 3] : 0);
    out[row + 4] = e + (bias ? bias[row + 4] : 0);
    out[row + 5] = f + (bias ? bias[row + 5] : 0);
    out[row + 6] = g + (bias ? bias[row + 6] : 0);
    out[row + 7] = h + (bias ? bias[row + 7] : 0);
  }
  for (; row < out.length; row++) {
    let sum = 0;
    for (let j = offset; j < end; j++) sum += x[j] * w[k++];
    out[row] = sum + (bias ? bias[row] : 0);
  }
}

// 缓存只与固定词表的整数编号相关，碰撞时覆盖。没有上下文状态或原文。
function projection(embedding, width, weight, cacheSize) {
  const slots = new Array(cacheSize);
  const ids = new Int32Array(cacheSize).fill(-1);
  return id => {
    const slot = id % cacheSize;
    if (ids[slot] !== id) {
      const value = slots[slot] ?? new Float32Array(gates);
      dense(embedding, id * width, weight, width, value);
      slots[slot] = value;
      ids[slot] = id;
    }
    return slots[slot];
  };
}

function direction(layer, tokenWeights, pairWeights) {
  check(layer && typeof layer === 'object');
  return {
    word: projection(tokenWeights, 40, unpack(layer.word, gates * 40, 40), 2048),
    left: projection(pairWeights, 16, unpack(layer.left, gates * 16, 16), 4096),
    right: projection(pairWeights, 16, unpack(layer.right, gates * 16, 16), 4096),
    recurrent: unpack(layer.hidden, gates * hidden, hidden),
    bias: unpack(layer.bias, gates),
  };
}

function validSymbol(c) {
  return typeof c === 'string' && (c === '<seat>' || c === '<me>' || (c.length <= 2 && [...c].length === 1));
}

function validate(data) {
  check(data?.format === 'seat-bilstm-v1' && [8, 12].includes(data.boardSize));
  const { boardSize, threshold, tokens, bigrams } = data;
  check(Array.isArray(data.fields) && data.fields.length === fields.length &&
    fields.every((f, i) => f === data.fields[i]));
  check(Array.isArray(threshold) && threshold.length === fields.length &&
    fields.every((k, i) => threshold[i] === null || (k !== 'weak_vote' &&
      Number.isFinite(threshold[i]) && threshold[i] > 0 && threshold[i] < 1)));
  check(Array.isArray(tokens) && tokens.length > 0 && tokens.length <= 65536);
  check(Array.isArray(bigrams) && bigrams.length > 0 && bigrams.length <= 262144);
  const words = new Map(), pairs = new Map();
  for (const [i, c] of tokens.entries()) {
    check(validSymbol(c) && !words.has(c));
    words.set(c, i + 2);
  }
  check(words.has('<me>') && words.has('<seat>'));
  for (const [i, pair] of bigrams.entries()) {
    check(Array.isArray(pair) && pair.length === 2 && words.has(pair[0]) && words.has(pair[1]));
    const key = words.get(pair[0]) * (tokens.length + 2) + words.get(pair[1]);
    check(!pairs.has(key));
    pairs.set(key, i + 2);
  }
  const t = unpack(data.tokenWeights, (tokens.length + 2) * 40);
  const b = unpack(data.pairWeights, (bigrams.length + 2) * 16);
  check(t.subarray(0, 40).every(v => v === 0) && b.subarray(0, 16).every(v => v === 0));
  return {
    boardSize, threshold: threshold.slice(), words, pairs,
    forward: direction(data.forward, t, b), backward: direction(data.backward, t, b),
    projection: unpack(data.projection, 96 * 128, 128), projectionBias: unpack(data.projectionBias, 96),
    head: unpack(data.head, fields.length * 96, 96), headBias: unpack(data.headBias, fields.length),
  };
}

const sigmoid = x => 1 / (1 + Math.exp(-x));

function recurrent(layer, ids, pairs, state, reverse) {
  const h = new Float32Array(hidden), c = new Float32Array(hidden);
  const z = new Float32Array(gates);
  for (let step = 0; step < ids.length; step++) {
    const pos = reverse ? ids.length - step - 1 : step;
    dense(h, 0, layer.recurrent, hidden, z, layer.bias);
    const word = layer.word(ids[pos]);
    const left = layer.left(pos ? pairs[pos - 1] : 0);
    const right = layer.right(pairs[pos]);
    for (let j = 0; j < gates; j++) z[j] += word[j] + left[j] + right[j];
    // PyTorch 的门顺序是输入、遗忘、候选状态、输出。
    for (let j = 0; j < hidden; j++) {
      c[j] = sigmoid(z[j + 64]) * c[j] + sigmoid(z[j]) * Math.tanh(z[j + 128]);
      h[j] = sigmoid(z[j + 192]) * Math.tanh(c[j]);
    }
    state.set(h, 128 * pos + (reverse ? hidden : 0));
  }
}

// 用 Abramowitz–Stegun 7.1.26 近似 erf，保留精确 GELU 的定义。
function gelu(x) {
  const z = Math.abs(x) * Math.SQRT1_2;
  const t = 1 / (1 + 0.3275911 * z);
  const tail = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t -
    0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * x * (x < 0 ? tail : 2 - tail);
}

function encode(model, { seat, text }) {
  if (!Number.isInteger(seat) || seat < 1 || seat > model.boardSize) throw new Error('INVALID_SPEECH');
  const chars = speechTokens(text, model.boardSize);
  const width = Math.ceil(chars.length / 32) * 32;
  const ids = new Int32Array(width), pairs = new Int32Array(width);
  for (const [i, { c, target }] of chars.entries()) {
    const key = target === seat ? '<me>' : target ? '<seat>' : c;
    ids[i] = model.words.get(key) ?? 1;
  }
  for (let i = 0; i < chars.length; i++) {
    pairs[i] = model.pairs.get(ids[i] * (model.words.size + 2) + (ids[i + 1] ?? 0)) ?? 1;
  }
  const state = new Float32Array(width * 128);
  recurrent(model.forward, ids, pairs, state, false);
  recurrent(model.backward, ids, pairs, state, true);
  const features = new Float32Array(96);
  const logits = chars.map((_, i) => {
    dense(state, 128 * i, model.projection, 128, features, model.projectionBias);
    for (let j = 0; j < features.length; j++) features[j] = gelu(features[j]);
    const values = new Float32Array(fields.length);
    dense(features, 0, model.head, 96, values, model.headBias);
    check(values.every(Number.isFinite));
    return values;
  });
  return { chars, logits };
}

function decode({ chars, logits }, { text, seat, lastWord }, model) {
  const stride = model.boardSize + 1;
  const best = new Float32Array(fields.length * stride).fill(-Infinity);
  const positions = new Int32Array(best.length);
  for (let i = 0; i < chars.length; i++) {
    const { target } = chars[i];
    for (let j = 0; j < (target ? fields.length : 5); j++) {
      const slot = (j < 5 ? 0 : target) * fields.length + j;
      if (logits[i][j] > best[slot]) {
        best[slot] = logits[i][j];
        positions[slot] = i;
      }
    }
  }
  const selected = [];
  for (let i = 0; i < best.length; i++) {
    const j = i % fields.length;
    if (model.threshold[j] === null || best[i] === -Infinity) continue;
    const target = Math.floor(i / fields.length);
    const kind = fields[j];
    if ((lastWord && j >= 11) || (target === seat && (kind === 'suspect' || kind === 'trust'))) continue;
    const score = sigmoid(best[i]);
    if (score < model.threshold[j]) continue;
    const { start, end } = chars[positions[i]];
    selected.push({ kind, target, score, anchor: target ? [start, end] : [0, text.length] });
  }
  return selected;
}

export function createSequenceEncoder(data) {
  const model = validate(data);
  return speech => encode(model, speech);
}

export function createSequence(data) {
  const model = validate(data);
  const classify = speech => decode(encode(model, speech), speech, model);
  return Object.assign(classify, { boardSize: model.boardSize });
}
