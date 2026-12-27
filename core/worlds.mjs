import { claimEvidence, claimLikelihood } from './claim-likelihood.mjs';
import { reportSources } from './evidence.mjs';
import { inWindow, maySeeCheck } from './visibility.mjs';
import { standardEight as board, eightSeats as seats, twelveSeats, isTwelve, isWolf } from './board.mjs';
import { inferTwelve } from './twelve-worlds.mjs';
const roles = Object.keys(board);

function constraintsFor(view, events, checks, twelve = false) {
  const { counts, selfSeat, role, privateInfo, alive } = view;
  if (!twelve && (Object.keys(counts).length !== roles.length || roles.some(r => counts[r] !== board[r]))) {
    throw new Error('身份配置与八人局不符');
  }
  function checkSeat(seat) {
    if (!(twelve ? twelveSeats : seats).includes(seat)) throw new Error(twelve ? '座位不在十二人名单' : '座位不在八人名单');
  }
  if (!alive.length || new Set(alive).size !== alive.length) throw new Error('存活座位缺失或重复');
  alive.forEach(checkSeat);
  const constraints = [{ source: 'self', seat: selfSeat, role }];
  if (twelve ? isWolf(role) : role === 'WOLF') {
    for (const seat of privateInfo.teammates) {
      if (seat === selfSeat) throw new Error('狼同伴与本席冲突');
      // 只公布同伴席号时，不猜哪一位是白狼王。
      const known = twelve ? privateInfo.teammateRoles?.[seat] : 'WOLF';
      if (known != null && !isWolf(known)) throw new Error('狼同伴身份冲突');
      constraints.push({ source: 'teammate', seat, ...(known == null ? { wolf: true } : { role: known }) });
    }
  }
  if (role === 'SEER') {
    for (const c of checks) {
      if (Number.isInteger(c.day) && !maySeeCheck(view, c)) continue;
      if (!Number.isInteger(c.day) || c.day < 1 || typeof c.wolf !== 'boolean' || c.seat === selfSeat) {
        throw new Error('查验信息冲突');
      }
      constraints.push({ source: 'check', day: c.day, seat: c.seat, wolf: c.wolf });
    }
  }
  const deaths = new Map();
  const absent = new Map();
  const nights = new Map();
  let hunter = null;
  for (const [eventIndex, e] of events.entries()) {
    if (!inWindow(view, e)) continue;
    const { type, seat } = e;
    if (type === 'reveal') {
      constraints.push({ source: type, seat, role: e.role, eventIndex });
    } else if (twelve && type === 'rosterExit') {
      checkSeat(seat);
      if (alive.includes(seat) || !Number.isInteger(e.day) || e.day < 1) throw new Error('出局与可见记录冲突');
      // 名单只能证明从哪个夜晚起已不在场。当天遗言或缺少时点的旧记录不能排除当夜行动。
      const firstNight = e.day + Number(e.phase !== 'night' || e.beforeNight !== true);
      if (!absent.has(seat) || firstNight < absent.get(seat).firstNight) absent.set(seat, { firstNight, eventIndex });
    } else if (type === 'hunterResult') {
      if (e.outcome === 'shot') checkSeat(e.target);
      else if (e.target != null || !['pass', 'timeout', 'circuit', 'error'].includes(e.outcome)) {
        throw new Error('无效猎人结果');
      }
      if (alive.includes(seat) || e.target === seat || alive.includes(e.target) ||
          (hunter && (hunter.seat !== seat || hunter.day !== e.day ||
            hunter.outcome !== e.outcome || hunter.target !== e.target))) {
        throw new Error('猎人结果冲突');
      }
      hunter = e;
      constraints.push({ source: type, seat, role: 'HUNTER', eventIndex });
    } else if (type === 'death') {
      checkSeat(seat);
      const previous = deaths.get(seat);
      if (alive.includes(seat) || previous && (previous.day !== e.day || previous.cause !== e.cause)) {
        throw new Error('出局与可见记录冲突');
      }
      if (previous) continue;
      deaths.set(seat, { day: e.day, cause: e.cause, eventIndex });
      if (e.cause === 'night') {
        if (!nights.has(e.day)) nights.set(e.day, []);
        nights.get(e.day).push(seat);
      }
    }
  }
  for (const fact of constraints) checkSeat(fact.seat);
  for (const [seat, row] of absent) {
    if (deaths.get(seat)?.day >= row.firstNight) throw new Error('出局与可见记录冲突');
  }

  // 枪杀单列。十二人中，守护或解药没有保住的目标，还能证明另一技能位当夜在场。
  const shots = [...deaths.keys()].filter(s => deaths.get(s).cause === 'shot');
  if (shots.length > 1 || hunter && (
    shots.some(s => s !== hunter.target || deaths.get(s).day !== hunter.day) ||
    deaths.has(hunter.seat) && deaths.get(hunter.seat).day !== hunter.day ||
    deaths.has(hunter.target) && deaths.get(hunter.target).cause !== 'shot'
  )) throw new Error('猎人结果与出局记录冲突');
  const publicShot = !!hunter || shots.length > 0;
  for (const [night, dead] of nights) {
    const affected = entry => entry.day === night && dead.includes(entry.seat);
    const guarded = twelve && role === 'GUARD' && privateInfo.guards?.some(affected);
    const saved = twelve && role === 'WITCH' && privateInfo.potions?.some(p => p.kind === 'save' && affected(p));
    if (dead.length < 2 && !guarded && !saved) continue;
    const prior = new Map([...deaths].filter(([, e]) => e.day < night));
    for (const [seat, row] of absent) {
      if (row.firstNight <= night && !prior.has(seat)) prior.set(seat, row);
    }
    const earlier = [...prior.keys()];
    constraints.push({ source: 'nightDeaths', day: night, seats: dead, earlier, publicShot,
      ...(guarded && { requiresAlive: 'WITCH' }), ...(saved && { requiresAlive: 'GUARD' }),
      ...(view.publicHunter === true && { publicHunter: true }),
      eventIndices: [...dead.map(s => deaths.get(s).eventIndex), ...earlier.map(s => prior.get(s).eventIndex)] });
  }
  return constraints;
}

