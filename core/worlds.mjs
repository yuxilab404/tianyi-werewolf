// 枚举视角内的身份分配。角色总量、翻牌和本席已知信息是硬约束。
// 软证据只给组合调权，下列经验权重有待新局校准。
const roles = ['WOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'];
const seats = Array.from({ length: 8 }, (_, i) => i + 1);

function possibilities({ counts, selfSeat, role, privateInfo }, events, checks) {
  if (!roles.every(r => Number.isInteger(counts[r]) && counts[r] >= 0) ||
      roles.reduce((n, r) => n + counts[r], 0) !== seats.length) {
    throw new Error('身份配置与八人局不符');
  }
  const known = [{ seat: selfSeat, role }, ...events.filter(e => e.type === 'reveal')];
  if (role === 'WOLF') {
    for (const seat of privateInfo.teammates) known.push({ seat, role: 'WOLF' });
  }
  const allowed = [[], ...seats.map(s => roles.filter(r =>
    known.every(e => e.seat !== s || e.role === r) &&
    checks.every(c => c.seat !== s || c.wolf === (r === 'WOLF'))))];
  const remaining = { ...counts };
  const assignment = [null];
  const worlds = [];
  function assign(seat) {
    if (seat > seats.length) {
      worlds.push(assignment.slice());
      return;
    }
    for (const r of allowed[seat]) {
      if (!remaining[r]) continue;
      remaining[r]--;
      assignment[seat] = r;
      assign(seat + 1);
      remaining[r]++;
    }
  }
  assign(1);
  if (!worlds.length) throw new Error('身份配置与可见信息冲突');
  return worlds;
}

function sides(world, alive) {
  let wolves = 0;
  let villagers = 0;
  for (const s of alive) {
    if (world[s] === 'WOLF') wolves++;
    if (world[s] === 'VILLAGER') villagers++;
  }
  return { wolves, villagers, gods: alive.length - wolves - villagers };
}

function weight(world, { claims, signals, ballots }, selfSeat) {
  let score = 0;
  for (const [s, role] of Object.entries(claims)) {
    if (role === 'VILLAGER' || Number(s) === selfSeat) continue;
    if (world[s] === role) score += 1.5;
    else if (world[s] === 'WOLF') score += 0.65;
  }
  for (const { actor, target, kind } of signals) {
    const wolf = world[target] === 'WOLF';
    if (kind === 'checkWolf' || kind === 'checkGood') {
      const matches = wolf === (kind === 'checkWolf');
      if (world[actor] === 'SEER') score += matches ? 1.8 : -2.5;
      else if (world[actor] !== 'WOLF') score -= 0.55;
      else if (!matches) score += 0.15;
    } else if (kind === 'trust') {
      if (wolf && world[actor] === 'WOLF') score += 0.2;
    } else if (wolf) {
      score += world[actor] === 'WOLF' ? -0.38 : 0.12;
    }
  }
  for (const { actor, target, promised } of ballots) {
    // 本席自己的猜测和投票不能循环强化身份判断。
    if (actor === selfSeat) continue;
    const wolf = world[actor] === 'WOLF';
    if (promised && promised !== target && wolf) score += 0.27;
    if (target && world[target] === 'WOLF') score += wolf ? -0.8 : 0.22;
  }
  return Math.exp(Math.min(35, Math.max(-35, score)));
}

export function infer(view, evidence, checks, dayAction) {
  const { alive } = view;
  let worlds = possibilities(view, evidence.events, checks);
  const total = worlds.length;
  let phaseConflict = false;
  // 白天仍在正常讨论或投票可排除已分胜负的组合。技能及遗言可能尚待结算。
  if (dayAction) {
    const ongoing = worlds.filter(world => {
      const { wolves, villagers, gods } = sides(world, alive);
      return wolves && villagers && gods;
    });
    if (ongoing.length) worlds = ongoing;
    else phaseConflict = true;
  }
  const estimates = {};
  for (const s of seats) estimates[s] = { wolf: 0, seer: 0, witch: 0, goodFinish: 0, wolfFinish: 0 };
  let mass = 0;
  for (const world of worlds) {
    const w = weight(world, evidence, view.selfSeat);
    mass += w;
    const { wolves, villagers, gods } = sides(world, alive);
    for (const s of seats) {
      const stats = estimates[s];
      const r = world[s];
      if (r === 'WOLF') stats.wolf += w;
      if (r === 'SEER') stats.seer += w;
      if (r === 'WITCH') stats.witch += w;
      // 给定这个组合且只让该席出局时，能否直接结束。多技能连锁仍待平台结算。
      if (!alive.includes(s)) continue;
      if (r === 'WOLF' && wolves === 1) stats.goodFinish += w;
      if (r !== 'WOLF' && (r === 'VILLAGER' ? villagers : gods) === 1) stats.wolfFinish += w;
    }
  }
  for (const s of seats) {
    const stats = estimates[s];
    for (const key of Object.keys(stats)) stats[key] /= mass;
    // 即使浮点加法丢失极小权重，也只有规则排除后才可把身份视作确定。
    if (stats.wolf === 1 && worlds.some(world => world[s] !== 'WOLF')) stats.wolf = 1 - Number.EPSILON;
  }
  return { estimates, worlds: worlds.length, excludedByPhase: total - worlds.length, phaseConflict };
}
