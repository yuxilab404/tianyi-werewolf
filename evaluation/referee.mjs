import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';

const counts = Object.freeze({ WOLF: 2, VILLAGER: 3, SEER: 1, HUNTER: 1, WITCH: 1 });
const seats = Array.from({ length: 8 }, (_, i) => i + 1);
const textLimit = 210;
const speechless = new Set(['HUNTER_SHOOT', 'HUNTER_PASS']);
const skipVote = 'DAY_VOTE_ABSTAIN';

// The opponent policies and the referee each have their own seeded random stream.
function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let n = Math.imul(state ^ state >>> 15, state | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  };
}

function choose(values, random) {
  return values[Math.floor(random() * values.length)];
}

function deal(selfSeat, role, random) {
  const deck = Object.entries(counts).flatMap(([name, count]) => Array(count).fill(name));
  deck.splice(deck.indexOf(role), 1);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return Object.fromEntries(seats.map(seat => [seat, seat === selfSeat ? role : deck.pop()]));
}

function option(actionType, targets = []) {
  return { actionType, targets };
}

function hasExactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

function validateAction(view, action) {
  const selected = view.options.find(item => item.actionType === action?.actionType);
  const reject = message => {
    throw new Error(`Illegal action at day ${view.day}, seat ${view.selfSeat}: ${message}`);
  };
  if (!selected) reject('actionType');
  const fields = Object.keys(view.limits);
  if (!hasExactKeys(action, ['actionType', 'actionData', ...fields])) reject('action fields');
  if (selected.targets.length) {
    if (!hasExactKeys(action.actionData, ['targetSeat'])
        || !selected.targets.includes(action.actionData.targetSeat)) reject('targetSeat');
  } else if (!hasExactKeys(action.actionData, [])) {
    reject('actionData must be empty');
  }
  for (const field of fields) {
    if (typeof action[field] !== 'string' || !action[field].trim() || [...action[field]].length > view.limits[field]) {
      reject(field);
    }
  }
}

function actionFor(view, type, target, text = '') {
  const action = { actionType: type, actionData: target == null ? {} : { targetSeat: target } };
  for (const field of Object.keys(view.limits)) action[field] = text;
  return action;
}

// 每段至多贡献一次本人仍可引用的怀疑，沿用原桌每段计数和本人跟票的权重。
// 听众只看到当前已公布的一段原文。合成裁判的事件追加后不再修改。
function createListener(mode) {
  if (mode === 'literal') {
    return event => Number(event.text.match(/我更怀疑(\d)号/u)?.[1]) || null;
  }
  if (mode !== 'table') throw new RangeError('unknown listener');
  const heard = new WeakMap();
  return event => {
    if (!heard.has(event)) {
      const { signals } = citationTable(readTable({ day: event.day, phase: 'day', round: event.round, counts, events: [event] }));
      const signal = signals.find(s => s.actor === event.seat && s.kind === 'suspect');
      heard.set(event, signal?.target ?? null);
    }
    return heard.get(event);
  };
}

// Every fictional opponent is called with only its own view. No access to the
// referee's roles, other seats' actions, or unresolved simultaneous votes.
function suspect(view, targets, random, listen) {
  const candidates = targets.filter(seat => seat !== view.selfSeat
    && !view.privateInfo.teammates.includes(seat));
  const knownWolves = view.privateInfo.checks.filter(check => check.wolf && candidates.includes(check.seat));
  if (knownWolves.length) return knownWolves.at(-1).seat;

  const pool = candidates.filter(seat => !view.privateInfo.checks.some(check => !check.wolf && check.seat === seat)
    && !view.events.some(event => event.type === 'reveal' && event.seat === seat));
  const eligible = pool.length ? pool : candidates.length ? candidates : targets;
  if (!eligible.length) return null;
  const recent = view.events.filter(event => event.type === 'speech' && event.day === view.day);
  const accusations = recent.map(listen).filter(seat => eligible.includes(seat));
  if (accusations.length && random() < 0.55) return choose(accusations, random);
  return choose(eligible, random);
}

