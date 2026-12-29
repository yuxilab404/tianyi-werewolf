// 八人局的 28 种双狼组合。身份配置、公开身份和行动阶段的合法性由世界枚举器判断。
import { eightSeats as seats, standardEight } from './board.mjs';
import { isPublic, readableSpeech, speechPlaceholder } from './visibility.mjs';

const pairs = seats.flatMap(a => seats.slice(a).map(b => [a, b]));
export const pairKeys = Object.freeze(pairs.map(([a, b]) => [a, b].join(',')));
const labels = ['VILLAGER', 'SEER', 'WITCH', 'HUNTER', 'WOLF', 'good', 'wolf', 'save', 'poison',
  'suspect', 'trust', 'vote', 'lean', 'conditional', 'reported', 'denied', 'withdraw'];
const board = { players: seats.length, wolves: standardEight.WOLF, villagers: standardEight.VILLAGER };
const plain = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const positiveDay = x => Number.isSafeInteger(x) && x >= 1;
const sets = n => Array.from({ length: n }, () => new Set());
const radix = seats.length + 1;
const link = (a, b) => radix * a + b;
const count = (items, matches) => items.reduce((n, x) => n + Number(matches(x)), 0);

function check(ok) {
  if (!ok) throw new Error('INVALID_PAIR_INPUT');
}

function windows(input) {
  check(plain(input) && positiveDay(input.day) && Array.isArray(input.history ?? []));
  const earlier = (input.history ?? []).filter(d => {
    check(plain(d) && positiveDay(d.day));
    return d.day < input.day;
  }).sort((a, b) => a.day - b.day);
  let prev;
  return [...earlier, input].map(row => {
    const { day, speeches } = row;
    check((row.players === undefined || row.players === seats.length) &&
      (row.boardSize === undefined || row.boardSize === seats.length));
    check(Array.isArray(speeches) && Array.isArray(row.alive) && row.alive.length > 0);
    const live = new Set(row.alive);
    check(live.size === row.alive.length && (!prev || prev.day < day));
    for (const s of live) check(seats.includes(s) && (!prev || prev.live.has(s)));
    const votes = new Map();
    if (row !== input && row.actual !== undefined) {
      check(plain(row.actual));
      for (const [actor, target] of Object.entries(row.actual)) {
        const a = Number(actor);
        check(String(a) === actor && live.has(a));
        if (target === null) continue;
        check(live.has(target));
        votes.set(a, target);
      }
    }
    prev = { day, speeches, live, votes };
    return prev;
  });
}

// 同一日、同一方向的相同语义记一次。跨日统计保留曾经提出的声明和对象。
function speechFeatures(row, classify, claims, ever, put) {
  const marks = sets(labels.length);
  const length = new Map();
  for (const s of row.speeches) {
    check(plain(s));
    if (!isPublic(s) || s.afterVote || s.lastWord || s.day !== undefined && s.day !== row.day ||
        s.type !== undefined && s.type !== 'speech' || s.round !== undefined && s.round !== 1) continue;
    const { seat, text } = s;
    check(row.live.has(seat) && typeof text === 'string');
    if (!readableSpeech(text) || speechPlaceholder(text)) continue;
    length.set(seat, (length.get(seat) ?? 0) + Array.from(text).length);
    const hits = classify({ seat, text, lastWord: false });
    check(Array.isArray(hits));
    for (const hit of hits) {
      check(plain(hit) && !hit.conflict && !hit.withheld);
      const k = labels.indexOf(hit.kind);
      check(k >= 0 && (k < 5 ? hit.target === 0 : seats.includes(hit.target)));
      if (k < 5) claims[k].add(seat);
      else {
        const e = link(seat, hit.target);
        marks[k].add(e);
        ever[k].add(e);
      }
    }
  }
  put.seat('surface.length', s => Math.log1p((length.get(s) ?? 0) / 100));
  put.seat('surface.short', s => length.get(s) < 80);
  put.seat('surface.long', s => length.get(s) >= 230);
  put.seat('surface.missing', s => row.live.has(s) && !length.has(s));
  for (let k = 5; k <= 15; k++) {
    put.edges('sem.mark' + k, marks[k]);
    if (k < 9) put.edges('sem.owner' + k, marks[k], a => claims[k <= 6 ? 1 : 2].has(a));
    else if (k <= 12) {
      put.edges('sem.fromSeer' + k, marks[k], a => claims[1].has(a));
      put.edges('sem.toSeer' + k, marks[k], (_, b) => claims[1].has(b));
      put.edges('sem.fromWitch' + k, marks[k], a => claims[2].has(a));
    }
  }
  return marks;
}

