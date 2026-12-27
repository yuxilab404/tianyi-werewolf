// 纯研究假设。固定一批可能的原投法，所有说法比较同一批分支。
// 这里不读取实际后票和胜负；“出目标减出自己”是局部目标，绝非阵营胜率。
import { resolveBallot } from '../core/consequences.mjs';

const metric = () => ({ switch: 0, runoff: 0, repeatTie: 0, selfOut: 0, targetOut: 0, net: 0 });
const unit = (seed, trial, i) => {
  let x = seed + 0x9e3779b9 * (trial + 1) + 0x85ebca6b * (i + 1);
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

// 投票前锚点。条件票只模拟可能成立的分支，旧票单独降权，不作为当前表态。
function likely(listener, targets, abstain) {
  const { actor, state, target, history } = listener;
  const legal = seat => seat !== actor && targets.includes(seat);
  if (state === 'abstain' && abstain) return [null, .75];
  const anchor = { announced: .85, tentative: .60, conditional: .30 }[state];
  if (anchor && legal(target)) return [target, anchor];
  if (state === 'unknown' && legal(history?.target)) return [history.target, history.runoff ? .75 : .35];
  return [undefined, 0];
}

function scenario(contract, self, target, listeners, trial, seed, ownFollow) {
  const { targets, abstain, pk } = contract;
  const votes = pk ? {} : { [self]: target };
  const draw = (actor, channel) => unit(seed, trial, contract.alive.indexOf(actor) * 3 + channel);
  function undecided(actor, choices, channel) {
    const legal = choices.filter(s => s !== actor);
    if (abstain) legal.push(null);
    return legal[Math.floor(draw(actor, channel) * legal.length)];
  }
  // 首个见证分支固定按本席口头方向投，其他分支允许本席在听完后重选。
  if (!pk && trial && draw(self, 0) >= ownFollow) {
    votes[self] = undecided(self, targets.filter(s => s !== target), 1);
  }
  for (const item of listeners) {
    const { actor, state } = item;
    const [anchor, mass] = likely(item, targets, abstain);
    if (state === 'cast') votes[actor] = item.target;
    else if (mass && (!trial || draw(actor, 0) < mass)) votes[actor] = anchor;
    else votes[actor] = undecided(actor, targets, 1);
  }

  function resolve(ballots) {
    const first = resolveBallot({ ...contract, ballots });
    if (first.kind !== 'pk') return { first, last: first };
    // 复投不带入首投弃权/缺席状态。候选退出选民集合，原票仍在候选中则模拟延续。
    const second = {};
    for (const actor of first.nextVoters) {
      second[actor] = first.leaders.includes(ballots[actor]) ? ballots[actor]
        : undecided(actor, first.leaders, 2);
    }
    const last = resolveBallot({ ...contract, pk: true, targets: first.leaders, ballots: second, missed: [] });
    return { first, last };
  }

  const before = resolve(votes);
  return moves => {
    // 同一分支同时结算每一席的目标，澄清只可能撤下原本投本席的票。
    const ballots = { ...votes }, changed = [];
    for (const [actor, destination] of moves) {
      if (destination === null ? votes[actor] !== self : actor === destination || votes[actor] === destination) continue;
      changed.push(actor);
      ballots[actor] = destination;
    }
    const { first, last } = changed.length ? resolve(ballots) : before;
    const selfOut = +(last.exile === self), targetOut = +(last.exile === target);
    return {
      result: { switch: changed.length, runoff: +(first.kind === 'pk'), repeatTie: +(last.kind === 'repeatTie'),
        selfOut, targetOut, net: targetOut - selfOut },
      ...(trial === 0 && { example: { votes, changed, moves, before, after: { first, last },
        ...(new Set(moves.map(m => m[1])).size === 1 && { destination: moves[0][1] }) } }),
    };
  };
}

function add(total, row, weight) {
  for (const field of Object.keys(total)) total[field] += weight * row[field];
}

// 同一句话的听众可能相互影响。每席只给出接受和反向的边际，
// 让大家共享同一个分位值，另逐席反转该值，测试反应相左的情形。
// 取各阈值间隔长度直接积分。两种排列都保留每席原有的边际量。
function branches({ responses, relay, follower }, opposed, self) {
  const cuts = new Set([0, 1]);
  for (const { actor, accept, counter } of responses) {
    const reverse = actor === opposed;
    cuts.add(reverse ? 1 - accept : accept);
    cuts.add(reverse ? counter : 1 - counter);
    if (relay) cuts.add(accept * relay);
  }
  const bounds = [...cuts].sort((a, b) => a - b);
  return bounds.slice(1).map((end, i) => {
    const middle = (bounds[i] + end) / 2;
    const moves = [];
    for (const { actor, accept, counter, destination } of responses) {
      const value = actor === opposed ? 1 - middle : middle;
      if (value < accept) {
        moves.push([actor, destination]);
        if (relay && value < accept * relay) moves.push([follower, destination]);
      } else if (value > 1 - counter) {
        moves.push([actor, self]);
        if (relay) moves.push([follower, self]);
      }
    }
    return { mass: end - bounds[i], moves };
  });
}

export function ballotStudy(contract, self, target, listeners, { samples = 64, seed = 19, ownFollow = 1 }) {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 4096 || !Number.isSafeInteger(seed) ||
      !Number.isFinite(ownFollow) || ownFollow < 0 || ownFollow > 1) {
    throw new Error('无效的票向抽样参数');
  }
  const rows = Array.from({ length: samples }, (_, i) => scenario(contract, self, target, listeners, i, seed, ownFollow));
  const cache = new Map();
  function compare(moves) {
    const key = JSON.stringify(moves);
    if (cache.has(key)) return cache.get(key);
    const totals = metric();
    let example;
    for (const run of rows) {
      const row = run(moves);
      add(totals, row.result, 1 / samples);
      if (row.example) example = row.example;
    }
    const result = { totals, example };
    cache.set(key, result);
    return result;
  }
  const baseline = compare([]).totals;
  return prediction => {
    const { responses, follower } = prediction;
    const direct = compare(responses.map(r => [r.actor, r.destination]));
    const opposed = [null];
    if (responses.length === 2) opposed.push(responses[0].actor);
    if (responses.length > 2) opposed.push(...responses.map(r => r.actor));
    const scenarios = opposed.map(actor => {
      const outcomes = branches(prediction, actor, self);
      const expected = metric();
      for (const { moves, mass } of outcomes) add(expected, compare(moves).totals, mass);
      return { opposed: actor, outcomes, expected, gain: expected.net - baseline.net };
    });
    // 未标定几种相关结构的发生比例，不擅自混成一组概率。按压力测试里的较弱结果选。
    const worst = scenarios.reduce((a, b) => a.gain <= b.gain ? a : b);
    const backlash = responses.map(r => [r.actor, self]);
    if (follower) backlash.push([follower, self]);
    return { expected: worst.expected, gain: worst.gain, scenarios,
      example: direct.example, favorable: direct.totals, unfavorable: compare(backlash).totals };
  };
}
