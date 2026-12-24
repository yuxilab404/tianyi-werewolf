import { standardTwelve as counts, twelveSeats as seats, isWolf, wolfCount } from './board.mjs';

const roles = Object.keys(counts);
const gods = roles.filter(r => !isWolf(r) && r !== 'VILLAGER');
const godKeys = gods.map(r => r.toLowerCase());
const seerIndex = gods.indexOf('SEER');
const keys = ['wolf', 'king', ...godKeys, 'villager', 'goodFinish', 'wolfFinish'];
const bit = s => 1 << (s - 1);
const maskOf = list => list.reduce((mask, s) => mask | bit(s), 0);
const full = maskOf(seats);
const single = mask => mask !== 0 && (mask & (mask - 1)) === 0;
const packSize = wolfCount(counts);

// 只有固定席号组合可跨局复用。身份、死亡和权重均在每次推理时重建。
const packs = [];
for (let mask = 1; mask <= full; mask++) {
  const members = seats.filter(s => mask & bit(s));
  if (members.length === packSize) packs.push({ mask, members });
}

function allowedSeats(constraints) {
  const allowed = Object.fromEntries(roles.map(role => [role, full]));
  for (const fact of constraints) {
    if (fact.seat == null) continue;
    for (const role of roles) {
      const valid = fact.wolf == null ? fact.role === role : isWolf(role) === fact.wolf;
      if (!valid) allowed[role] &= ~bit(fact.seat);
    }
  }
  return allowed;
}

// 独立的十二人手写对照，尚未按实战校准。只为相容组合分配正权重。
// 认民给同身份两倍，跳神给本人八倍、狼队两倍。相同声明只取当前有效值。
function weights({ claims, signals, ballots }, self) {
  const claim = s => s === self ? undefined : claims[s];
  const villagers = maskOf(seats.filter(s => claim(s) === 'VILLAGER'));
  const special = maskOf(seats.filter(s => gods.includes(claim(s))));
  const reports = [];
  const stances = [];
  for (const item of signals) {
    if (item.actor === self || !item.target || item.actor === item.target) continue;
    if (item.kind === 'checkWolf' || item.kind === 'checkGood') reports.push(item);
    else if (['trust', 'suspect', 'vote'].includes(item.kind)) stances.push(item);
  }
  const votes = ballots.filter(b => b.actor !== self && b.target && b.actor !== b.target);
  return {
    god: (s, role) => claim(s) === role ? 8 : 1,
    villager: mask => 2 ** countBits(mask & villagers),
    reporters: maskOf(reports.map(r => r.actor)),
    pack(mask) {
      // 同阵营互推权重较低，实投比口头立场更强。本席行动不返作证据。
      let score = 0;
      for (const { actor, target, kind } of stances) {
        if (!(bit(target) & mask)) continue;
        const ally = bit(actor) & mask;
        score += kind === 'trust' ? (ally ? 1 : 0) : (ally ? -2 : 1);
      }
      for (const { actor, target } of votes) {
        if (bit(target) & mask) score += bit(actor) & mask ? -4 : 2;
      }
      const mass = 2 ** (countBits(mask & special) + Math.max(-8, Math.min(8, score / 8)));
      // 报验真伪同时依赖两席。先固定狼队，再按每一位可能的真预单独加权。
      const checks = new Int16Array(seats.length + 1);
      for (const { actor, target, kind } of reports) {
        checks[actor] += Boolean(bit(target) & mask) === (kind === 'checkWolf') ? 1 : -1;
      }
      const seer = Array.from(checks, n => 4 ** Math.max(-2, Math.min(2, n)));
      return { mass, seer };
    },
  };
}

function countBits(mask) {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
}

// 最多 12×11×10×9 种神职位次。按四神集合归并，有报验时再按真预分组。
// 同组内狼队、平民、报验和终局因素完全相同，保留各具体神职的边际。
function godGroups(allowed, weight, possibleDeaths) {
  const byMask = new Map();
  const layout = [];
  const order = [];
  function assign(index, mask, mass) {
    if (index < gods.length) {
      const role = gods[index];
      for (const s of seats) {
        if (!(bit(s) & allowed[role]) || bit(s) & mask) continue;
        layout[s] = role;
        order[index] = s;
        assign(index + 1, mask | bit(s), mass * weight.god(s, role));
        layout[s] = undefined;
      }
      return;
    }
    if (!possibleDeaths(layout)) return;
    if (!byMask.has(mask)) byMask.set(mask, { mask, ways: 0, groups: new Map() });
    const row = byMask.get(mask);
    row.ways++;
    // 没有报验的真预，组合权重不再依赖狼队，合在同一组。
    const seer = weight.reporters & bit(order[seerIndex]) ? order[seerIndex] : 0;
    if (!row.groups.has(seer)) {
      row.groups.set(seer, { seer, mass: 0, assignments: [], partnerWays: 0, partnerMass: 0 });
    }
    const group = row.groups.get(seer);
    // 每行存一个权重和按 gods 排列的四个席号，避免为上万个排列分别建对象。
    group.assignments.push(mass, ...order);
    group.mass += mass;
  }
  assign(0, 0, 1);
  return [...byMask.values()];
}