function opponent(view, random, listen) {
  const { privateInfo, options, selfSeat } = view;
  const first = options[0];
  const submit = (type, target, text) => actionFor(view, type, target, text);
  switch (first.actionType) {
    case 'WOLF_KILL': {
      const enemies = first.targets.filter(seat => seat !== selfSeat && !privateInfo.teammates.includes(seat));
      if (enemies.includes(privateInfo.proposal) && random() < 0.7) {
        return submit('WOLF_KILL', privateInfo.proposal, '同意这个刀口。');
      }
      return submit('WOLF_KILL', suspect(view, enemies.length ? enemies : first.targets, random, listen), '建议这一刀。');
    }
    case 'WITCH_SAVE':
      if (random() < 0.93) return submit('WITCH_SAVE', first.targets[0], '使用解药。');
      return submit('WITCH_SKIP_SAVE', null, '保留解药。');
    case 'WITCH_SKIP_SAVE':
      return submit('WITCH_SKIP_SAVE', null, '不救。');
    case 'WITCH_POISON':
      if (random() < (view.day === 1 ? 0.18 : 0.65)) {
        return submit('WITCH_POISON', suspect(view, first.targets, random, listen), '选择使用毒药。');
      }
      return submit('WITCH_SKIP_POISON', null, '暂且保留毒药。');
    case 'SEER_CHECK': {
      const unchecked = first.targets.filter(seat => !privateInfo.checks.some(check => check.seat === seat));
      return submit('SEER_CHECK', choose(unchecked.length ? unchecked : first.targets, random), '选择查验。');
    }
    case 'HUNTER_SHOOT':
      if (random() < 0.85) return submit('HUNTER_SHOOT', suspect(view, first.targets, random, listen));
      return submit('HUNTER_PASS');
    case 'DAY_SPEAK':
    case 'LAST_WORD': {
      const target = suspect(view, view.alive, random, listen);
      const lastCheck = privateInfo.checks.at(-1);
      if (view.role === 'SEER' && lastCheck && (lastCheck.wolf || first.actionType === 'LAST_WORD')) {
        const identity = lastCheck.wolf ? '狼人' : '好人';
        return submit(first.actionType, null, `我是预言家。我验了${lastCheck.seat}号，是${identity}。请大家结合发言判断。`);
      }
      const text = target == null ? '请大家回看发言和票型。' : `我更怀疑${target}号。想结合发言和票型再判断。`;
      return submit(first.actionType, null, text);
    }
    case 'DAY_VOTE':
      if (random() < 0.08) return submit(skipVote, null, '暂时无法认定。');
      return submit('DAY_VOTE', suspect(view, first.targets, random, listen), '根据发言和现有判断投票。');
    default:
      throw new Error(`Unknown opponent action: ${first.actionType}`);
  }
}

export const demo = Object.freeze({ seed: 127, selfSeat: 3, role: 'SEER' });

// 策略评测只读取本席决策窗口，任务回放还需要发牌时的身份确认。
export function* play(options) {
  const game = playWithOpening(options);
  game.next();
  return yield* game;
}

