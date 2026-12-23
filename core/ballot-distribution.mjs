import { eightSeats, isSeatKey, standardEight } from './board.mjs';
import { resolveBallot } from './consequences.mjs';

// 只接收核心层标准八人视图。扩展投票权、目标约束或计票方式后需重新核对可合并的票型。
const fields = ['role', 'selfSeat', 'day', 'phase', 'round', 'pk', 'pkSeats', 'lastWordNight',
  'counts', 'alive', 'options', 'events', 'limits', 'privateInfo', 'prior'];
const record = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const only = (x, keys) => record(x) && Object.keys(x).every(k => keys.includes(k));
const probability = x => Number.isFinite(x) && x >= 0 && x <= 1;
const sum = values => values.reduce((a, b) => a + b, 0);
const check = (ok, reason) => { if (!ok) throw new Error(reason); };

function firstVote(view) {
  check(only(view, fields) && only(view.counts, Object.keys(standardEight)) &&
    Object.entries(standardEight).every(([role, n]) => view.counts[role] === n) &&
    typeof view.role === 'string' && Object.hasOwn(standardEight, view.role), '需要标准八人局本席视图');
  const { day, alive, selfSeat, options } = view;
  check(Number.isSafeInteger(day) && day > 0 && view.phase === 'day' && view.round === 1 &&
    view.pk === false && Array.isArray(view.pkSeats) && !view.pkSeats.length, '仅支持普通首投');
  check(Array.isArray(alive) && alive.length >= 3 && alive.length <= eightSeats.length &&
    new Set(alive).size === alive.length && Array.from(alive).every(s => eightSeats.includes(s)) && alive.includes(selfSeat), '本席或存活名单无效');
  check(Array.isArray(options) && Array.from(options).every(o =>
    only(o, ['actionType', 'targets']) && Array.isArray(o.targets) &&
    (o.actionType === 'DAY_VOTE' || o.actionType === 'DAY_VOTE_ABSTAIN' && !o.targets.length)),
    '存在非普通首投选项');
  const vote = options.filter(o => o.actionType === 'DAY_VOTE');
  check(vote.length === 1 && options.length <= 2, '需要一份投票契约和至多一份弃票契约');
  const targets = vote[0].targets;
  check(targets.length === alive.length && alive.every(s => targets.includes(s)), '仅支持全员共享存活席目标');
  return { alive, targets, pk: false, abstain: options.length === 2 };
}

function distributionsFor(forecast, config, { alive, targets, abstain }, day, unknown) {
  check(only(forecast, ['day', 'round', 'pk', 'boardSize', 'predictions', 'probabilities']) &&
    (forecast.day === undefined || forecast.day === day) &&
    (forecast.round === undefined || forecast.round === 1) &&
    (forecast.pk === undefined || forecast.pk === false) &&
    (forecast.boardSize === undefined || forecast.boardSize === eightSeats.length), '票向预测窗口不符');
  const { probabilities = {} } = forecast;
  const validKey = key => isSeatKey(key, eightSeats.length) && alive.includes(Number(key));
  check(record(probabilities), '需要按投票人给出的条件分布');
  for (const [actor, row] of Object.entries(probabilities)) {
    check(validKey(actor) && record(row) &&
      Object.entries(row).every(([s, p]) => validKey(s) && probability(p)) &&
      Math.abs(sum(Object.values(row)) - 1) <= 1e-9, '票向分布无效');
  }

  check(only(config, ['uniformMix', 'abstainRate', 'assumed']), '未知的概率参数');
  const choices = abstain ? [...targets, null] : [...targets];
  const { uniformMix = 0.01, abstainRate = abstain ? 1 / choices.length : 0 } = config;
  check(probability(uniformMix) && uniformMix >= Number.EPSILON && probability(abstainRate) &&
    (abstain || abstainRate === 0), '平滑比例或弃票率无效');
  // 输入为投给存活席时的条件分布。默认给弃票一份均匀质量，缺行按均匀目标计算。
  // 只读取尚未设定投法的其他玩家。平滑后每项合法选择均保留正质量。
  const distributions = {};
  for (const actor of unknown) {
    const row = probabilities[actor];
    const total = row ? sum(Object.values(row)) : 1;
    distributions[actor] = choices.map(target => {
      const conditional = row ? (row[target] ?? 0) / total : 1 / targets.length;
      const mass = target === null ? abstainRate : conditional * (1 - abstainRate);
      return { target, probability: (1 - uniformMix) * mass + uniformMix / choices.length };
    });
  }
  return { choices, distributions, uniformMix, abstainRate };
}

// 每席最多八票，用九进制的一位表示所得票数。弃票只消耗投票人，不改变计数。
const radix = eightSeats.length + 1;
const place = [0, ...eightSeats.map(s => radix ** (s - 1))];

