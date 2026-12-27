import { createHash } from 'node:crypto';
import { createEncoder } from './cnn.mjs';
import { isPublic, readableSpeech, speechPlaceholder } from './visibility.mjs';

// 每个投票人和候选人构成一行。只计算首轮放逐的条件分布，不把猜测记成实票。
const PEOPLE = ['order', 'length', 'num_mentioned', 'role', 'seer', 'witch', 'villager',
  'hunter', 'vote_best', 'attack_best'];
const MARKS = ['good', 'wolf', 'save', 'poison', 'suspect', 'trust', 'vote', 'lean',
  'conditional', 'reported', 'denied'];
const EDGES = ['count', 'first', 'last', ...MARKS, 'intent', 'negative', 'positive'];
const GROUPS = ['mentions', 'intents', 'negative', 'positive', 'wolf', 'good'];
const SUMMARY = ['sum', 'relative', 'others', 'received', 'strongest', 'last'];
export const ballotColumns = Object.freeze(['n', 'day', 'self', ...PEOPLE.flatMap(k => ['from_' + k, 'to_' + k]),
  'distance', ...EDGES.flatMap(k => [k, 'reverse_' + k]),
  ...GROUPS.flatMap(k => SUMMARY.map(s => s + '_' + k)),
  'margin_intent', 'margin_negative', 'margin_mentions', 'backed_attack', 'backed_support',
  'shared_enemy', 'enemy_attack', 'revenge', 'supported_enemy', 'ally_vote', 'rival_vote',
  'seers', 'seer_check', 'seer_friend']);

function requireModel(ok) {
  if (!ok) throw new Error('INVALID_VOTE_MODEL');
}

// 固定特征顺序，复制已校验的数值节点，避免构造后外部修改影响在局模型。
function validate(data, expectedCnnSha256) {
  requireModel(data?.version === 'public-ballot-1' && data.boardSize === 8 && data.round === 1);
  const { names, trees, temp, threshold, cnnSha256 } = data;
  requireModel(Array.isArray(names) && names.length === ballotColumns.length &&
    ballotColumns.every((name, i) => names[i] === name));
  requireModel(Number.isFinite(temp) && temp >= 0.01 && temp <= 100 &&
    Number.isFinite(threshold) && threshold >= 0 && threshold <= 1);
  requireModel(typeof cnnSha256 === 'string' && /^[0-9a-f]{64}$/.test(cnnSha256));
  requireModel(cnnSha256 === expectedCnnSha256);
  requireModel(Array.isArray(trees) && trees.length > 0 && trees.length <= 2048);
  let nodes = 0;
  function copy(node, depth) {
    requireModel(depth <= 24 && ++nodes <= 131072);
    if (Number.isFinite(node) && Math.abs(node) <= 1024) return node;
    requireModel(Array.isArray(node) && node.length === 4 && Number.isInteger(node[0]) &&
      node[0] >= 0 && node[0] < ballotColumns.length && Number.isFinite(node[1]));
    return [node[0], node[1], copy(node[2], depth + 1), copy(node[3], depth + 1)];
  }
  return { temp, threshold, cnnSha256, trees: Array.from(trees, tree => copy(tree, 0)) };
}

const sigmoid = x => 1 / (1 + Math.exp(-x));
const sum = xs => xs.reduce((a, b) => a + b, 0);
const dot = (a, b) => a.reduce((total, x, i) => total + x * b[i], 0);
const column = (rows, j) => rows.map(row => row[j]);
const clipped = x => Math.min(12, Math.max(-12, x));

