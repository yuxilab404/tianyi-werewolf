// 十二人离线合成对手。权重是对手行为的场景假设，未按平台对局标定。
// 狼方沿用原池或 mixed。好人分别从自己的公开前缀和私有记录估计四狼组合，
// 可以互相说服，不能共享概率、私有信息、角色表或随机数状态。
import { isTwelve, isWolf, standardTwelve, twelveSeats, wolfCount } from '../core/board.mjs';
import { ballotWeight } from '../core/consequences.mjs';
import { readTable } from '../core/evidence.mjs';
import { maySeeCheck } from '../core/visibility.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';
import { createTwelvePool } from './twelve-pool.mjs';

const size = twelveSeats.length + 1;
const bit = s => 1 << (s - 1);
const maskOf = seats => seats.reduce((m, s) => m | bit(s), 0);
const teams = [];
const allSeats = maskOf(twelveSeats);
for (let mask = 1; mask <= allSeats; mask++) {
  const members = twelveSeats.filter(s => mask & bit(s));
  if (members.length === wolfCount(standardTwelve)) teams.push({ mask, members });
}

// 同一席发言与实投共用候选扰动。称呼座位、发言次数及对局长度不改变随机流。
function draw(seed, me, window, id) {
  let n = seed ^ Math.imul(me, 0x9e3779b9);
  for (const c of window) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n ^= Math.imul(id, 0x9e3779b1);
  n = Math.imul(n ^ n >>> 16, 0x7feb352d);
  n = Math.imul(n ^ n >>> 15, 0x846ca68b);
  return (((n ^ n >>> 16) >>> 0) + 0.5) / 2 ** 32;
}

