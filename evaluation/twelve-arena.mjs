import { isWolf, standardTwelve as counts, twelveSeats as seats } from '../core/board.mjs';
import { resolveBallot, resolveSheriffBallot } from '../core/consequences.mjs';
import { decide } from '../core/engine.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';

// 合成单席裁判，直接请求核心的 view，不测试适配器、超时、未投或赛后。
// 发牌与受测席无关。同一 seed 可轮换 12 席或改用另一 decider，behaviorSeed 单独控制对手和破平。
const validSeed = n => Number.isInteger(n) && n >= 0 && n < 2 ** 32;

export function dealTwelve(seed) {
  if (!validSeed(seed)) throw new Error('发牌需要无符号 32 位种子');
  const deck = Object.entries(counts).flatMap(([role, count]) => Array(count).fill(role));
  for (let i = deck.length - 1; i > 0; i--) {
    // 与八人裁判相同的伪随机序列，洗牌完成后不再推进。
    seed = (seed + 0x6D2B79F5) >>> 0;
    let n = Math.imul(seed ^ seed >>> 15, seed | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    const j = Math.floor(((n ^ n >>> 14) >>> 0) * (i + 1) / 2 ** 32);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return Object.fromEntries(seats.map(s => [s, deck[s - 1]]));
}

function option(actionType, targets = [], extra = {}) {
  const properties = { ...extra };
  if (targets.length) properties.targetSeat = { type: 'integer', enum: targets };
  const optional = actionType === 'SHERIFF_VOTE' || actionType === 'SHERIFF_BADGE';
  const actionDataSchema = { type: 'object', additionalProperties: false, properties,
    required: optional ? [] : Object.keys(properties) };
  return { actionType, targets, actionDataSchema };
}

function limitsFor(type) {
  if (type.startsWith('HUNTER_') || ['SHERIFF_JOIN', 'SHERIFF_ORDER', 'SHERIFF_BADGE'].includes(type)) return {};
  return type.endsWith('_VOTE') ? { voteReason: 210 } : { speech: 210 };
}

const record = obj => obj !== null && typeof obj === 'object' && Object.getPrototypeOf(obj) === Object.prototype;

// 只校验本裁判能生成的动作子集。测试另外用接入层契约核对，避免离线层反向引用适配器。
function legal({ options, limits }, action) {
  const choice = options.find(o => o.actionType === action?.actionType);
  if (!choice || !record(action) || !record(action.actionData) ||
      Object.keys(action).length !== 2 + Object.keys(limits).length) return false;
  const data = action.actionData;
  const { properties, required } = choice.actionDataSchema;
  if (choice.actionType === 'SHERIFF_BADGE') {
    // 未给目标按撕徽处理。显式同时要求传、撕或拒绝撕徽却无目标均无定义。
    if (Object.hasOwn(data, 'targetSeat') ? data.destroyBadge === true : data.destroyBadge === false) return false;
  }
  return required.every(k => Object.hasOwn(data, k)) &&
    Object.entries(data).every(([k, x]) => Object.hasOwn(properties, k) &&
      (properties[k].type === 'boolean' ? typeof x === 'boolean' : properties[k].enum.includes(x))) &&
    Object.entries(limits).every(([k, max]) =>
      typeof action[k] === 'string' && action[k].trim() && [...action[k]].length <= max);
}

function checkDeck(roles) {
  if (!record(roles) || Object.keys(roles).length !== seats.length ||
      !seats.every(s => Object.hasOwn(roles, s) && typeof roles[s] === 'string' && Object.hasOwn(counts, roles[s])) ||
      !Object.entries(counts).every(([role, n]) => seats.filter(s => roles[s] === role).length === n)) {
    throw new Error('需要完整的十二人标准牌组');
  }
}

// decider 与每次 opponentFactory() 返回的函数都只收本席视图，返回 { action, audit? }。
// 角色表、全部行动和最终刀口仅在结束后返回供核算，事件表则全程只追加公开信息。
export function runTwelveArena({
  seed = 1, behaviorSeed = 0, roles: supplied, selfSeat = 1, decider = decide,
  opponentFactory = () => createTwelveOpponent(behaviorSeed),
  campaignExplosions = false, randomCampaignStart = false,
} = {}) {
  if (![seed, behaviorSeed].every(validSeed) ||
      !seats.includes(selfSeat) || typeof decider !== 'function' || typeof opponentFactory !== 'function') {
    throw new Error('需要合法受测席、策略和无符号 32 位种子');
  }
  if (typeof campaignExplosions !== 'boolean' || typeof randomCampaignStart !== 'boolean') {
    throw new Error('竞选自爆和警上首位抽取开关需为布尔值');
  }
  const roles = supplied === undefined ? dealTwelve(seed) : structuredClone(supplied);
  checkDeck(roles);
  const wolves = seats.filter(s => isWolf(roles[s]));
  const player = seats.map(s => s === selfSeat ? decider : opponentFactory());
  if (!player.every(fn => typeof fn === 'function')) throw new Error('每席需要一个决策函数');
  const histories = seats.map(() => []);
  const events = [], actions = [], strikes = [], guards = [], potions = [], checks = [];
  let alive = [...seats], day = 0, sheriffSeat, winner = null, gap = null, quiet = 0;
  const living = role => alive.find(s => roles[s] === role);
  const emit = event => events.push({ day, ...event });

  function request(seat, options, context = {}, skill = {}) {
    const role = roles[seat];
    const limits = limitsFor(options[0].actionType);
    const privateInfo = {
      teammates: isWolf(role) ? wolves.filter(s => s !== seat) : [],
      checks: role === 'SEER' ? checks : [], victim: null, proposal: null,
      ...(role === 'GUARD' && { guards }),
      ...(role === 'WITCH' && { potions }), ...skill,
    };
    const view = {
      day, selfSeat: seat, role, alive, counts, events, publicHunter: true, sheriffSeat,
      phase: 'day', round: 1, pk: false, pkSeats: [], sheriffPk: false, lastWordNight: false,
      options, limits, privateInfo, prior: histories[seat - 1], ...context,
    };
    // 同一轮的其他选择、别席的审计、未公布的夜死都不进入视图。校验保留原始契约。
    const choose = player[seat - 1];
    const result = choose(structuredClone(view));
    const { action, audit } = structuredClone({ action: result?.action, audit: result?.audit });
    if (!legal(view, action) || audit?.phaseConflict) {
      throw new Error('第' + day + '天 ' + seat + '号行动无效或阶段冲突 ' + options[0].actionType);
    }
    const { phase, round, pk, sheriffPk } = view;
    histories[seat - 1].push({ day, round, action, audit });
    actions.push({ seat, day, phase, round, pk, sheriffPk, action });
    return action;
  }

  // 裁判的破平与平安夜起点各用独立日次键，改票后不会因前面多走一轮而挪用随机数。
  function draw(pool, stream) {
    let n = behaviorSeed ^ Math.imul(2 * day + stream, 0x9E3779B9);
    n = Math.imul(n ^ n >>> 16, 0x7feb352d);
    n = Math.imul(n ^ n >>> 15, 0x846ca68b);
    return pool[Math.floor(((n ^ n >>> 16) >>> 0) * pool.length / 2 ** 32)];
  }

  function strike() {
    const pack = wolves.filter(s => alive.includes(s));
    const propose = (seat, skill, round) => ({
      seat, target: request(seat, [option('WOLF_STRIKE', alive)], { phase: 'night', round }, skill).actionData.targetSeat,
    });
    const first = pack.map(s => propose(s, { proposals: [] }, 1));
    if (first.every(p => p.target === first[0].target)) return first[0].target;
    // 本实验首轮不一致就再协商一次，次轮按最高票定刀，同票等概率破平。
    const second = first.map(({ seat, target }) => {
      const proposals = first.filter(p => p.seat !== seat);
      return propose(seat, { proposals, proposal: proposals.at(-1).target, selfProposal: target }, 2);
    });
    const totals = alive.map(s => second.filter(p => p.target === s).length);
    const top = Math.max(...totals);
    return draw(alive.filter((s, i) => totals[i] === top), 0);
  }

  function medicate(knife) {
    const witch = living('WITCH');
    if (!witch) return;
    const antidote = !potions.some(p => p.kind === 'save');
    const choose = options => request(witch, options, { phase: 'night' },
      antidote ? { victim: knife } : { attackReported: true }).actionData.targetSeat;
    if (antidote) {
      const options = [option('WITCH_SKIP_SAVE')];
      if (day === 1 || knife !== witch) options.unshift(option('WITCH_SAVE', [knife]));
      if (choose(options)) return { day, seat: knife, kind: 'save' };
    }
    if (!potions.some(p => p.kind === 'poison')) {
      const seat = choose([option('WITCH_POISON', alive), option('WITCH_SKIP_POISON')]);
      if (seat) return { day, seat, kind: 'poison' };
    }
  }

  function night() {
    const guard = living('GUARD');
    let protectedSeat = null;
    if (guard) {
      const pool = alive.filter(s => s !== guards.at(-1)?.seat);
      const result = request(guard, [option('GUARD_ACT', pool), option('GUARD_PASS')], { phase: 'night' });
      protectedSeat = result.actionData.targetSeat ?? null;
      guards.push({ day, seat: protectedSeat });
    }
    const knife = strike();
    strikes.push(knife);
    const potion = medicate(knife);
    if (potion) potions.push(potion);
    const seer = living('SEER');
    if (seer) {
      const options = [option('SEER_CHECK', alive.filter(s => s !== seer)), option('SEER_SKIP_CHECK')];
      const { targetSeat: seat } = request(seer, options, { phase: 'night' }).actionData;
      if (seat) checks.push({ day, seat, wolf: isWolf(roles[seat]) });
    }
    const hit = (protectedSeat === knife) === (potion?.kind === 'save');
    return { hit: hit ? knife : null, poison: potion?.kind === 'poison' ? potion.seat : null };
  }

  // 先收齐全部选票，才向后续窗口公开席位和目标。私有投票理由不入事件表。
  function ballots(voters, targets, context, sheriff) {
    const options = sheriff ? [option('SHERIFF_VOTE', targets)] :
      [option('DAY_VOTE', targets), option('DAY_VOTE_ABSTAIN')];
    const rows = voters.map(seat => {
      const { targetSeat } = request(seat, options, context).actionData;
      return { type: sheriff ? 'sheriffVote' : 'vote', seat, target: targetSeat ?? null, round: context.round };
    });
    rows.forEach(emit);
    return Object.fromEntries(rows.map(b => [b.seat, b.target]));
  }

  function election({ hit, poison }) {
    // 仅供裁判判断发动资格和目标是否有效。即使平安也传空数组，区别于死讯已公布的白天。
    const hidden = [hit, poison].filter(Boolean);
    const signup = [option('SHERIFF_JOIN'), option('SHERIFF_DECLINE')];
    const sheriffEntrants = alive.filter(s => request(s, signup).actionType === 'SHERIFF_JOIN');
    const voters = alive.filter(s => !sheriffEntrants.includes(s));
    for (const seat of sheriffEntrants) emit({ type: 'sheriffJoin', seat });
    let targets = sheriffEntrants;
    for (const round of [1, 2]) {
      const sheriffPk = round === 2;
      const context = { sheriffEntrants, sheriffCandidates: targets, round, sheriffPk };
      if (targets.length > 1 && voters.length) {
        // 抽首位独立开关，避免把发言顺序变化归因于开窗。警上 PK 顺序未核定，沿用并列席序。
        const start = randomCampaignStart && !sheriffPk ? targets.indexOf(draw(targets, -1)) : 0;
        const order = [...targets.slice(start), ...targets.slice(0, start)];
        if (!discussion(order, context, hidden)) return sheriffSeat === null;
        targets = context.sheriffCandidates;
      }
      const votes = targets.length > 1 && voters.length ? ballots(voters, targets, context, true) : {};
      const result = resolveSheriffBallot({ alive, sheriffEntrants, targets, ballots: votes, pk: sheriffPk });
      if (result.kind === 'pk') {
        targets = result.leaders;
        emit({ type: 'sheriffRunoff', seats: targets, sheriff: true, round: 2 });
      } else {
        sheriffSeat = result.sheriffSeat;
        if (sheriffSeat === undefined) throw new Error('警选未完成');
        emit({ type: 'sheriffResult', seat: sheriffSeat });
        return;
      }
    }
  }

  function remove(seat) {
    if (!alive.includes(seat)) throw new Error('重复出局');
    alive = alive.filter(s => s !== seat);
    if (winner) return;
    if (!alive.some(s => isWolf(roles[s]))) winner = 'GOOD';
    else if (!living('VILLAGER') || !alive.some(s => !isWolf(roles[s]) && roles[s] !== 'VILLAGER')) winner = 'WOLF';
  }

  function aftermath(dead, { dawn = false, round = 1, poison = null, blast = false, campaignDeaths } = {}) {
    if (winner || gap || !dead.length) return;
    const hunter = dead.find(s => roles[s] === 'HUNTER' && s !== poison);
    if (hunter) {
      emit({ type: 'reveal', seat: hunter, role: 'HUNTER' });
      // 竞选期被带猎人的任务可仍显示全活。存在未公布夜死时不靠删减枪口泄露死讯。
      if (campaignDeaths?.length) {
        gap = '警上自爆带猎人且存在未公布的夜死，枪口和重复死亡处理未核实';
        return;
      }
      const context = campaignDeaths !== undefined ? { round: 1, reportedAlive: seats } : { round };
      const gun = request(hunter, [option('HUNTER_SHOOT', alive), option('HUNTER_PASS')], context);
      const target = gun.actionData.targetSeat ?? null;
      emit({ type: 'hunterResult', seat: hunter, target, outcome: target ? 'shot' : 'pass' });
      if (target) {
        remove(target);
        emit({ type: 'death', seat: target, phase: 'day', cause: 'shot' });
        dead.push(target);
        if (winner) return;
      }
    }
    if (!blast && (!dawn || day === 1)) {
      const phase = dawn ? 'night' : 'day';
      const speakers = hunter ? [hunter, ...dead.filter(s => s !== hunter)] : dead;
      for (const seat of speakers) {
        const reply = request(seat, [option('LAST_WORD')], { phase, round, lastWordNight: dawn });
        emit({ type: 'speech', seat, phase, text: reply.speech, lastWord: true, round: 1 });
      }
    }
    if (dead.includes(sheriffSeat)) {
      const badge = option('SHERIFF_BADGE', alive, { destroyBadge: { type: 'boolean' } });
      const { targetSeat: target = null } = request(sheriffSeat, [badge], { day: null, phase: null }).actionData;
      emit({ type: 'sheriffBadge', seat: sheriffSeat, target });
      sheriffSeat = target;
    }
  }

  function dawn({ hit, poison }, previousDayDeath, swallowed) {
    // 先按刀、毒次序确定胜负，再按席号公布同批死者，不让先后顺序泄露刀口。
    // 刀已判胜则毒药不再结算。未判胜且刀毒同中猎人时，仍由原毒口禁枪。
    if (hit) remove(hit);
    const poisoned = !winner && poison && poison !== hit ? poison : null;
    if (poisoned) remove(poisoned);
    const dead = seats.filter(s => s === hit || s === poisoned);
    for (const seat of dead) emit({ type: 'death', phase: 'night', cause: 'night', seat });
    if (!dead.length) emit({ type: 'peacefulNight' });
    quiet = day === 1 || previousDayDeath || dead.length ? 0 : quiet + 1;
    if (quiet === 3) winner = 'DRAW';
    aftermath(dead, { dawn: true, poison, blast: swallowed });
    return dead;
  }

  function orderFor(dead) {
    let start, pool = alive;
    if (sheriffSeat) {
      const choice = option('SHERIFF_ORDER', [], { direction: { type: 'string', enum: ['LEFT', 'RIGHT'] } });
      const { direction } = request(sheriffSeat, [choice]).actionData;
      emit({ type: 'sheriffOrder', seat: sheriffSeat, direction });
      if (direction === 'RIGHT') pool = alive.toReversed();
      start = pool.indexOf(sheriffSeat) + 1;
    } else {
      start = dead.length ? pool.findIndex(s => s > Math.min(...dead)) : pool.indexOf(draw(pool, 1));
      if (start < 0) start = 0;
    }
    return [...pool.slice(start), ...pool.slice(0, start)];
  }

  function explode(seat, target, round, campaignDeaths) {
    emit({ type: 'reveal', seat, role: 'WHITE_WOLF_KING' });
    remove(seat);
    const finalWolf = winner === 'GOOD';
    remove(target);
    if (finalWolf && (!living('VILLAGER') || alive.every(s => roles[s] === 'VILLAGER'))) {
      gap = '末狼自爆同时屠边，胜负顺序未核实';
      winner = null;
    }
    emit({ type: 'death', seat, phase: 'day', cause: 'selfDestruct' });
    emit({ type: 'death', seat: target, phase: 'day', cause: 'explode' });
    aftermath([seat, target], { round, blast: true, campaignDeaths });
    if (campaignDeaths !== undefined) {
      // 竞选中有效自爆已经吞徽。被带猎人的即时任务还没有这条公开结果。
      sheriffSeat = null;
      emit({ type: 'sheriffResult', seat: null, reason: 'EXPLODE_SWALLOWED' });
    }
  }

  function discussion(order, context, hidden) {
    const { round, pk, sheriffPk } = context;
    const sheriff = hidden !== undefined;
    // 竞选仍按全员在场显示。首夜已死亡的王不能爆，目标菜单不能提前剔除夜死席。
    const seatOfKing = living('WHITE_WOLF_KING');
    const king = sheriff && (!campaignExplosions || hidden.includes(seatOfKing)) ? undefined : seatOfKing;
    const choice = option('WOLF_KING_EXPLODE', alive.filter(s => s !== king));
    const talk = sheriff ? option('SHERIFF_SPEAK', [], sheriffPk ? {} : { withdraw: { type: 'boolean' } })
      : option('DAY_SPEAK');
    function interrupt(progress) {
      const windowKey = (sheriff ? 'sheriff-' : 'day-') + progress;
      const reply = request(king, [option('WOLF_KING_PASS'), choice], { ...context, windowKey });
      return attempt(reply, false);
    }
    function attempt(reply, merged) {
      if (reply.actionType !== 'WOLF_KING_EXPLODE') return false;
      const target = reply.actionData.targetSeat;
      if (hidden?.includes(target)) {
        if (!merged) return false;
        // 自爆无效，不能把自爆理由当作发言。尚无合并窗口如何补发言的证据。
        gap = '警上合并窗口自爆目标已夜死，后续发言未核实';
        return true;
      }
      explode(king, target, round, hidden);
      return true;
    }
    for (const [i, seat] of order.entries()) {
      if (king && king !== seat && interrupt(i)) return false;
      const speaking = { day, round, channel: 'day', order, spoken: order.slice(0, i), pending: order.slice(i),
        source: 'board', complete: true };
      const reply = request(seat, seat === king ? [talk, choice] : [talk],
        sheriff || pk ? context : { ...context, speaking });
      if (attempt(reply, true)) return false;
      emit({ type: 'speech', seat, round, text: reply.speech, sheriff, lastWord: false });
      if (reply.actionData.withdraw) {
        emit({ type: 'sheriffWithdraw', seat });
        context.sheriffCandidates = context.sheriffCandidates.filter(s => s !== seat);
      }
    }
    // 末席发言公开后、投票前还有一次判断。王已在末位合并窗口选择时不再补问。
    if (king && king !== order.at(-1) && interrupt(order.length)) return false;
    return true;
  }

  function daytime(dead) {
    let targets = alive, voters = alive;
    for (const round of [1, 2]) {
      const pk = round === 2;
      const context = { round, pk, pkSeats: pk ? targets : [] };
      if (!discussion(pk ? targets : orderFor(dead), context)) return;
      const votes = ballots(voters, targets, context, false);
      const result = resolveBallot({ counts, alive, sheriffSeat, ballots: votes, targets, pk });
      if (result.kind === 'pk') {
        targets = result.leaders;
        voters = result.nextVoters;
        emit({ type: 'exileRunoff', seats: targets, round: 2 });
      } else if (result.kind === 'exile') {
        const seat = result.exile;
        remove(seat);
        emit({ type: 'death', seat, phase: 'day', cause: 'exile', ...(pk && { pk }) });
        aftermath([seat], { round });
        return;
      } else {
        if (result.kind === 'pending') throw new Error('放逐未完成');
        emit({ type: 'noExile', reason: result.kind === 'noVotes' ? 'noVotes' : 'tie' });
        return;
      }
    }
  }

  let previousDayDeath = false;
  while (!winner && !gap) {
    day++;
    const pending = night();
    const swallowed = day === 1 && election(pending);
    if (winner || gap) break;
    const dead = dawn(pending, previousDayDeath, swallowed);
    if (winner) break;
    if (swallowed) {
      previousDayDeath = true;
      continue;
    }
    const before = alive.length;
    daytime(dead);
    previousDayDeath = alive.length !== before;
  }
  return { winner, gap, days: day, selfSeat, roles, alive, events, actions, strikes };
}