function speechRow(s, order, alive, encode) {
  const { targets, logits } = encode({ text: s.text, seat: s.seat, lastWord: false }) ?? {};
  if (!Array.isArray(targets) || !Array.isArray(logits) || logits.length !== targets.length) {
    throw new Error('INVALID_VOTE_ENCODING');
  }
  const roles = Array(5).fill(-12);
  const edges = alive.map(() => ({ count: 0, first: 0, last: 0,
    ...Object.fromEntries(MARKS.map(k => [k, -12])) }));
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i], row = logits[i];
    if (!Number.isInteger(target) || target < 0 || target > 8 ||
        !(row instanceof Float32Array) || row.length !== 17 || !row.every(Number.isFinite)) {
      throw new Error('INVALID_VOTE_ENCODING');
    }
    for (let j = 0; j < 5; j++) roles[j] = Math.max(roles[j], clipped(row[j]));
    const edge = edges[alive.indexOf(target)];
    if (!edge) continue;
    edge.last = (i + 1) / targets.length;
    if (!edge.count++) edge.first = edge.last;
    for (const [j, key] of MARKS.entries()) edge[key] = Math.max(edge[key], clipped(row[5 + j]));
  }
  return targets.length ? { edges, roles, order, length: targets.length } : null;
}

function table(alive, speeches, encode) {
  const parsed = new Map();
  for (const [order, s] of speeches.entries()) {
    const row = speechRow(s, order, alive, encode);
    if (row) parsed.set(s.seat, row);
  }
  const people = alive.map(seat => {
    const row = parsed.get(seat);
    const roles = row?.roles ?? Array(5).fill(-12);
    return { order: row?.order ?? -1, length: row?.length ?? 0, num_mentioned: 0,
      role: Math.max(...roles), seer: roles[1], witch: roles[2], villager: roles[0], hunter: roles[3],
      vote_best: -12, attack_best: -12, maxCount: 0 };
  });
  const edges = alive.map((seat, i) => alive.map((other, j) => {
    const edge = parsed.get(seat)?.edges[j] ?? { count: 0, first: 0, last: 0,
      ...Object.fromEntries(MARKS.map(k => [k, -12])) };
    edge.intent = i === j ? -12 : Math.max(edge.vote - 3, edge.lean);
    edge.positive = Math.max(edge.trust, edge.good, edge.save) - 2;
    edge.negative = i === j ? -12 : Math.max(edge.suspect - 2, edge.wolf - 3, edge.intent);
    const person = people[i];
    if (i !== j && edge.count) person.num_mentioned++;
    person.vote_best = Math.max(person.vote_best, edge.intent);
    person.attack_best = Math.max(person.attack_best, edge.negative);
    if (i !== j) person.maxCount = Math.max(person.maxCount, edge.count);
    return edge;
  }));
  return { people, edges };
}

// 聚合发言人对目标的主张强度、收到的压力、同向与反向关系。
function features(day, { people, edges }) {
  const n = people.length;
  const seers = people.map(x => sigmoid(x.seer - 1));
  const wolf = edges.map(row => row.map(e => sigmoid(e.wolf)));
  const good = edges.map(row => row.map(e => sigmoid(e.good)));
  const matrices = Object.fromEntries(GROUPS.map(key => [key, edges.map((row, i) =>
    row.map((edge, j) => {
      if (key === 'intents') return sigmoid(edge.intent);
      if (i === j) return 0;
      return key === 'mentions' ? edge.count : sigmoid(edge[key]);
    }))]));
  const { positive, negative, intents, mentions } = matrices;
  const groups = Object.values(matrices).map(matrix => {
    const cols = people.map((_, j) => column(matrix, j));
    const totals = cols.map(sum);
    const highest = Math.max(...totals);
    return (i, j) => [totals[j], totals[j] - highest, totals[j] - matrix[i][j], totals[i],
      Math.max(...cols[j]), Math.max(...cols[j].map((v, k) => v * ((people[k].order + 1) / n)))];
  });
  return (i, j) => {
    const from = people[i], to = people[j], edge = edges[i][j];
    const values = [n, day, Number(i === j), ...PEOPLE.flatMap(key => [from[key], to[key]]),
      to.order - from.order, ...EDGES.flatMap(key => [edge[key], edges[j][i][key]]),
      ...groups.flatMap(group => group(i, j)),
      edge.intent - from.vote_best, edge.negative - from.attack_best, mentions[i][j] - from.maxCount,
      dot(positive[i], column(negative, j)), dot(positive[i], column(positive, j)),
      dot(negative[i], negative[j]), dot(negative[i], column(negative, j)),
      dot(column(negative, i), column(negative, j)), dot(negative[i], column(positive, j)),
      dot(positive[i], column(intents, j)), dot(negative[i], column(intents, j)),
      sum(seers), dot(seers, column(wolf, j)), dot(seers, column(good, j))];
    return Float32Array.from(values);
  };
}

