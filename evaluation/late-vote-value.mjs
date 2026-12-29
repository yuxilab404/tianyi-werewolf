// 仅用于合成实验。输入由合成器在封票前生成，末局身份和结果另作监督。
// 限定为一席报猎、四条公开投票倾向、一个未定票者的五席普通放逐。
// 不将报猎当作已证实的身份。按当轮座位序号迁移到另一次发牌。
import { isWolf, twelveSeats } from '../core/board.mjs';

export function lateVoteInput({ alive, selfSeat, role, privateInfo, sheriffSeat, claims, lean, options, pk }) {
  if (!Array.isArray(alive) || alive.length !== 5 || new Set(alive).size !== 5 ||
      ![...alive].every(s => twelveSeats.includes(s))) throw new Error('非合成五席首投题');
  const index = s => s === null ? 0 : alive.indexOf(s) + 1;
  const actor = index(selfSeat);
  const holder = index(sheriffSeat);
  const hunter = alive.filter(s => claims[s] === 'HUNTER');
  const ballot = options.find(o => o.actionType === 'DAY_VOTE');
  const legal = ballot?.targets;
  if (pk !== false || !actor || (!holder && sheriffSeat !== null) || hunter.length !== 1 ||
      !options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN') ||
      !Array.isArray(legal) || legal.length !== alive.length || !alive.every(s => legal.includes(s)) ||
      !alive.every(s => s === selfSeat ? lean[s] == null : index(lean[s]) && lean[s] !== s)) {
    throw new Error('非合成五席首投题');
  }
  const allies = isWolf(role) ? alive.filter(s => privateInfo.teammates.includes(s)).map(index) : [];
  const signals = alive.map(s => s === selfSeat ? 0 : index(lean[s]));
  const key = JSON.stringify([actor, role, allies, holder, index(hunter[0]), signals]);
  const order = alive.filter(s => s !== selfSeat).concat(null, selfSeat).map(index);
  return { key, order };
}

const blank = () => Array.from({ length: 6 }, () => ({ direct: 0, day: 0, win: 0 }));

// 下标 0 是弃票，1 至 5 是按 alive 排列的相对席位。order 只处理同分优先级。
// 先验证、拷贝六种行动及其结局，全部成功后才更新均值，避免稀疏数组漏项。
function snapshot(order, outcomes) {
  if (!Array.isArray(order) || order.length !== 6) throw new Error('需要完整的六行动顺序');
  if (!Array.isArray(outcomes) || outcomes.length !== 6) throw new Error('需要六个完整结局');
  const choices = [], scores = [];
  for (let i = 0; i < 6; i++) {
    const next = order[i];
    if (!Object.hasOwn(order, i) || !Number.isInteger(next) || next < 0 || next > 5 || choices.includes(next)) {
      throw new Error('六行动顺序须为 0 至 5 的排列');
    }
    const { direct, day, win } = outcomes[i] ?? {};
    if (!Object.hasOwn(outcomes, i) || ![-1, 0, 1].includes(direct) ||
        ![-1, 0, 1].includes(day) || ![0, 0.5, 1].includes(win)) throw new Error('需要六个完整结局');
    choices.push(next);
    scores.push({ direct, day, win });
  }
  return { choices: Object.freeze(choices), scores };
}

// 同一发牌和前缀必须齐备全部六种行动，所有目标均按同一个条件分布统计。
// style 只在训练时分层检查，决策侧无法选择当前对手。
export function createLateVoteLearner() {
  const rows = new Map();
  let frozen = false;
  function observe({ key, order }, style, weight, outcomes) {
    if (frozen) throw new Error('已冻结');
    if (typeof key !== 'string' || !key || !Number.isFinite(weight) || weight <= 0) {
      throw new Error('需要可见信息编码和正权重');
    }
    const { choices, scores } = snapshot(order, outcomes);
    if (!rows.has(key)) rows.set(key, { total: 0, order: choices, sum: blank(), strata: new Map() });
    const row = rows.get(key);
    if (!choices.every((i, j) => i === row.order[j])) throw new Error('同一编码的行动顺序不一致');
    if (!Number.isFinite(row.total + weight)) throw new Error('权重累积溢出');
    if (!row.strata.has(style)) row.strata.set(style, blank());
    row.total += weight;
    for (const table of [row.sum, row.strata.get(style)]) {
      for (let i = 0; i < scores.length; i++) {
        const o = scores[i];
        table[i].direct += weight * o.direct;
        table[i].day += weight * o.day;
        table[i].win += weight * o.win;
      }
    }
  }
  function finish() {
    frozen = true;
    const policy = new Map();
    for (const [key, { order, total, sum, strata }] of rows) {
      const values = sum.map(({ direct, day, win }) =>
        Object.freeze({ direct: direct / total, day: day / total, win: win / total }));
      const rank = metrics => order.toSorted((a, b) => {
        for (const m of metrics) {
          const diff = values[b][m] - values[a][m];
          if (Math.abs(diff) > 1e-12) return diff;
        }
        return 0;
      });
      const direct = rank(['direct'])[0];
      const day = rank(['day', 'direct'])[0];
      const tieBoth = rank(['day', 'direct', 'win'])[0];
      const tieDay = rank(['day', 'win', 'direct'])[0];
      const terminal = rank(['win', 'day', 'direct']);
      const safe = terminal.find(i => values[i].win > values[day].win + 1e-12 &&
        [...strata.values()].every(t => t[i].win >= t[day].win - 1e-12 * total)) ?? day;
      policy.set(key, Object.freeze({
        direct, day, tieBoth, tieDay, terminal: terminal[0], safe, values: Object.freeze(values),
      }));
    }
    return ({ key }) => policy.get(key);
  }
  return { observe, finish };
}