function possibleDeaths(world, nights) {
  // 无公开窗口证据时兼容夜间私下开枪。唯一猎人只可能在自己出局当夜补一枪。
  // 剩下的额外死亡每人需要一瓶毒，且女巫在那夜开始前必须还活着。
  let poison = 1;
  for (const { day, seats, earlier, publicShot, publicHunter, requiresAlive } of nights) {
    if (requiresAlive && earlier.some(s => world[s] === requiresAlive)) return false;
    // 十二人守卫本人确认守护。非首夜女巫不能自救，若她是唯一夜死的被守者，
    // 公开询枪局中只剩自毒这一解释，须与其他夜晚共用一瓶毒药。
    const selfPoison = publicHunter && day > 1 && requiresAlive === 'WITCH' && world[seats[0]] === 'WITCH';
    if (seats.length < 2 && !selfPoison) continue;
    const canShoot = !publicHunter && !publicShot && seats.some(s => world[s] === 'HUNTER');
    const required = seats.length === 1 ? 1 : seats.length - 1 - Number(canShoot);
    if (required > poison || required > 0 && earlier.some(s => world[s] === 'WITCH')) return false;
    poison -= required;
  }
  return true;
}

export function enumerateWorlds(view, events, checks, dayAction) {
  const constraints = constraintsFor(view, events, checks);
  const nights = constraints.filter(c => c.source === 'nightDeaths');
  const allowed = [[], ...seats.map(s => roles.filter(r => constraints.every(c =>
    c.seat !== s || (c.source === 'check' ? c.wolf === (r === 'WOLF') : c.role === r))))];
  const remaining = { ...view.counts };
  const assignment = [null];
  const worlds = [];
  function assign(seat) {
    if (seat > seats.length) {
      if (possibleDeaths(assignment, nights)) worlds.push(assignment.slice());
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
  // 夜间技能看到的是统一结算前的名单。公开询问猎人或遗言时已经判过胜负。
  const action = view.options?.[0]?.actionType;
  const skillWindow = view.phase === 'night' && /^(WOLF|WITCH|SEER)_|^LAST_WORD$/.test(action) ||
    view.phase === 'day' && /^(HUNTER_|LAST_WORD$)/.test(action);
  if (dayAction || skillWindow) {
    const active = worlds.filter(world => sides(world, view.alive).ongoing);
    constraints.push({ source: dayAction ? 'dayAction' : 'skillWindow', applied: active.length > 0 });
    if (active.length) {
      return { worlds: active, constraints, excludedByPhase: worlds.length - active.length, phaseConflict: false };
    }
  }
  return { worlds, constraints, excludedByPhase: 0, phaseConflict: Boolean(dayAction || skillWindow) };
}

function sides(world, alive) {
  let wolves = 0;
  let villagers = 0;
  for (const s of alive) {
    if (world[s] === 'WOLF') wolves++;
    if (world[s] === 'VILLAGER') villagers++;
  }
  const gods = alive.length - wolves - villagers;
  return { wolves, villagers, gods, ongoing: wolves > 0 && villagers > 0 && gods > 0 };
}

// 只有本席预言家可以直接排除所有对跳者的身份声明。报验内容另按各自目标核实。
function contraryReports({ role, selfSeat }, evidence, constraints) {
  const found = new Map();
  if (role !== 'SEER') return found;
  const facts = new Map([[selfSeat, { source: 'self', wolf: false }]]);
  for (const fact of constraints) {
    if (fact.source === 'check' && !facts.has(fact.seat)) facts.set(fact.seat, fact);
  }
  const verified = evidence.confirmed ?? evidence;
  for (const signal of evidence.signals) {
    const { actor, target, kind, eventIndex } = signal;
    const fact = facts.get(target);
    if (!fact || actor === selfSeat || found.has(actor) || evidence.claims[actor] !== 'SEER' ||
        verified.claims[actor] !== 'SEER' || !['checkWolf', 'checkGood'].includes(kind) ||
        fact.wolf === (kind === 'checkWolf')) continue;
    if (verified !== evidence && !verified.signals.some(v => v.actor === actor && v.target === target &&
      v.kind === kind && v.eventIndex === eventIndex)) continue;
    found.set(actor, { actor, target, kind, eventIndex, source: fact.source,
      ...(fact.source === 'check' && { checkDay: fact.day }) });
  }
  return found;
}

// 同一段报验带出的怀疑、信任或票向不是第二条身份证据。保留票向供预测使用。
function distinctSignals(signals, reports = []) {
  const key = s => [s.eventIndex, s.actor, s.target].join('/');
  const covered = new Set(reports.map(key));
  const byTarget = new Map();
  for (const s of signals) {
    const k = key(s);
    if (s.kind === 'checkWolf' || s.kind === 'checkGood' || !covered.has(k) && !byTarget.has(k)) byTarget.set(k, s);
  }
  return [...byTarget.values()];
}

export function weight(world, { signals, ballots, contrary, claimScore }, selfSeat) {
  let score = 0;
  for (const { actor, target, kind } of signals) {
    const wolf = world[target] === 'WOLF';
    if (kind === 'checkWolf' || kind === 'checkGood') {
      const matches = wolf === (kind === 'checkWolf');
      // 冒认者仍有可能是好人。每人仅一次以报验不实替换普通的非预言家报验扣分。
      const conflict = contrary?.get(actor);
      if (world[actor] === 'SEER' || world[actor] !== 'WOLF' && conflict &&
          conflict.target === target && conflict.kind === kind) {
        score += matches ? 1.8 : -2.5;
      } else if (world[actor] !== 'WOLF') score -= 0.55;
      else if (!matches) score += 0.15;
    } else if (kind === 'trust') {
      if (wolf && world[actor] === 'WOLF') score += 0.2;
    } else if (wolf) {
      score += world[actor] === 'WOLF' ? -0.38 : 0.12;
    }
  }
  for (const { actor, target } of ballots) {
    // 本席自己的猜测和投票不能循环强化身份判断。
    if (actor === selfSeat) continue;
    const wolf = world[actor] === 'WOLF';
    if (target && world[target] === 'WOLF') score += wolf ? -0.8 : 0.22;
  }
  return Math.exp(Math.min(35, Math.max(-35, score)) + (claimScore?.(world) ?? 0));
}

function totals() {
  return { wolf: 0, seer: 0, witch: 0, hunter: 0, villager: 0, goodFinish: 0, wolfFinish: 0 };
}

// 仅离线训练按需取出各狼队的相对权重。与逐席边际共用同一遍枚举与阶段过滤。
export function infer(view, evidence, checks, dayAction, weigh = weight, speech, { collectTeams, claimVersion } = {}) {
  if (isTwelve(view.counts)) {
    if (weigh !== weight) throw new Error('十二人分组推理不接受逐组合权重');
    const constraints = constraintsFor(view, view.events, checks, true);
    const nights = constraints.filter(c => c.source === 'nightDeaths');
    return inferTwelve(view, { ...evidence, signals: distinctSignals(evidence.signals) }, constraints,
      dayAction, layout => possibleDeaths(layout, nights), speech, { collectTeams, claimVersion });
  }
  // 硬约束回指原始视图。语义层去重后，events 中的位置可能与输入不同。
  const { worlds, constraints, excludedByPhase, phaseConflict } = enumerateWorlds(view, view.events, checks, dayAction);
  const { claims, signals, ballots } = evidence;
  const contrary = weigh === weight ? contraryReports(view, evidence, constraints) : null;
  const items = contrary ? claimEvidence(view, evidence) : null;
  const context = items
    ? { signals: distinctSignals(signals, reportSources(evidence)), ballots, contrary, claimScore: claimLikelihood(items) }
    : structuredClone({ claims, signals, ballots });
  let logarithmic;
  let largest = -Infinity;
  const weights = worlds.map(world => {
    const value = weigh(Object.freeze(world), context, view.selfSeat);
    const log = value != null && typeof value === 'object' && Object.hasOwn(value, 'logWeight');
    logarithmic ??= log;
    let w = log ? value.logWeight : value;
    if (logarithmic !== log || !Number.isFinite(w) || !log && w <= 0) throw new Error('身份组合权重无效');
    if (speech) {
      if (weigh !== weight) throw new Error('发言得分只配合标准权重');
      let extra = 0;
      for (const s of seats) if (world[s] === 'WOLF') extra += speech[s]?.logRatio ?? 0;
      w *= Math.exp(extra);
    }
    largest = Math.max(largest, w);
    return w;
  });

  // 先按最大值缩放，避免总权重溢出。另记未加权的支持组合数，用于证明确定性。
  // 女巫收到毒药询问且当夜刀口可见，先按狼刀结算。刀口不影响身份枚举本身。
  const victim = view.role === 'WITCH' && view.phase === 'night' &&
    view.options?.some(o => o.actionType === 'WITCH_POISON') ? view.privateInfo.victim : null;
  const afterKnife = victim && view.alive.includes(victim) ? view.alive.filter(s => s !== victim) : null;
  const initial = () => afterKnife ? { ...totals(), poisonEffective: 0, poisonWolf: 0 } : totals();
  const support = [null, ...seats.map(initial)];
  const estimates = Object.fromEntries(seats.map(s => [s, initial()]));
  const teamWeights = collectTeams ? new Map() : undefined;
  let mass = 0;
  for (const [i, world] of worlds.entries()) {
    const w = logarithmic ? Math.exp(weights[i] - largest) : weights[i] / largest;
    if (teamWeights) {
      let team = 0;
      for (const seat of seats) if (world[seat] === 'WOLF') team |= 1 << (seat - 1);
      teamWeights.set(team, (teamWeights.get(team) ?? 0) + w);
    }
    mass += w;
    const live = afterKnife ?? view.alive;
    const { wolves, villagers, gods, ongoing } = sides(world, live);
    for (const s of seats) {
      const r = world[s];
      const key = r.toLowerCase();
      estimates[s][key] += w;
      support[s][key]++;
      // 狼刀已屠边、已杀掉最后一狼或同刀同毒的分支，不能再给毒药计收益。
      if (!ongoing || !live.includes(s)) continue;
      if (afterKnife) {
        if (s === view.selfSeat) continue;
        estimates[s].poisonEffective += w;
        support[s].poisonEffective++;
        if (r === 'WOLF') {
          estimates[s].poisonWolf += w;
          support[s].poisonWolf++;
        }
      }
      const group = r === 'WOLF' ? wolves : r === 'VILLAGER' ? villagers : gods;
      if (group !== 1) continue;
      const finish = r === 'WOLF' ? 'goodFinish' : 'wolfFinish';
      estimates[s][finish] += w;
      support[s][finish]++;
    }
  }
  for (const s of seats) {
    const stats = estimates[s];
    const certain = {};
    for (const [key, n] of Object.entries(support[s])) {
      certain[key] = n === 0 ? false : n === worlds.length ? true : null;
      // 仍有反例时，舍入和下溢都不能产生代表硬结论的边界值。
      const p = stats[key] / mass;
      stats[key] = certain[key] === null ? Math.max(Number.MIN_VALUE, Math.min(1 - Number.EPSILON / 2, p)) : Number(certain[key]);
    }
    stats.certain = certain;
  }
  return { estimates, worlds: worlds.length, constraints, excludedByPhase, phaseConflict,
    ...(teamWeights && { teamWeights }),
    ...(items && { claimEvidence: items }),
    ...(contrary?.size && { reportConflicts: [...contrary.values()] }) };
}