function score(trees, values) {
  let total = 0;
  for (let node of trees) {
    while (Array.isArray(node)) node = values[node[0]] <= node[1] ? node[2] : node[3];
    total += node;
  }
  return total;
}

// 每行对应投票人，每列对应存活候选人。训练和在线推理复用同一份首轮特征。
export function ballotFeatures(input, encode) {
  const { day, boardSize = 8, alive, speeches, round = 1, pk = false } = input ?? {};
  if (boardSize !== 8 || round !== 1 || pk !== false || !Number.isSafeInteger(day) || day < 1 ||
      !Array.isArray(alive) || alive.length < 3 || alive.length > 8 ||
      new Set(alive).size !== alive.length ||
      !Array.from(alive).every(a => Number.isInteger(a) && a >= 1 && a <= 8) ||
      !Array.isArray(speeches)) return null;
  const lines = speeches.filter(s => s && isPublic(s) && !s.afterVote && (s.day === undefined || s.day === day) &&
    (s.round === undefined || s.round === 1) && (s.type === undefined || s.type === 'speech') &&
    alive.includes(s.seat) && !s.lastWord && readableSpeech(s.text) && !speechPlaceholder(s.text));
  if (!lines.length || new Set(lines.map(s => s.seat)).size !== lines.length) return null;
  if (typeof encode !== 'function' || encode.boardSize !== 8) throw new Error('INVALID_VOTE_ENCODING');
  const snapshot = table(alive, lines, encode);
  const spoken = snapshot.people.map(person => person.length > 0);
  if (!spoken.some(Boolean)) return null;
  const row = features(day, snapshot);
  return { spoken, rows: alive.map((_, i) => alive.map((_, j) => Array.from(row(i, j)))) };
}

// 构造时校验原始字节，再用同一份字节创建编码器。每次只输入首投前可见的当天公开发言。
// 分布以投给某个存活席为条件，保留自票。没有发言或并列最高时不报首选。
export function createVoteEstimator(data, encoderBytes) {
  requireModel(encoderBytes instanceof Uint8Array);
  const bytes = Buffer.from(encoderBytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const { temp, threshold, trees, cnnSha256 } = validate(data, digest);
  let encode;
  try {
    encode = createEncoder(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
  } catch { throw new Error('INVALID_VOTE_ENCODING'); }
  if (encode.boardSize !== 8) throw new Error('INVALID_VOTE_ENCODING');
  function estimate(input) {
    const predictions = {}, probabilities = {};
    const matrix = ballotFeatures(input, encode);
    if (!matrix) return { predictions, probabilities };
    const result = { day: input.day, round: 1, pk: false, boardSize: 8, predictions, probabilities };
    const { alive } = input;
    for (const [i, seat] of alive.entries()) {
      const logits = matrix.rows[i].map(row => score(trees, row));
      const best = Math.max(...logits);
      const mass = logits.map(x => Math.exp((x - best) / temp));
      const normalizer = sum(mass);
      const dist = mass.map(x => x / normalizer);
      probabilities[seat] = Object.fromEntries(alive.map((target, j) => [target, dist[j]]));
      const index = logits.indexOf(best);
      if (threshold < 1 && matrix.spoken[i] && dist[index] >= threshold && logits.lastIndexOf(best) === index) {
        predictions[seat] = alive[index];
      }
    }
    return result;
  }
  return Object.freeze(Object.assign(estimate, { boardSize: 8, cnnSha256 }));
}