const names = { SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', VILLAGER: '平民', GUARD: '守卫' };

// 只对狼队边际建模。每项匿名关系按 a、b 是否在同一狼队给对数分，
// 编译为单点和二次项，避免每次行动重排神职位次。
function weigh(view, table, omit) {
  const { selfSeat: me, role, privateInfo: info, alive } = view;
  const { events, claims, signals, ballots, sheriffBallots = [] } = table;
  let good = bit(me), wolf = 0;
  const live = maskOf(alive);
  const unary = new Float64Array(size), pair = new Float64Array(size * size);
  function relation(a, b, gg, gw, wg, ww) {
    unary[a] += wg - gg;
    unary[b] += gw - gg;
    pair[Math.min(a, b) * size + Math.max(a, b)] += ww - wg - gw + gg;
  }
  const link = omit !== 'noCheckLink' && omit !== 'noBoth';
  for (const e of events) {
    if (e.type === 'reveal') {
      if (isWolf(e.role)) wolf |= bit(e.seat);
      else good |= bit(e.seat);
    } else if (link && omit !== 'noDeaths' && e.type === 'death') {
      // 夜死可能来自毒药，自爆也可能带走同伴，不直接排除。
      if (e.cause === 'night') unary[e.seat] -= 1.45;
      if (e.cause === 'explode') unary[e.seat] -= 2.6;
    }
  }
  for (const c of info.checks) {
    if (c.wolf) wolf |= bit(c.seat);
    else good |= bit(c.seat);
  }
  for (const p of info.potions ?? []) if (p.kind === 'save') unary[p.seat] -= 2;
  for (const s of twelveSeats) {
    if (s === me || standardTwelve[claims[s]] !== 1 || isWolf(claims[s])) continue;
    const seer = claims[s] === 'SEER';
    unary[s] -= seer ? 2.8 : 2.1;
    if (!link || omit === 'noRivals') continue;
    if (role === claims[s]) unary[s] += 6.5;
    for (const t of twelveSeats) {
      if (t < s && t !== me && claims[t] === claims[s]) relation(t, s, -6.5, 0, 0, -1.2);
    }
  }
  for (const { actor, target, kind } of signals) {
    if (actor === target || kind !== 'checkWolf' && kind !== 'checkGood') continue;
    const red = kind === 'checkWolf';
    const force = claims[actor] === 'SEER' ? 4.6 : 1.2;
    if (link) {
      // 报验人可信才强约束目标。悍跳既可查杀好人也可能卖队友。
      relation(actor, target, red ? -force : 0, red ? 0 : -force, -0.55, -0.85);
    } else unary[target] += (red ? 1 : -1) * force / 2;
  }
  if (omit !== 'noHistory' && omit !== 'noBoth') {
    for (const { actor, target, round } of omit === 'noExileVotes' ? [] : ballots) {
      if (!target || target === actor || actor === me || round !== 1) continue;
      relation(actor, target, 0, 0.18, 0.06, -1.25);
    }
    for (const { actor, target, round } of omit === 'noElectionVotes' ? [] : sheriffBallots) {
      if (!target || actor === me || round !== 1) continue;
      relation(actor, target, 0, -0.12, -0.15, 0.65);
    }
  }
  const mass = new Float64Array(size);
  let total = 0;
  for (const { mask, members } of teams) {
    if ((mask & good) || (mask & wolf) !== wolf || !(mask & live)) continue;
    // 仍在游戏必有一神一民。此处只约束存活好人下限，未精算神职位次。
    const survivors = live & ~mask;
    if (!(survivors & (survivors - 1))) continue;
    let log = 0;
    for (let i = 0; i < members.length; i++) {
      const s = members[i];
      log += unary[s];
      for (let j = i + 1; j < members.length; j++) log += pair[s * size + members[j]];
    }
    const weight = Math.exp(log);
    total += weight;
    for (const s of members) mass[s] += weight;
  }
  if (!(total > 0) || !Number.isFinite(total)) throw new Error('十二人合成桌的可见约束冲突');
  return s => mass[s] / total;
}

// 只读已有的公开表态，不让表态互相循环抬高可信度。警长票按当前轮票权。
// 遗言可提供信息，出局者没有票。复投候选也没有投票权。
function rally(view, table, risk) {
  const support = new Float64Array(size);
  for (const s of view.alive) {
    if (s === view.selfSeat || view.pk && view.pkSeats.includes(s)) continue;
    const target = table.announced[s] ?? table.tentative[s] ?? (view.pk && table.cast[s]);
    if (!target) continue;
    const strength = table.announced[s] ? 1 : 0.4;
    support[target] += strength * ballotWeight(s, view.sheriffSeat) * (1 - 1.55 * risk(s));
  }
  return support;
}

function speech(view, table, target, risk, omit) {
  const { role, selfSeat: me, privateInfo: info, day, alive } = view;
  const type = view.options[0].actionType;
  const last = type === 'LAST_WORD', campaign = type === 'SHERIFF_SPEAK';
  const challenged = table.signals.some(e => e.target === me &&
    (e.kind === 'checkWolf' || e.day === day && ['vote', 'suspect'].includes(e.kind)));
  const expose = !campaign && omit !== 'noDisclosure' &&
    (challenged || last || alive.length <= 5 || role === 'WITCH' && info.potions?.some(p => p.kind === 'poison'));
  let text = expose || role === 'VILLAGER' || role === 'SEER' ? '我是' + names[role] + '。' : '';
  if (role === 'SEER') {
    for (const c of info.checks) text += '第' + c.day + '夜我验了' + c.seat + '号，是' + (c.wolf ? '狼人' : '好人') + '。';
  }
  if (campaign) return text;
  if (target) {
    const report = table.signals.find(e => e.kind === 'checkWolf' && e.target === target && risk(e.actor) < 0.3);
    if (report) text += '请核对' + report.actor + '号报的查杀。';
    const plan = last || view.pk ? '我怀疑' : risk(target) < 0.52 ? '我倾向投' : '我投';
    text += plan + target + '号。';
  }
  return text || '请核对此前发言。';
}

export function createTwelveCouncil(seed = 0, { wolves = 'mixed', omit } = {}) {
  if (!['mixed', 'original'].includes(wolves)) throw new Error('合成狼方只支持 mixed 或 original');
  const mixed = createTwelvePool(seed);
  const pack = wolves === 'original' ? createTwelveOpponent(seed) : mixed;
  return input => {
    if (!isTwelve(input.counts)) throw new Error('只支持十二人标准局');
    const { role, selfSeat: me, day, round, options, limits, alive, sheriffSeat } = input;
    const { actionType: type, targets } = options[0];
    const p = input.privateInfo;
    const info = { ...p, victim: role === 'WITCH' ? p.victim : null, teammates: isWolf(role) ? p.teammates : [],
      checks: p.checks.filter(c => maySeeCheck(input, c)),
      potions: role === 'WITCH' ? p.potions?.filter(x => x.day < day || x.day === day && input.phase === 'day' ||
        x.day === day && type === 'LAST_WORD') : undefined };
    const view = { ...input, privateInfo: info };
    if (isWolf(role)) {
      if (omit === 'noStrikeFollow' && type === 'WOLF_STRIKE' && round === 2) {
        info.proposals = [];
        info.proposal = null;
      }
      return pack(view);
    }
    if (omit === 'noLastWords') view.events = view.events.filter(e => !e.lastWord);
    if (['WITCH_SAVE', 'WITCH_SKIP_SAVE', 'SHERIFF_JOIN', 'SHERIFF_ORDER'].includes(type) ||
        day === 1 && ['GUARD_ACT', 'WITCH_POISON'].includes(type)) return mixed(view);
    const table = readTable(view);
    const risk = weigh(view, table, omit);
    const window = [day, round, type === 'DAY_VOTE' ? 'DAY_SPEAK' : type].join('/');
    const style = draw(seed, me, 'style', 0);
    const noise = s => -Math.log(-Math.log(draw(seed, me, window, s)));
    const pick = (pool, score, temperature = 1) => {
      let choice, best = -Infinity;
      for (const s of pool) {
        const value = score(s) + temperature * noise(s);
        if (value > best) { best = value; choice = s; }
      }
      return choice;
    };
    const submit = (actionType = type, data = {}, text = '按当前信息选择。') => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const fields = Object.fromEntries(Object.keys(limits).map(key => [key, text]));
      return { action: { actionType, actionData, ...fields } };
    };
    const claim = s => table.claims[s];
    const trust = s => -5 * risk(s) + (claim(s) === 'SEER' ? 2.4 : 0) + (s === sheriffSeat ? 0.5 : 0);
    const unchecked = s => !info.checks.some(c => c.seat === s);
    const hostile = pool => pool.filter(s => s !== me && !info.checks.some(c => c.seat === s && !c.wolf));
    const choose = pool => {
      const support = omit === 'noRally' ? null : rally(view, table, risk);
      return pick(hostile(pool), s => 9 * risk(s) + (support
        ? (0.35 + style) * Math.min(3, support[s]) + (table.announced[me] === s ? 0.6 : 0) : 0),
      0.65 + 0.55 * style);
    };
    switch (type) {
      case 'SEER_CHECK': {
        const target = pick(targets.filter(unchecked), s =>
          3 * risk(s) * (1 - risk(s)) + 1.3 * risk(s) + (s === sheriffSeat ? 1 : 0) -
            (claim(s) === 'SEER' ? 4 : 0));
        return target ? submit(type, target) : submit('SEER_SKIP_CHECK');
      }
      case 'SHERIFF_VOTE': return submit(type, pick(targets, trust));
      case 'SHERIFF_BADGE': {
        const s = pick(targets, trust, 0.6);
        return submit(type, s && risk(s) < 0.48 ? s : { destroyBadge: true });
      }
      case 'GUARD_ACT': {
        const s = pick(targets, t => trust(t) + (t === me ? 0.6 : 0) +
          (claim(t) === 'SEER' ? 2.2 : claim(t) === 'WITCH' ? 1 : 0));
        return s ? submit(type, s) : submit('GUARD_PASS');
      }
      case 'HUNTER_SHOOT':
      case 'WITCH_POISON': {
        const poison = type === 'WITCH_POISON';
        const s = pick(hostile(targets).filter(t => t !== info.victim), risk, 0.065);
        const threshold = (poison && alive.length > 6 ? 0.58 : 0.38) + (style - 0.5) * 0.14;
        return s && risk(s) >= threshold ? submit(type, s) :
          submit(poison ? 'WITCH_SKIP_POISON' : 'HUNTER_PASS');
      }
      case 'DAY_VOTE': {
        const s = choose(targets);
        return s ? submit(type, s) : submit('DAY_VOTE_ABSTAIN');
      }
      case 'SHERIFF_SPEAK':
      case 'DAY_SPEAK':
      case 'LAST_WORD': {
        const campaign = type === 'SHERIFF_SPEAK';
        const withdraw = campaign && !view.sheriffPk && role !== 'SEER' && draw(seed, me, window, 20) < 0.62;
        const data = campaign && !view.sheriffPk ? { withdraw } : {};
        const target = campaign ? undefined : choose(view.pk ? view.pkSeats : alive);
        let text = speech(view, table, target, risk, omit);
        if (campaign) text += withdraw ? '我退水。' : '我想争警徽。';
        return submit(type, data, text);
      }
      default: throw new Error('未定义的合成窗口 ' + type);
    }
  };
}