function totals() {
  return Object.fromEntries(seats.map(s => [s, Object.fromEntries(keys.map(key => [key, 0]))]));
}

function summarize({ groups, teams, allowed, live, weight }, filter) {
  const support = totals();
  const estimates = totals();
  let worlds = 0;
  let mass = 0;
  let excluded = 0;
  function add(mask, key, n, w) {
    while (mask) {
      const seat = 32 - Math.clz32(mask & -mask);
      support[seat][key] += n;
      estimates[seat][key] += w;
      mask &= mask - 1;
    }
  }

  for (const team of teams) {
    const wolves = team.mask & live;
    const nKings = team.nKings;
    for (const row of groups) {
      if (row.mask & team.mask) continue;
      const villagers = full ^ (row.mask | team.mask);
      if (villagers & ~allowed.VILLAGER) continue;
      const n = nKings * row.ways;
      const divine = row.mask & live;
      const folk = villagers & live;
      const ongoing = wolves && divine && folk;
      if (filter && !ongoing) {
        excluded += n;
        continue;
      }
      const base = team.mass * weight.villager(villagers);
      let perKing = 0;
      for (const group of row.groups.values()) {
        const factor = base * team.seer[group.seer];
        group.partnerWays += nKings;
        group.partnerMass += nKings * factor;
        perKing += group.mass * factor;
      }
      const w = nKings * perKing;
      worlds += n;
      mass += w;
      add(team.mask, 'wolf', n, w);
      add(team.kingsMask, 'king', row.ways, perKing);
      add(villagers, 'villager', n, w);
      // 只计算该席直接出局的后果，刀口可能被守，不把已选刀口当成既成死亡。
      if (!ongoing) continue;
      if (single(wolves)) add(wolves, 'goodFinish', n, w);
      if (single(divine)) add(divine, 'wolfFinish', n, w);
      if (single(folk)) add(folk, 'wolfFinish', n, w);
    }
  }
  if (!worlds) {
    if (!excluded) throw new Error('身份配置与可见信息冲突');
    // 全部被阶段过滤时没有更新任何边际，沿用未剪枝结果并显式记录阶段冲突。
    return null;
  }
  for (const row of groups) for (const group of row.groups.values()) {
    const { assignments } = group;
    for (let i = 0; i < assignments.length;) {
      const w = group.partnerMass * assignments[i++];
      for (const key of godKeys) add(bit(assignments[i++]), key, group.partnerWays, w);
    }
  }
  for (const s of seats) {
    const stats = estimates[s];
    stats.certain = {};
    for (const key of keys) {
      const n = support[s][key];
      const certain = n === 0 ? false : n === worlds ? true : null;
      stats.certain[key] = certain;
      stats[key] = certain == null ?
        Math.max(Number.MIN_VALUE, Math.min(1 - Number.EPSILON / 2, stats[key] / mass)) : Number(certain);
    }
  }
  return { worlds, estimates, excludedByPhase: excluded };
}

export function inferTwelve(view, evidence, constraints, dayAction, possibleDeaths) {
  const allowed = allowedSeats(constraints);
  const weight = weights(evidence, view.selfSeat);
  const groups = godGroups(allowed, weight, possibleDeaths);
  const teams = [];
  for (const { mask, members } of packs) {
    const kings = members.filter(s => (allowed.WHITE_WOLF_KING & bit(s)) && !((mask ^ bit(s)) & ~allowed.WOLF));
    if (kings.length) teams.push({ mask, nKings: kings.length, kingsMask: maskOf(kings), ...weight.pack(mask) });
  }
  const action = view.options?.[0]?.actionType;
  const skillWindow = action === 'SHERIFF_BADGE' ||
    view.phase === 'night' && /^(WOLF|WITCH|SEER|GUARD|HUNTER)_|^LAST_WORD$/.test(action) ||
    view.phase === 'day' && /^(HUNTER_|LAST_WORD$|WOLF_KING_|SHERIFF_)/.test(action);
  const filter = Boolean(dayAction || skillWindow);
  const factors = { groups, teams, allowed, live: maskOf(view.alive), weight };
  const result = summarize(factors, filter);
  if (filter) constraints.push({ source: dayAction ? 'dayAction' : 'skillWindow', applied: Boolean(result) });
  return { ...(result ?? summarize(factors, false)), constraints, phaseConflict: !result,
    inferenceMethod: 'twelve-factorized-v1' };
}
