import { twelveSeats } from './board.mjs';
import { ballotWeight } from './consequences.mjs';

// k 张普通票在 d 个格子间分配。最后一格可表示弃票。
function states(k, d) {
  let count = 1;
  for (let i = 1; i <= k; i++) count = count * (d + i - 1) / i;
  return count;
}

// 每层按相同的字典序枚举计数向量，不存票型键。对第 j 格非零的向量依次减去
// 一张 j 票，恰好按原顺序遍历上一层的全部向量。因此每格各用一个读指针即可。
// 最后一层直接统计出局变化，无需保留全部票型。
function ordinaryVotes(rows, width, finish) {
  const counts = new Uint8Array(width);
  let previous = Float64Array.of(1);
  if (!rows.length) return finish(counts, 1);
  for (let k = 1; k <= rows.length; k++) {
    const row = rows[k - 1];
    const cursor = new Uint32Array(width);
    const next = k < rows.length ? new Float64Array(states(k, width)) : null;
    let index = 0;
    function enumerate(slot, left) {
      if (slot < width - 1) {
        for (let n = 0; n <= left; n++) {
          counts[slot] = n * 2;
          enumerate(slot + 1, left - n);
        }
        return;
      }
      counts[slot] = left * 2;
      let mass = 0;
      for (let j = 0; j < width; j++) {
        if (counts[j]) mass += previous[cursor[j]++] * row[j];
      }
      if (next) next[index++] = mass;
      else if (mass) finish(counts, mass);
    }
    enumerate(0, k);
    previous = next;
  }
}

// distributions 以投票人为键，列按 alive 顺序排列，有弃票选项时附在末尾。
// 不接受本席预测。发言者的倾向和其他人实际投给谁都不从历史中读取。
export function tableOutcomes({ alive, selfSeat, sheriffSeat, abstain }, distributions) {
  const n = alive.length;
  const width = n + Number(abstain);
  const rows = [];
  let sheriff;
  if (typeof abstain !== 'boolean' || n < 2 || n > twelveSeats.length || new Set(alive).size !== n ||
      !alive.every(s => twelveSeats.includes(s)) || !alive.includes(selfSeat) ||
      sheriffSeat !== null && !alive.includes(sheriffSeat) || Object.keys(distributions).length !== n - 1) {
    throw new Error('INVALID_BALLOT_SCOPE');
  }
  for (const actor of alive) {
    if (actor === selfSeat) continue;
    const row = distributions[actor];
    if (!Array.isArray(row) || row.length !== width ||
        !Array.from(row).every(p => Number.isFinite(p) && p >= 0 && p <= 1) ||
        Math.abs(row.reduce((sum, p) => sum + p, 0) - 1) > 1e-10) {
      throw new Error('INVALID_BALLOT_DISTRIBUTION');
    }
    if (actor === sheriffSeat) sheriff = row;
    else rows.push(row);
  }

  // 本席加票只能让自己投的目标单独出局，或者让原来的唯一领先者免于出局。
  // 每个票型只找一次最高票，同时累加所有本席投法的变化。
  const before = new Float64Array(n);
  const change = Array.from({ length: n }, () => new Float64Array(n));
  const own = 2 * ballotWeight(selfSeat, sheriffSeat);
  const badge = sheriff ? 2 * ballotWeight(sheriffSeat, sheriffSeat) : 0;
  const sum = sheriff ? sheriff.reduce((a, b) => a + b, 0) : 1;
  let total = 0;
  ordinaryVotes(rows, width, (counts, mass) => {
    total += mass * sum;
    let leader = -1, high = 0;
    for (let i = 0; i < n; i++) {
      if (counts[i] > high) {
        leader = i;
        high = counts[i];
      } else if (counts[i] === high) leader = -1;
    }
    if (sheriff) {
      // 普通票按半票计全是偶数。警长加三后绝不会与其余席位同票。
      // 对警长可能投的每席只看它与原最高票的差距，不必重复重排整桌。
      let unchanged = abstain ? sheriff[n] : 0;
      for (let j = 0; j < n; j++) {
        const weighted = counts[j] + badge;
        const probability = mass * sheriff[j];
        if (weighted > high) {
          before[j] += probability;
          // 原来落后一票的人现在领先半票，本席投给任一原最高票者可将其反超。
          if (weighted < high + own) {
            for (let i = 0; i < n; i++) {
              if (counts[i] !== high) continue;
              change[i][i] += probability;
              change[i][j] -= probability;
            }
          }
        } else {
          // 其余警长投法不影响原最高票。若只差半票，另补本席同投 j 的反超。
          unchanged += sheriff[j];
          if (weighted + own > high) {
            change[j][j] += probability;
            if (leader >= 0) change[j][leader] -= probability;
          }
        }
      }
      mass *= unchanged;
    }
    if (leader >= 0) before[leader] += mass;
    for (let i = 0; i < n; i++) {
      if (i === leader || counts[i] + own < high) continue;
      if (counts[i] + own > high) change[i][i] += mass;
      if (leader >= 0) change[i][leader] -= mass;
    }
  });
  if (Math.abs(total - 1) > 1e-8) throw new Error('INVALID_BALLOT_MASS');
  const outcomes = delta => {
    const exile = Object.fromEntries(alive.map((s, j) =>
      [s, Math.max(0, Math.min(1, (before[j] + (delta?.[j] ?? 0)) / total))]));
    return { exile, noExile: Math.max(0, 1 - Object.values(exile).reduce((a, b) => a + b, 0)) };
  };
  return { without: outcomes(), withVote: Object.fromEntries(alive.map((s, i) => [s, outcomes(change[i])])) };
}
