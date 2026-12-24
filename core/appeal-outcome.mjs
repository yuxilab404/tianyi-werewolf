import { ballotWeight, resolveBallot } from './consequences.mjs';

// 固定实投和本次采用的票向假设。剩余票全给当前最强对手，得到对手得票上界。
// margin > 0 只对这组假设成立。改变承诺、首投方向或票权时需要重算。
function boundsFor(target, rivals, weights, remaining) {
  const targetWeight = weights[target];
  const rivalWeight = weights[rivals[0]];
  return { targetWeight, rivalWeight, remaining, margin: targetWeight - rivalWeight - remaining };
}

// 普通票只排除假设中的自票。若某席拿到自己的票，和投给别人的位置互换，
// 后者必然不是该席本人。每位候选的票数上限已先扣掉他自己，必能找到交换位置。
function assign(voters, slots) {
  for (const [i, voter] of voters.entries()) {
    if (slots[i] !== voter) continue;
    const j = slots.findIndex(s => s !== voter);
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return Object.fromEntries(voters.map((s, i) => [s, slots[i]]));
}

// 单独枚举未定警长的去向和普通票给目标的张数。改票后目标须独占第一，
// 因而每个对手都有收票上限。改票前只需有一人能追平目标，优先把票给此人。
// 剩余普通票可在各上限内任意分配，最后按席位还原投法，交给正式结算器复算。
function completion(unknown, target, rivals, weights, from, changed, { targets, sheriffSeat, abstain }) {
  if (!unknown.length) return {};
  const voters = unknown.filter(s => s !== sheriffSeat);
  const n = voters.length;
  const options = unknown.includes(sheriffSeat) ? targets.filter(s => s !== sheriffSeat) : [undefined];
  if (unknown.includes(sheriffSeat) && abstain) options.push(null);
  const previous = {};
  for (const [seat, vote] of Object.entries(from)) {
    if (vote !== null) previous[vote] = (previous[vote] ?? 0) + ballotWeight(+seat, sheriffSeat);
  }
  const eligible = s => n - Number(voters.includes(s));
  for (const sheriff of options) {
    const base = s => weights[s] + (s === sheriff ? ballotWeight(sheriffSeat, sheriffSeat) : 0);
    for (let count = 0; count <= eligible(target); count++) {
      const highest = base(target) + count;
      const capacity = {};
      let room = 0;
      let pivot;
      for (const s of rivals) {
        const cap = Math.min(eligible(s), Math.ceil(highest - base(s)) - 1);
        if (cap < 0) { room = -1; break; }
        capacity[s] = cap;
        room += cap;
        if (!pivot && base(s) + (previous[s] ?? 0) + Math.min(cap, n - count) >= highest - changed) pivot = s;
      }
      if (!pivot || room < 0 || (!abstain && room < n - count)) continue;
      const slots = Array(count).fill(target);
      for (const s of [pivot, ...rivals.filter(s => s !== pivot)]) {
        const votes = Math.min(capacity[s], n - slots.length);
        for (let i = 0; i < votes; i++) slots.push(s);
        if (slots.length === n || abstain) break;
      }
      while (slots.length < n) slots.push(null);
      const votes = assign(voters, slots);
      if (sheriff !== undefined) votes[sheriffSeat] = sheriff;
      return votes;
    }
  }
}

function* alternatives(group, known, rivals, abstain) {
  // 多人组只含已知方向。未定听众优先尝试他提到过的方向，再试所有合法对照。
  const { actor, target } = group[0];
  if (Object.hasOwn(known, actor)) {
    yield Object.fromEntries(group.map(l => [l.actor, known[l.actor]]));
    return;
  }
  for (const s of new Set([target, ...rivals])) {
    if (s !== actor && rivals.includes(s)) yield { [actor]: s };
  }
  if (abstain) yield { [actor]: null };
}

function compare(context, group, bestMargin) {
  const { contract, target, voters, known, search } = context;
  const { targets, sheriffSeat } = contract;
  const actors = group.map(l => l.actor);
  const to = Object.fromEntries(actors.map(s => [s, target]));
  const fixed = { ...known };
  for (const s of actors) delete fixed[s];
  const unknown = voters.filter(s => !Object.hasOwn(fixed, s) && !actors.includes(s));
  const weight = s => ballotWeight(s, sheriffSeat);
  const weights = Object.fromEntries(targets.map(s => [s, 0]));
  for (const [s, vote] of Object.entries(fixed)) if (vote != null) weights[vote] += weight(+s);
  const changed = actors.reduce((total, s) => total + weight(s), 0);
  weights[target] += changed;
  const rivals = targets.filter(s => s !== target).sort((a, b) => weights[b] - weights[a] || a - b);
  const remaining = unknown.reduce((total, s) => total + weight(s), 0);
  const bounds = boundsFor(target, rivals, weights, remaining);
  search.groups++;
  // 目标本人未表态时，构造反事实也不用他给自己加票。排除怎么分配也不可能
  // 独占的方案，以及改票前已独占的方案。已知单票仍结算一次，便于复核再平。
  if (actors.length > 1 || unknown.length) {
    const possible = remaining - (unknown.includes(target) ? weight(target) : 0);
    if (bounds.targetWeight + possible <= bounds.rivalWeight || bounds.margin > 2 * changed) return;
  }
  if (actors.length > 1 && bounds.margin <= bestMargin) return;

  for (const from of alternatives(group, known, rivals, contract.abstain)) {
    const votes = completion(unknown, target, rivals, weights, from, changed, contract);
    if (!votes) continue;
    const otherVotes = { ...fixed, ...votes };
    search.comparisons++;
    const after = resolveBallot({ ...contract, ballots: { ...otherVotes, ...to } });
    if (after.exile !== target && (unknown.length || actors.length > 1)) continue;
    const before = resolveBallot({ ...contract, ballots: { ...otherVotes, ...from } });
    const trial = { actors, target, from, otherVotes, unknown, before, after, bounds };
    if (actors.length === 1) trial.rival = from[actors[0]];
    if (before.exile !== target && after.exile === target) return trial;
    if (!unknown.length && actors.length === 1) group[0].trial = trial;
  }
}

function* groups(list, size, start = 0, prefix = []) {
  if (prefix.length === size) {
    yield prefix;
    return;
  }
  for (let i = start; i <= list.length - (size - prefix.length); i++) {
    yield* groups(list, size, i + 1, [...prefix, list[i]]);
  }
}

// 先比较单票，再按人数递增搜索需要改变的既有方向。未定者的各种投法属于
// 同一对照组的共同前提，不能既把他算作潜在支持者，又再算一次改票收益。
// 同人数先比较剩余票上界下的领先幅度，平手保留调用者给出的听众优先级。
export function chooseAppeal(view, window, target, scenario, ranked) {
  const { alive, pk, counts, sheriffSeat } = view;
  const { targets, voters, abstain } = window;
  const { assumed, cast, missed = [] } = scenario;
  const contract = { alive, pk, counts, sheriffSeat, targets, abstain, missed };
  const search = { groups: 0, comparisons: 0 };
  const context = { contract, target, voters: voters.filter(s => !missed.includes(s)),
    known: { ...cast, ...assumed }, search };
  const directed = ranked.filter(l => Object.hasOwn(assumed, l.actor));
  let selection;
  for (let size = 1; size <= Math.max(1, directed.length) && !selection; size++) {
    for (const group of groups(size === 1 ? ranked : directed, size)) {
      const trial = compare(context, group, selection?.bounds.margin ?? -Infinity);
      if (!trial) continue;
      if (size === 1) group[0].opportunity = trial;
      if (!selection || trial.bounds.margin > selection.bounds.margin) selection = trial;
    }
  }
  return { search, ...(selection && { selection }) };
}
