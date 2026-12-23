// 双向 LSTM，v1 为单层固定尺寸，v2 由权重声明尺寸和层数。输入和输出按字符对齐，模型只读本轮公开发言。
import { Buffer } from 'node:buffer';
import { speechTokens } from './seat-text.mjs';

const fields = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF', 'good', 'wolf',
  'save', 'poison', 'suspect', 'trust', 'vote', 'lean', 'conditional', 'reported',
  'denied', 'withdraw', 'weak_vote'];
const original = { token: 40, pair: 16, hidden: 64, project: 96, layers: 1 };
const limits = { token: 128, pair: 64, hidden: 256, project: 256, layers: 2 };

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
function projection(embedding, width, weight, gates, cacheSize) {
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

// 第一层读字和相邻字对，后续层读下层两个方向的状态。
function direction(layer, sizes, embeddings) {
  check(layer && typeof layer === 'object');
  const { token, pair, hidden } = sizes;
  const gates = 4 * hidden;
  const common = { recurrent: unpack(layer.hidden, gates * hidden, hidden), bias: unpack(layer.bias, gates) };
  if (!embeddings) return { ...common, input: unpack(layer.input, gates * 2 * hidden, 2 * hidden) };
  const [words, pairs] = embeddings;
  return {
    ...common,
    word: projection(words, token, unpack(layer.word, gates * token, token), gates, 2048),
    left: projection(pairs, pair, unpack(layer.left, gates * pair, pair), gates, 4096),
    right: projection(pairs, pair, unpack(layer.right, gates * pair, pair), gates, 4096),
  };
}

function dimensions(data) {
  if (data?.format === 'seat-bilstm-v1') return original;
  const keys = Object.keys(limits);
  check(data?.format === 'seat-bilstm-v2' && data.sizes && typeof data.sizes === 'object' &&
    Object.keys(data.sizes).length === keys.length &&
    keys.every(k => Number.isInteger(data.sizes[k]) && data.sizes[k] > 0 && data.sizes[k] <= limits[k]));
  return { ...data.sizes };
}

function validSymbol(c) {
  return typeof c === 'string' && (c === '<seat>' || c === '<me>' || (c.length <= 2 && [...c].length === 1));
}

function validate(data) {
  const sizes = dimensions(data);
  const { token, pair, hidden, project } = sizes;
  check([8, 12].includes(data.boardSize));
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
  const t = unpack(data.tokenWeights, (tokens.length + 2) * token);
  const b = unpack(data.pairWeights, (bigrams.length + 2) * pair);
  check(t.subarray(0, token).every(v => v === 0) && b.subarray(0, pair).every(v => v === 0));
  const upper = data.format === 'seat-bilstm-v1' ? [] : data.upper;
  check(Array.isArray(upper) && upper.length === sizes.layers - 1);
  return {
    boardSize, sizes, threshold: threshold.slice(), words, pairs,
    layers: [[direction(data.forward, sizes, [t, b]), direction(data.backward, sizes, [t, b])],
      ...upper.map(v => [direction(v?.forward, sizes), direction(v?.backward, sizes)])],
    projection: unpack(data.projection, project * 2 * hidden, 2 * hidden),
    projectionBias: unpack(data.projectionBias, project),
    head: unpack(data.head, fields.length * project, project), headBias: unpack(data.headBias, fields.length),
  };
}

const sigmoid = x => 1 / (1 + Math.exp(-x));

function recurrent(layer, hidden, length, input, state, reverse) {
  const gates = 4 * hidden;
  const h = new Float32Array(hidden), c = new Float32Array(hidden);
  const z = new Float32Array(gates), x = new Float32Array(gates);
  for (let step = 0; step < length; step++) {
    const pos = reverse ? length - step - 1 : step;
    dense(h, 0, layer.recurrent, hidden, z, layer.bias);
    if (layer.input) {
      dense(input, 2 * hidden * pos, layer.input, 2 * hidden, x);
      for (let j = 0; j < gates; j++) z[j] += x[j];
    } else {
      const { ids, pairs } = input;
      const word = layer.word(ids[pos]);
      const left = layer.left(pos ? pairs[pos - 1] : 0);
      const right = layer.right(pairs[pos]);
      for (let j = 0; j < gates; j++) z[j] += word[j] + left[j] + right[j];
    }
    // PyTorch 的门顺序是输入、遗忘、候选状态、输出。
    for (let j = 0; j < hidden; j++) {
      c[j] = sigmoid(z[j + hidden]) * c[j] + sigmoid(z[j]) * Math.tanh(z[j + 2 * hidden]);
      h[j] = sigmoid(z[j + 3 * hidden]) * Math.tanh(c[j]);
    }
    state.set(h, 2 * hidden * pos + (reverse ? hidden : 0));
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
  const { hidden, project } = model.sizes;
  let state = { ids, pairs };
  for (const [forward, backward] of model.layers) {
    const next = new Float32Array(width * 2 * hidden);
    recurrent(forward, hidden, width, state, next, false);
    recurrent(backward, hidden, width, state, next, true);
    state = next;
  }
  const features = new Float32Array(project);
  const logits = chars.map((_, i) => {
    dense(state, 2 * hidden * i, model.projection, 2 * hidden, features, model.projectionBias);
    for (let j = 0; j < features.length; j++) features[j] = gelu(features[j]);
    const values = new Float32Array(fields.length);
    dense(features, 0, model.head, project, values, model.headBias);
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