function historyFeatures({ live, votes }, after, marks, claims, put) {
  const ballots = new Set([...votes].map(([a, b]) => link(a, b)));
  const dead = new Set([...live].filter(s => !after.has(s)));
  const received = s => count([...votes.values()], t => t === s);
  const peak = Math.max(...seats.map(received));
  const top = new Set(seats.filter(s => peak > 0 && received(s) === peak));
  const other = new Set([...dead].filter(s => !top.has(s)));
  // 只统计最高票和后续离场的相关性，不推断出局原因。
  const leader = top.size === 1 ? [...top][0] : null;
  const left = dead.has(leader) ? leader : null;
  put.seat('hist.count2', s => received(s) >= 2);
  put.seat('hist.leader', s => top.has(s));
  put.seat('hist.missing', s => live.has(s) && !votes.has(s));
  put.seat('hist.expelled', s => s === left);
  put.seat('hist.leaderLived', s => s === leader && after.has(s));
  put.seat('hist.others', s => other.has(s));
  put.seat('hist.anotherDeath', s => dead.size >= 3 && other.has(s));
  put.seat('hist.twoDeaths', s => dead.size === 2 && other.has(s));
  put.seat('hist.topDiedElse', s => left !== null && other.has(s));
  put.seat('hist.oneElse', s => other.size === 1 && other.has(s));
  put.edges('hist.votes', ballots);
  put.edges('hist.votedLeader', ballots, (_, b) => top.has(b));
  put.edges('hist.deadVoter', ballots, a => dead.has(a));
  put.edges('hist.nightVoter', ballots, a => other.has(a));
  put.pair('hist.agree', (a, b) => votes.has(a) && votes.get(a) === votes.get(b));
  put.pair('hist.twoDead', (a, b) => a === left && other.has(b) || b === left && other.has(a));
  put.pair('hist.sameDeath', (a, b) => other.has(a) && other.has(b) ? 2 : 0);
  for (const k of [1, 2, 3]) {
    put.seat('sem.deathRole' + k, s => claims[k].has(s) && dead.has(s));
    put.seat('sem.exiledRole' + k, s => claims[k].has(s) && s === left);
  }
  for (const k of [5, 6, 7, 9, 10, 11, 12]) {
    if (k !== 11) put.edges('sem.agreed' + k, marks[k], (a, b) => votes.get(a) === b);
    put.edges('sem.dead' + k, marks[k], a => dead.has(a));
    put.edges('sem.targetDead' + k, marks[k], (_, b) => dead.has(b));
  }
}

