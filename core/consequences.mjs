import { isSeatKey, isTwelve, seatsFor, twelveSeats } from './board.mjs';

const subset = (list, pool) => Array.isArray(list) &&
  new Set(list).size === list.length && list.every(s => pool.includes(s));

// 仅用于已经核实投票资格和警徽归属的席位，警选一律传 null。
export const ballotWeight = (seat, sheriffSeat) => seat === sheriffSeat ? 1.5 : 1;

// 白天只认该轮在场的警长。null 表示已确认无警长，不能把缺失的记录算成等权。
function electorate({ alive, counts, sheriffSeat, pk }, targets) {
  if (!subset(alive, seatsFor(counts)) || !alive.length || !subset(targets, alive)) {
    throw new Error('投票名单或目标无效');
  }
  if (isTwelve(counts) ? sheriffSeat !== null && !alive.includes(sheriffSeat) : sheriffSeat != null) {
    throw new Error('未核实当轮警长票权');
  }
  if (pk && (targets.length < 2 || targets.length === alive.length)) throw new Error('复投名单无效');
  return pk ? alive.filter(s => !targets.includes(s)) : alive;
}

// null 是主动弃票；平台已确认未投的席位另列 missed，不能拿缺席推断投票意图。
function countVotes(voters, targets, ballots, abstain, sheriffSeat, missed = []) {
  if (!subset(missed, voters)) throw new Error('未投票记录重复或无投票权');
  const size = Math.max(0, ...voters, ...targets);
  const counts = Array(size + 1).fill(0);
  for (const [seat, target] of Object.entries(ballots)) {
    if (!isSeatKey(seat, size) || !voters.includes(+seat)) throw new Error('座位没有投票权');
    if (missed.includes(+seat)) throw new Error('同席的投票与未投票记录重复');
    if (target === null && abstain) continue;
    if (!targets.includes(target)) throw new Error('投票目标无效');
    counts[target] += ballotWeight(+seat, sheriffSeat);
  }
  const unknown = voters.filter(s => !Object.hasOwn(ballots, s) && !missed.includes(s));
  return { counts, unknown };
}

function leading(counts, targets) {
  let highest = 0;
  const leaders = [];
  for (const s of targets) {
    if (!counts[s] || counts[s] < highest) continue;
    if (counts[s] > highest) leaders.length = 0;
    highest = counts[s];
    leaders.push(s);
  }
  return { leaders, highest };
}

function tally(counts, targets, population, pk) {
  const { leaders, highest } = leading(counts, targets);
  const kind = !highest ? 'noVotes' : leaders.length === 1 ? 'exile' :
    pk ? 'repeatTie' : leaders.length === population ? 'allTied' : 'pk';
  return { kind, leaders, highest };
}

// 首轮仅部分并列第一才进入复投。无人得票、全体并列或复投再平都无人出局。
export function resolveBallot(contract) {
  const { alive, targets, ballots, pk = false, abstain = true, sheriffSeat, missed } = contract;
  const voters = electorate(contract, targets);
  const { counts, unknown } = countVotes(voters, targets, ballots, abstain, sheriffSeat, missed);
  const result = tally(counts, targets, alive.length, pk);
  if (unknown.length) return { ...result, kind: 'pending', unknown };
  if (result.kind === 'pk') result.nextVoters = alive.filter(s => !result.leaders.includes(s));
  if (result.kind === 'exile') result.exile = result.leaders[0];
  return result;
}

// 首日竞选在死讯前完成。警下名单固定为最初没有报名的人，退水和 PK 均不改变票权。
// targets 为发言结束后仍在竞选的席位，重投时只传当轮 PK 名单。
export function resolveSheriffBallot({
  alive, sheriffEntrants, targets, ballots = {}, pk = false, abstain = true, missed = [],
}) {
  if (!subset(alive, twelveSeats) || alive.length !== twelveSeats.length ||
      !subset(sheriffEntrants, alive) || !subset(targets, sheriffEntrants) ||
      sheriffEntrants.length === 1 && !targets.length ||
      pk && (targets.length < 2 || sheriffEntrants.length === alive.length)) {
    throw new Error('竞选名单或目标无效');
  }
  const voters = alive.filter(s => !sheriffEntrants.includes(s));
  if (targets.length < 2 || !voters.length) {
    if (Object.keys(ballots).length || missed.length) throw new Error('未开警下投票');
    const result = { leaders: [], highest: 0 };
    if (targets.length === 1 && voters.length) {
      return { ...result, kind: 'elected', reason: 'automatic', sheriffSeat: targets[0] };
    }
    const reason = !voters.length ? 'allEntered' : sheriffEntrants.length ? 'allWithdrew' : 'noEntrants';
    return { ...result, kind: 'noSheriff', reason, sheriffSeat: null };
  }
  const { counts, unknown } = countVotes(voters, targets, ballots, abstain, null, missed);
  const result = leading(counts, targets);
  if (unknown.length) return { ...result, kind: 'pending', unknown };
  if (result.leaders.length === 1) return { ...result, kind: 'elected', sheriffSeat: result.leaders[0] };
  if (result.highest && !pk) return { ...result, kind: 'pk', nextVoters: voters };
  return { ...result, kind: 'noSheriff', reason: result.highest ? 'repeatTie' : 'noVotes', sheriffSeat: null };
}

