import { modelFloats } from './model-floats.mjs';
import { eightSeats, twelveSeats } from './board.mjs';
import { contextShape, encodeTable } from './table-input.mjs';

const { buckets, features, mentions, left, right } = contextShape;
const embedding = 8, width = 12;
const check = ok => { if (!ok) throw new Error('INVALID_TABLE_MODEL'); };

const weights = (value, n) => modelFloats(value, n, check);

function linear(layer, inputs, outputs, relu = true) {
  const matrix = weights(layer?.weight, inputs * outputs);
  const bias = weights(layer?.bias, outputs);
  return x => {
    const y = new Float64Array(outputs);
    for (let i = 0, k = 0; i < outputs; i++) {
      let sum = bias[i];
      for (let j = 0; j < inputs; j++) sum += matrix[k++] * x[j];
      y[i] = relu ? Math.max(0, sum) : sum;
    }
    return y;
  };
}

function maximum(into, values) {
  for (let j = 0; j < into.length; j++) into[j] = Math.max(into[j], values[j]);
}

function network(data) {
  const symbols = weights(data?.embedding, buckets * embedding);
  check(symbols.subarray(0, embedding).every(v => v === 0));
  const input = (left + right) * embedding;
  const read = linear(data.read, input, 32);
  const phrase = linear(data.phrase, 32, 8);
  const edge = linear(data.edge, features + 8, 16);
  const relation = linear(data.relation, 16, width);
  const table = linear(data.table, width * 5, 24);
  const score = linear(data.score, 24, 1, false);
  const padding = phrase(read(new Float64Array(input)));

  function encode({ contexts, features }) {
    // 与训练时补齐到固定次数再逐通道取最大值等价。
    const cues = contexts.length < mentions ? padding.slice() : new Float64Array(padding.length);
    const x = new Float64Array(input);
    for (const context of contexts) {
      for (let j = 0; j < context.length; j++) {
        const at = context[j] * embedding;
        x.set(symbols.subarray(at, at + embedding), j * embedding);
      }
      maximum(cues, phrase(read(x)));
    }
    return relation(edge([...features, ...cues]));
  }

  return rows => {
    const n = rows.length;
    const relations = rows.map(row => row.map(encode));
    const blank = () => Array.from({ length: n }, () => new Float64Array(width));
    const incoming = blank(), mean = blank(), outgoing = blank();
    for (const [i, row] of relations.entries()) {
      for (const [j, item] of row.entries()) {
        maximum(incoming[j], item);
        maximum(outgoing[i], item);
        for (let k = 0; k < width; k++) mean[j][k] += item[k] / n;
      }
    }
    return relations.map((row, i) => row.map((item, j) =>
      score(table([...item, ...relations[j][i], ...incoming[j], ...mean[j], ...outgoing[i]]))[0]));
  };
}

// 各网络先合并未归一化分数，再用验证集选定的温度一次归一化。
export function createTableModel(data, size = twelveSeats.length) {
  const { format, boardSize, members, temperature } = data ?? {};
  check(format === 'seat-table-v1' && boardSize === size && [eightSeats.length, twelveSeats.length].includes(size) &&
    Array.isArray(members) && members.length > 0 && members.length <= 8 &&
    Number.isFinite(temperature) && temperature >= 0.25 && temperature <= 4);
  const models = Array.from(members, network);
  const predict = speeches => {
    const rows = encodeTable(speeches, size);
    const logits = models.map(model => model(rows));
    return Object.fromEntries(speeches.map(({ seat }, i) => {
      const values = speeches.map((_, j) => logits.reduce((sum, m) => sum + m[i][j], 0) /
        (models.length * temperature));
      const top = Math.max(...values);
      const masses = values.map(v => Math.exp(v - top));
      const total = masses.reduce((a, b) => a + b, 0);
      return [seat, Object.fromEntries(speeches.map((s, j) => [s.seat, masses[j] / total]))];
    }));
  };
  return Object.freeze(Object.assign(predict, { boardSize }));
}