function columns(input, classify) {
  check(typeof classify === 'function' && (classify.boardSize === undefined || classify.boardSize === 8));
  const rows = windows(input);
  const { live, day } = rows.at(-1);
  const columns = new Map();
  function pair(name, value) {
    if (!columns.has(name)) columns.set(name, new Float64Array(pairs.length));
    const sums = columns.get(name);
    pairs.forEach(([a, b], i) => { sums[i] += Number(value(a, b)); });
  }
  function seat(name, value) {
    const v = [0, ...seats.map(s => Number(value(s)))];
    pair(name, (a, b) => v[a] + v[b]);
  }
  function edges(name, links, keep = () => true) {
    const incoming = new Uint8Array(9), outgoing = new Uint8Array(9);
    const seen = new Set();
    for (const e of links) {
      const a = Math.floor(e / radix), b = e % radix;
      if (!keep(a, b)) continue;
      seen.add(e);
      incoming[b]++;
      outgoing[a]++;
    }
    seat(name + '.in', s => incoming[s]);
    seat(name + '.out', s => outgoing[s]);
    pair(name + '.pair', (a, b) => Number(seen.has(link(a, b))) + Number(seen.has(link(b, a))));
  }
  const put = { pair, seat, edges };
  const claims = sets(5), ever = sets(labels.length);
  for (const [i, row] of rows.entries()) {
    const marks = speechFeatures(row, classify, claims, ever, put);
    if (i + 1 < rows.length) historyFeatures(row, rows[i + 1].live, marks, claims, put);
  }
  for (const [suffix, active] of [['', true], ['Late', live.size <= 4], ['Day3', day >= 3], ['Day1', day === 1]]) {
    pair('state.two' + suffix, (a, b) => active && live.has(a) && live.has(b));
  }
  for (const [k, claim] of claims.slice(0, 4).entries()) {
    seat('sem.role' + k, s => claim.has(s));
    seat('sem.contested' + k, s => claim.size > 1 && claim.has(s));
    seat('sem.lived' + k, s => day > 1 && claim.has(s) && live.has(s));
    pair('sem.both' + k, (a, b) => claim.has(a) && claim.has(b));
  }
  seat('sem.multiRole', s => count(claims, claim => claim.has(s)) > 1);
  for (let k = 5; k <= 12; k++) {
    seat('sem.many' + k, s => count(seats, a => ever[k].has(link(a, s))) >= 2);
    seat('sem.multipleOut' + k, s => count(seats, b => ever[k].has(link(s, b))) >= 2);
  }
  seat('sem.checks', s => seats.some(t => ever[5].has(link(s, t)) || ever[6].has(link(s, t))));
  seat('sem.witch', s => seats.some(t => ever[7].has(link(s, t)) || ever[8].has(link(s, t))));
  return columns;
}

// 空的历史日和当日即可触发全部列名注册。零值列也必须存在于模型。
export const pairFeatures = Object.freeze([...columns({
  day: 2, alive: seats, speeches: [], history: [{ day: 1, alive: seats, speeches: [] }],
}, () => []).keys()].sort());

export function pairMatrix(input, classify) {
  const parts = columns(input, classify);
  const result = new Float64Array(pairs.length * pairFeatures.length);
  for (const [j, name] of pairFeatures.entries()) {
    const feature = parts.get(name);
    if (feature) feature.forEach((value, i) => { result[i * pairFeatures.length + j] = value; });
  }
  return result;
}

const metadata = new Set(['version', 'board', 'semantic', 'coefficients', 'ridge', 'semanticVersion', 'cv']);

function validate(data) {
  const fail = () => { throw new Error('INVALID_PAIR_MODEL'); };
  if (!plain(data) || Object.keys(data).some(k => !metadata.has(k)) || data.version !== 'pair-logit-v2' || data.semantic !== true ||
      !plain(data.board) || Object.keys(data.board).length !== 3 ||
      !Object.keys(board).every(k => data.board[k] === board[k]) ||
      !plain(data.coefficients) || Object.keys(data.coefficients).length !== pairFeatures.length) fail();
  if (data.cv !== undefined && (!plain(data.cv) || Object.entries(data.cv).some(([k, loss]) =>
    !Number.isFinite(Number(k)) || Number(k) <= 0 || !Number.isFinite(loss) || loss < 0))) fail();
  if (data.ridge !== undefined && (!Number.isFinite(data.ridge) || data.ridge <= 0)) fail();
  if (data.semanticVersion !== undefined && (typeof data.semanticVersion !== 'string' ||
      !/^seat-(?:ensemble-v[12]|cnn-v1):[0-9a-f]{64}$/.test(data.semanticVersion))) fail();
  return pairFeatures.map(k => {
    const v = data.coefficients[k];
    if (!Object.hasOwn(data.coefficients, k) || !Number.isFinite(v) || Math.abs(v) > 64) fail();
    return v;
  });
}

export function createPairWeight(data) {
  const coefficients = validate(data);
  return (day, classify) => {
    const x = pairMatrix(day, classify);
    const logits = pairs.map((_, i) =>
      coefficients.reduce((sum, w, j) => sum + w * x[i * coefficients.length + j], 0));
    check(logits.every(Number.isFinite));
    // 只有世界枚举器知道哪些组合合法。非法组合的极端分数不能参与归一化。
    return { logits: Object.fromEntries(pairKeys.map((key, i) => [key, logits[i]])) };
  };
}