// 第二组压力桌。席位分型不读取角色。偶尔依据公共前缀切割同伴，
// 只调整放逐票，保留狼方本来的发言、夜刀、自爆和警选。
// 同一张票只使用其他人已发出的表态，不能看到他们本轮将投的票。
function distance(view, seed, original) {
  const { selfSeat: me, privateInfo: info, alive, pk, pkSeats, sheriffSeat, day, round } = view;
  const voters = alive.filter(s => !pk || !pkSeats.includes(s));
  const allied = s => me === s || info.teammates.includes(s);
  const delta = voters.reduce((n, s) => n + (allied(s) ? 1 : -1) * ballotWeight(s, sheriffSeat), 0);
  if (delta > 0) return original;
  // 模拟本席按公开证据扮演平民，推断过程看不到任何狼方私有字段。
  const publicView = { ...view, role: 'VILLAGER', prior: [], privateInfo: { checks: [], teammates: [] } };
  const table = readTable(publicView);
  const risk = weigh(publicView, table);
  const support = rally(publicView, table, risk);
  const key = ['distance', day, round].join('/');
  let top, best = -Infinity;
  for (const s of view.options[0].targets) {
    if (s === me) continue;
    const value = risk(s) + 0.08 * Math.min(3, support[s]) + draw(seed, me, key, s) * 0.16;
    if (value > best) { best = value; top = s; }
  }
  if (!info.teammates.includes(top)) return original;
  const pressure = risk(top) - 0.45 + 0.12 * support[top];
  const line = table.announced[me] && table.announced[me] !== top ? -0.12 : 0;
  const chance = 0.1 + 0.48 * draw(seed, me, 'loyalty', 0) + 0.7 * pressure + line;
  if (draw(seed, me, key, 0) >= Math.min(0.95, chance)) return original;
  return { action: { actionType: 'DAY_VOTE', actionData: { targetSeat: top }, voteReason: '根据公开表态调整。' } };
}

export function createTwelvePressure(seed = 0, { seats = 6, distancing = true, omit } = {}) {
  if (!Number.isInteger(seats) || seats < 0 || seats > twelveSeats.length) throw new Error('采用席数超出范围');
  const council = createTwelveCouncil(seed, { omit });
  const mixed = createTwelvePool(seed);
  const selected = new Set(twelveSeats.toSorted((a, b) =>
    draw(seed, a, 'selection', 0) - draw(seed, b, 'selection', 0)).slice(0, seats));
  return view => {
    if (!isTwelve(view.counts)) throw new Error('只支持十二人标准局');
    if (!isWolf(view.role)) return selected.has(view.selfSeat) ? council(view) : mixed(view);
    const result = mixed(view);
    return distancing && view.options[0].actionType === 'DAY_VOTE' ? distance(view, seed, result) : result;
  };
}
