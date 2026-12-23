import { eightSeats, isSeatKey } from './board.mjs';
// 八人局同时投票。只有首轮部分存活者并列最高才开 PK，台上不参与复投。
function electorate(alive, targets, pk) {
  if (!alive.length || alive.some(s => !eightSeats.includes(s)) ||
      new Set(alive).size !== alive.length || new Set(targets).size !== targets.length ||
      targets.some(s => !alive.includes(s))) throw new Error('投票名单或目标无效');
  return pk ? alive.filter(s => !targets.includes(s)) : alive;
}

function countVotes(voters, targets, ballots, abstain) {
  const counts = Array(eightSeats.length + 1).fill(0);
  for (const [seat, target] of Object.entries(ballots)) {
    if (!isSeatKey(seat, eightSeats.length) || !voters.includes(+seat)) throw new Error('座位没有投票权');
    if (target === null && abstain) continue;
    if (!targets.includes(target)) throw new Error('投票目标无效');
    counts[target]++;
  }
  return counts;
}

function tally(counts, targets, population, pk) {
  let highest = 0;
  const leaders = [];
  for (const s of targets) {
    if (!counts[s] || counts[s] < highest) continue;
    if (counts[s] > highest) leaders.length = 0;
    highest = counts[s];
    leaders.push(s);
  }
  const kind = !highest ? 'noVotes' : leaders.length === 1 ? 'exile' :
    pk ? 'repeatTie' : leaders.length === population ? 'allTied' : 'pk';
  return { kind, leaders, highest };
}

// ballots 只装实投。显式 null 表示弃票，缺少键表示该席尚未揭晓。
export function resolveBallot({ alive, targets, ballots, pk = false, abstain = true }) {
  const voters = electorate(alive, targets, pk);
  const counts = countVotes(voters, targets, ballots, abstain);
  const unknown = voters.filter(s => !Object.hasOwn(ballots, s));
  const result = tally(counts, targets, alive.length, pk);
  if (unknown.length) return { ...result, kind: 'pending', unknown };
  if (result.kind === 'pk') result.nextVoters = alive.filter(s => !result.leaders.includes(s));
  if (result.kind === 'exile') result.exile = result.leaders[0];
  return result;
}

// 同一轮台下各席共享目标和弃票契约。按每项目标获得几票分组，依次用
// C(剩余人数, 本项票数) 还原座位排列数。满场时 9^7 种投法只需 6435 组。
function distribute(counts, choices, remaining, visit, index = 0, ways = 1) {
  const seat = choices[index] ?? 0; // 0 仅在计数数组内暂存主动弃票数。
  if (index === choices.length - 1) {
    counts[seat] += remaining;
    visit(ways);
    counts[seat] -= remaining;
    return;
  }
  let combinations = 1;
  for (let n = 0; n <= remaining; n++) {
    counts[seat] += n;
    distribute(counts, choices, remaining - n, visit, index + 1, ways * combinations);
    counts[seat] -= n;
    combinations = combinations * (remaining - n) / (n + 1);
  }
}

function addExile(exile, seat, ways) {
  exile[seat] = (exile[seat] ?? 0) + ways;
}

// 只在每个合法世界都支持同一结局时记录直接结束的分支数。
// 仅对投票假设成立且当场放逐生效的分支计数，不替技能预判后续行动。
export function directWins(exile, estimates) {
  const wins = { GOOD: 0, WOLF: 0 };
  for (const [seat, ways] of Object.entries(exile)) {
    const { certain } = estimates[seat];
    if (certain?.goodFinish === true) wins.GOOD += ways;
    if (certain?.wolfFinish === true) wins.WOLF += ways;
  }
  return wins;
}

// 仅推演本轮。假设预测者照此行动，穷举其余未定者的合法票。
// 首轮停在进入 PK，等实际复投契约到达后再算第二轮。分支数不表示概率。
export function analyzeBallot(view, predictions, targets) {
  const { alive, selfSeat, day, pk = false } = view;
  const round = pk ? 2 : 1;
  const voters = electorate(alive, targets, pk);
  const declared = view.options.filter(o => o.actionType === 'DAY_VOTE').flatMap(o => o.targets);
  if (declared.length !== targets.length || !targets.every(s => declared.includes(s))) {
    throw new Error('推演目标与投票契约不符');
  }
  const abstain = view.options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  const choices = abstain ? [...targets, null] : targets;
  if (!choices.length) throw new Error('没有合法投票选项');
  const cast = {};
  for (const event of view.events) {
    if (event.type !== 'vote' || event.day !== day || event.round !== round) continue;
    if (Object.hasOwn(cast, event.seat)) throw new Error('重复实投');
    cast[event.seat] = event.target;
  }
  const assumed = { ...predictions };
  if (!voters.includes(selfSeat) || Object.hasOwn(cast, selfSeat) || Object.hasOwn(assumed, selfSeat)) {
    throw new Error('本席不能重复或越权投票');
  }
  if (Object.keys(assumed).some(s => Object.hasOwn(cast, s))) throw new Error('预测与实投重复');
  const known = { ...cast, ...assumed };
  const counts = countVotes(voters, targets, known, abstain);
  const unknown = voters.filter(s => s !== selfSeat && !Object.hasOwn(known, s));
  // 比较同一组其他人的投法在加入本席这一票前后的变化。即使禁弃票也有比较基准。
  const withoutOwnExile = {};
  const results = new Map();
  for (const target of choices) {
    const own = target ?? 0;
    counts[own]++;
    const { leaders, highest } = tally(counts, targets, alive.length, pk);
    counts[own]--;
    results.set(target, {
      round, cast, assumed, unknown, leaders, highest, withoutOwnExile,
      branches: { total: 0, exile: {}, pk: 0, allTied: 0, noVotes: 0, repeatTie: 0 },
    });
  }
  distribute(counts, choices, unknown.length, ways => {
    const before = tally(counts, targets, alive.length, pk);
    if (before.kind === 'exile') addExile(withoutOwnExile, before.leaders[0], ways);
    for (const [target, { branches }] of results) {
      const own = target ?? 0;
      counts[own]++;
      const { kind, leaders } = tally(counts, targets, alive.length, pk);
      counts[own]--;
      branches.total += ways;
      if (kind === 'exile') addExile(branches.exile, leaders[0], ways);
      else branches[kind] += ways;
    }
  });
  return results;
}