export function* playWithOpening({ seed = demo.seed, selfSeat = demo.selfSeat, role = demo.role, listener = 'literal' } = {}) {
  if (!Number.isSafeInteger(seed)) throw new TypeError('seed must be an integer');
  if (!seats.includes(selfSeat)) throw new RangeError('selfSeat must be a seat from 1 to 8');
  if (typeof role !== 'string' || !Object.hasOwn(counts, role)) throw new RangeError('unknown role');

  const listen = createListener(listener);
  const random = randomStream(seed);
  const roles = deal(selfSeat, role, random);
  const wolves = seats.filter(seat => roles[seat] === 'WOLF');
  const teammates = seat => wolves.includes(seat) ? wolves.filter(wolf => wolf !== seat) : [];
  // 在夜间行动之前交付。首夜可能直接分出胜负，本席没有任何局内行动。
  yield { selfSeat, role, counts, privateInfo: { teammates: teammates(selfSeat) } };
  const witch = seats.find(seat => roles[seat] === 'WITCH');
  const hunter = seats.find(seat => roles[seat] === 'HUNTER');
  const seer = seats.find(seat => roles[seat] === 'SEER');
  const randomForSeat = Object.fromEntries(seats.map(seat => [seat, randomStream(seed ^ Math.imul(seat, 0x9E3779B9))]));
  const alive = new Set(seats);
  const events = [];
  const actions = [];
  const checks = [];
  let antidote = true;
  let poison = true;
  let day = 1;
  let winner = null;

  function* request(seat, options, { phase, round = 1, pk = false, lastWordNight = false,
    victim = null, proposal = null }) {
    const limits = speechless.has(options[0].actionType) ? {}
      : options[0].actionType === 'DAY_VOTE' ? { voteReason: textLimit } : { speech: textLimit };
    const view = {
      day, selfSeat: seat, role: roles[seat], alive: [...alive], counts,
      events, privateInfo: {
        teammates: teammates(seat),
        checks: seat === seer ? checks : [],
        victim, proposal,
      },
      options, limits, prior: [], phase, round, pk, lastWordNight,
    };
    // Never let a caller mutate the history or the authoritative options used
    // for validation while the generator is suspended.
    const reply = seat === selfSeat ? yield structuredClone(view) : opponent(view, randomForSeat[seat], listen);
    validateAction(view, reply);
    const action = structuredClone(reply);
    actions.push({ day, phase, round, pk, lastWordNight, seat, action });
    return action;
  }

  function recordDeath(seat, phase, cause) {
    alive.delete(seat);
    // Knife and poison attribution is private. A hunter's shot is public.
    const publicCause = phase === 'night' && cause !== 'shot' ? 'night' : cause;
    events.push({ type: 'death', day, seat, phase, cause: publicCause });
    if (!wolves.some(wolf => alive.has(wolf))) winner = 'GOOD';
    else if (![...alive].some(s => roles[s] === 'VILLAGER')
      || ![...alive].some(s => ['SEER', 'WITCH', 'HUNTER'].includes(roles[s]))) winner = 'WOLF';
  }

  function* wolfKill() {
    const livingWolves = wolves.filter(seat => alive.has(seat));
    const lastProposal = new Map();
    for (let round = 1; round <= 3; round++) {
      for (const seat of livingWolves) {
        const other = livingWolves.find(wolf => wolf !== seat);
        const action = yield* request(seat, [option('WOLF_KILL', [...alive])], {
          phase: 'night', round, proposal: lastProposal.get(other) ?? null,
        });
        lastProposal.set(seat, action.actionData.targetSeat);
      }
      const proposals = [...lastProposal.values()];
      if (new Set(proposals).size === 1 || round === 3) return choose(proposals, random);
    }
  }

  function* lastWord(seat, { phase, round = 1, pk = false, lastWordNight = false }) {
    const action = yield* request(seat, [option('LAST_WORD')], { phase, round, pk, lastWordNight });
    events.push({ type: 'speech', day, seat, text: action.speech, round, lastWord: true });
  }

  function* hunterSkill({ phase, round = 1, pk = false }) {
    events.push({ type: 'reveal', day, seat: hunter, role: 'HUNTER' });
    const action = yield* request(hunter, [option('HUNTER_SHOOT', [...alive]), option('HUNTER_PASS')], {
      phase, round, pk,
    });
    return action.actionType === 'HUNTER_SHOOT' ? action.actionData.targetSeat : null;
  }

  function* night() {
    const victim = yield* wolfKill();
    let saved = false;
    let poisoned = null;
    if (alive.has(witch)) {
      if (antidote) {
        const options = [option('WITCH_SKIP_SAVE')];
        if (victim !== witch || day === 1) options.unshift(option('WITCH_SAVE', [victim]));
        const action = yield* request(witch, options, { phase: 'night', victim });
        if (action.actionType === 'WITCH_SAVE') {
          saved = true;
          antidote = false;
        }
      }
      if (!saved && poison) {
        const action = yield* request(witch, [
          option('WITCH_POISON', [...alive].filter(seat => seat !== witch)), option('WITCH_SKIP_POISON'),
        ], { phase: 'night', victim: antidote ? victim : null });
        if (action.actionType === 'WITCH_POISON') {
          poisoned = action.actionData.targetSeat;
          poison = false;
        }
      }
    }
    if (alive.has(seer)) {
      const action = yield* request(seer, [
        option('SEER_CHECK', [...alive].filter(seat => seat !== seer)), option('SEER_SKIP_CHECK'),
      ], { phase: 'night' });
      if (action.actionType === 'SEER_CHECK') {
        const seat = action.actionData.targetSeat;
        checks.push({ day, seat, wolf: roles[seat] === 'WOLF' });
      }
    }

    const deaths = [];
    if (!saved) {
      recordDeath(victim, 'night', 'wolf');
      deaths.push(victim);
    }
    if (!winner && poisoned !== null && alive.has(poisoned)) {
      recordDeath(poisoned, 'night', 'poison');
      deaths.push(poisoned);
    }
    if (winner) return deaths;

    // Being hit by poison suppresses the hunter's skill, even when the same
    // seat was targeted by the wolves.
    let shot = null;
    const askedHunter = !saved && victim === hunter && poisoned !== hunter;
    if (askedHunter) {
      shot = yield* hunterSkill({ phase: 'day' });
      if (shot !== null) recordDeath(shot, 'night', 'shot');
    }
    if (winner) return shot === null ? deaths : [...deaths, shot];
    if (day === 1) {
      const speakers = [...deaths].sort((a, b) => {
        if (askedHunter && a === hunter) return -1;
        if (askedHunter && b === hunter) return 1;
        return a - b;
      });
      for (const seat of speakers) yield* lastWord(seat, { phase: 'day', lastWordNight: true });
      if (shot !== null) yield* lastWord(shot, { phase: 'day', lastWordNight: true });
    }
    return shot === null ? deaths : [...deaths, shot];
  }

  function* speeches(speakers, round, pk) {
    for (const seat of speakers) {
      const action = yield* request(seat, [option('DAY_SPEAK')], { phase: 'day', round, pk });
      events.push({ type: 'speech', day, seat, text: action.speech, round, lastWord: false });
    }
  }

  function* ballots(voters, targets, round, pk) {
    const votes = [];
    for (const seat of voters) {
      const action = yield* request(seat, [option('DAY_VOTE', targets), option(skipVote)], {
        phase: 'day', round, pk,
      });
      const target = action.actionData.targetSeat ?? null;
      votes.push({ type: 'vote', day, seat, target, round });
    }
    // Simultaneous voting: no seat sees another vote from its current round.
    events.push(...votes);
    const tallies = new Map();
    for (const { target } of votes) {
      if (target !== null) tallies.set(target, (tallies.get(target) ?? 0) + 1);
    }
    const max = Math.max(0, ...tallies.values());
    return targets.filter(seat => tallies.get(seat) === max);
  }

  function* daytime(nightDeaths) {
    const participants = [...alive];
    const firstSpeaker = nightDeaths.length
      ? participants.find(seat => seat > Math.min(...nightDeaths)) ?? participants[0]
      : choose(participants, random);
    const start = participants.indexOf(firstSpeaker);
    const speakers = [...participants.slice(start), ...participants.slice(0, start)];
    yield* speeches(speakers, 1, false);
    let tied = yield* ballots(participants, participants, 1, false);
    let round = 1;
    if (tied.length > 1 && tied.length < participants.length) {
      round = 2;
      yield* speeches(tied, round, true);
      const voters = participants.filter(seat => !tied.includes(seat));
      tied = yield* ballots(voters, tied, round, true);
    }
    if (tied.length !== 1) return;
    const exiled = tied[0];
    const pk = round === 2;
    recordDeath(exiled, 'day', 'exile');
    if (winner) return;
    if (exiled === hunter) {
      const shot = yield* hunterSkill({ phase: 'day', round, pk });
      if (shot !== null) {
        recordDeath(shot, 'day', 'shot');
        if (winner) return;
        yield* lastWord(exiled, { phase: 'day', round, pk });
        yield* lastWord(shot, { phase: 'day', round, pk });
        return;
      }
    }
    yield* lastWord(exiled, { phase: 'day', round, pk });
  }

  while (true) {
    const nightDeaths = yield* night();
    if (winner) break;
    yield* daytime(nightDeaths);
    if (winner) break;
    day++;
  }
  return { winner, roles, events, days: day, selfSeat, alive: [...alive], actions };
}