function countStates(unknown, distributions) {
  let states = new Map([[0, 1]]);
  for (const actor of unknown) {
    const next = new Map();
    for (const [state, mass] of states) {
      for (const { target, probability } of distributions[actor]) {
        const key = state + place[target ?? 0];
        next.set(key, (next.get(key) ?? 0) + mass * probability);
      }
    }
    states = next;
  }
  return states;
}

// 其他未投席位等权、目标相同。为每个合并状态构造一张代表票面，保留所有明确指定的假设。
function representative(state, assumed, unknown, targets) {
  const ballots = { ...assumed };
  let i = 0;
  for (const target of targets) {
    const count = Math.floor(state / place[target]) % radix;
    for (let j = 0; j < count; j++) ballots[unknown[i++]] = target;
  }
  while (i < unknown.length) ballots[unknown[i++]] = null;
  return ballots;
}

function add(obj, key, mass) {
  obj[key] = (obj[key] ?? 0) + mass;
}

function summarize(result) {
  check(Math.abs(result.total - 1) <= 1e-9, '票型概率质量丢失');
  result.outcomes = Object.entries(result.byMask).map(([mask, probability]) => ({
    leaders: eightSeats.filter(s => Number(mask) & (1 << (s - 1))), probability,
  }));
  delete result.byMask;
  const top = Math.max(...result.outcomes.map(o => o.probability));
  const best = result.outcomes.filter(o => top - o.probability <= 1e-12);
  result.mode = best.length === 1 ? [...best[0].leaders] : null;
}

// 离线比较各合法投法。假设其他人条件独立，且其投法不随本席的反事实选项变化。
// 所有结算和最高票名单都由 resolveBallot 给出，首轮平票停在进入 PK 的位置。
export function createBallotProjector(resolve = resolveBallot) {
  check(typeof resolve === 'function', '缺少结算函数');
  return function project(view, forecast = {}, config = {}) {
    const contract = firstVote(view);
    // 首投同时发生，真实结果只用于事后评分。条件推演必须单独指定假设，禁止从事件中取票。
    check(record(config) && (config.assumed === undefined || record(config.assumed)), '假设投法格式无效');
    const assumed = { ...config.assumed };
    const { selfSeat, day } = view;
    const settle = ballots => resolve({ ...contract, ballots });
    const pending = settle(assumed);
    check(pending.unknown?.includes(selfSeat), '不能预设本席投法');
    const unknown = pending.unknown.filter(s => s !== selfSeat);
    const { choices, distributions, uniformMix, abstainRate } =
      distributionsFor(forecast, config, contract, day, unknown);
    const states = countStates(unknown, distributions);
    const results = new Map();
    for (const target of choices) {
      // leaders 和 highest 仅针对假设投票加本席选项。最终名单的概率分布单独记录在 outcomes。
      const { leaders, highest } = settle({ ...assumed, [selfSeat]: target });
      results.set(target, { highest, leaders, exile: {}, pk: 0, repeatTie: 0, noVotes: 0,
        allTied: 0, byMask: {}, total: 0 });
    }
    const withoutOwnExile = {};
    const cache = new Map();
    for (const [state, mass] of states) {
      const ballots = representative(state, assumed, unknown, contract.targets);
      // 留空本席后只有唯一领先者才计入基准。即使禁止弃票也不创建新的合法行动。
      const before = settle(ballots);
      if (before.leaders.length === 1) add(withoutOwnExile, before.leaders[0], mass);
      for (const [target, result] of results) {
        const key = state + place[target ?? 0];
        if (!cache.has(key)) cache.set(key, settle({ ...ballots, [selfSeat]: target }));
        const outcome = cache.get(key);
        if (outcome.kind === 'exile') add(result.exile, outcome.exile, mass);
        else result[outcome.kind] += mass;
        const mask = outcome.leaders.reduce((m, s) => m | (1 << (s - 1)), 0);
        add(result.byMask, mask, mass);
        result.total += mass;
      }
    }
    for (const result of results.values()) summarize(result);
    return { round: 1, assumed, unknown, distributions, results, withoutOwnExile,
      states: states.size, uniformMix, abstainRate };
  };
}

// 仅适配 scoreAction 的加权求和。这里的 branches 是概率质量，不可写回等权分支计数。
export function weightedConsequences(projection, target) {
  const result = projection.results.get(target);
  check(result, '本席目标不在契约中');
  const { leaders, highest, exile, total, pk, repeatTie, noVotes, allTied } = result;
  return { leaders, highest, withoutOwnExile: projection.withoutOwnExile,
    branches: { total, exile, pk, repeatTie, noVotes, allTied } };
}