const emptyBranches = () => ({ total: 0, exile: {}, pk: 0, allTied: 0, noVotes: 0, repeatTie: 0 });

// 同轮未定票共享目标与弃票契约。先投未定的警长票，余下每票等权。
// 同样的剩余票数和得票分布只结算一次，合并时按排序前的下标还原出局席位。
// 每个合法目标仍分别累加一次，包含与其他目标得票相同的情况。
function projector({ alive, pk, sheriffSeat }, targets, unknown, abstain) {
  const slots = targets.map((_, i) => i);
  const weights = unknown.map(s => ballotWeight(s, sheriffSeat)).sort((a, b) => b - a);
  // 用二进制 1 分隔各席，每半票写一个 0。最多 1 + 12 + 25 = 38 位，可精确表示。
  const shift = Array.from({ length: alive.length * 2 + 2 }, (_, half) => 2 ** (half + 1));
  // 每一层只会递归到下一层，工作数组可以复用。每加一票只会改变一个席位的排名。
  const levels = Array.from({ length: weights.length + 1 }, () => ({
    order: [...slots], scores: [...slots], cache: new Map(),
  }));
  function add(out, counts, seats, remaining) {
    const { order, scores, cache } = levels[remaining];
    for (const i of slots) {
      const seat = seats[i];
      const score = counts[seat];
      let j = i;
      while (j > 0 && scores[j - 1] < score) {
        scores[j] = scores[j - 1];
        order[j] = order[j - 1];
        j--;
      }
      order[j] = seat;
      scores[j] = score;
    }
    let key = 1;
    for (const score of scores) key = key * shift[score * 2] + 1;
    let result = cache.get(key);
    if (!result) {
      result = emptyBranches();
      if (!remaining) {
        const { kind, leaders } = tally(scores, slots, alive.length, pk);
        result.total = 1;
        if (kind === 'exile') result.exile[leaders[0]] = 1;
        else result[kind] = 1;
      } else {
        const votes = weights[weights.length - remaining];
        for (const i of slots) {
          scores[i] += votes;
          add(result, scores, slots, remaining - 1);
          scores[i] -= votes;
        }
        if (abstain) add(result, scores, slots, remaining - 1);
      }
      cache.set(key, result);
    }
    out.total += result.total;
    out.pk += result.pk;
    out.allTied += result.allTied;
    out.noVotes += result.noVotes;
    out.repeatTie += result.repeatTie;
    for (const i of slots) {
      const ways = result.exile[i];
      if (ways) out.exile[order[i]] = (out.exile[order[i]] ?? 0) + ways;
    }
  }
  return counts => {
    const branches = emptyBranches();
    add(branches, counts, targets, unknown.length);
    return branches;
  };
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
  const voters = electorate(view, targets);
  const declared = view.options.filter(o => o.actionType === 'DAY_VOTE').flatMap(o => o.targets);
  if (declared.length !== targets.length || !targets.every(s => declared.includes(s)) ||
      pk && view.pkSeats?.length && (view.pkSeats.length !== targets.length ||
        !targets.every(s => view.pkSeats.includes(s)))) {
    throw new Error('推演目标与投票契约不符');
  }
  const abstain = view.options.some(o => o.actionType === 'DAY_VOTE_ABSTAIN');
  const choices = abstain ? [...targets, null] : targets;
  if (!choices.length) throw new Error('没有合法投票选项');
  const cast = {};
  const missed = [];
  for (const event of view.events) {
    if (event.day !== day || event.round !== round || event.sheriff) continue;
    if (event.type === 'missedVote') missed.push(event.seat);
    if (event.type !== 'vote') continue;
    if (Object.hasOwn(cast, event.seat)) throw new Error('重复实投');
    cast[event.seat] = event.target;
  }
  const assumed = { ...predictions };
  if (!voters.includes(selfSeat) || missed.includes(selfSeat) ||
      Object.hasOwn(cast, selfSeat) || Object.hasOwn(assumed, selfSeat)) {
    throw new Error('本席不能重复或越权投票');
  }
  if (Object.keys(assumed).some(s => Object.hasOwn(cast, s))) throw new Error('预测与实投重复');
  const known = { ...cast, ...assumed };
  const { counts, unknown: pending } = countVotes(voters, targets, known, abstain, view.sheriffSeat, missed);
  const unknown = pending.filter(s => s !== selfSeat);
  const project = projector(view, targets, unknown, abstain);
  // 比较同一组其他人的投法在加入本席这一票前后的变化。即使禁弃票也有比较基准。
  const withoutOwnExile = project(counts).exile;
  const ownWeight = ballotWeight(selfSeat, view.sheriffSeat);
  const results = new Map();
  for (const target of choices) {
    if (target !== null) counts[target] += ownWeight;
    const { leaders, highest } = tally(counts, targets, alive.length, pk);
    const branches = project(counts);
    if (target !== null) counts[target] -= ownWeight;
    results.set(target, {
      round, cast, assumed, unknown, ...(missed.length && { missed }), leaders, highest, withoutOwnExile, branches,
    });
  }
  return results;
}
