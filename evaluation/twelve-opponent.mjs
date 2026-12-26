import { isWolf } from '../core/board.mjs';
import { ballotWeight } from '../core/consequences.mjs';
import { readWindow } from '../core/engine.mjs';

// 同局两条路径按席、日、轮、窗口和候选复用扰动。其他分支多一次发言不会错开后续抽样。
export function drawFor(seed, { selfSeat, day, round, options, windowKey }) {
  const key = [day, round, selfSeat, options[0].actionType, windowKey].join('/');
  let state = seed;
  for (const ch of key) state = Math.imul(state ^ ch.charCodeAt(0), 16777619);
  return index => {
    let n = state ^ Math.imul(index, 0x9e3779b1);
    n = Math.imul(n ^ n >>> 16, 0x7feb352d);
    n = Math.imul(n ^ n >>> 15, 0x846ca68b);
    return (((n ^ n >>> 16) >>> 0) + 0.5) / 2 ** 32;
  };
}

// 合成对手只用于扰动实验。分数和概率是可替换的场景假设，不代表实战频率。
export function createTwelveOpponent(seed = 0) {
  return input => {
    const { view, table } = readWindow(input);
    const { selfSeat: me, role, day, alive, sheriffSeat, options, limits, privateInfo: info } = view;
    const { actionType: type, targets } = options[0];
    const wolf = isWolf(role);
    const enemy = s => s !== me && !info.teammates.includes(s);
    const random = drawFor(seed, view);
    const submit = (actionType = type, data = {}, text = '按当前信息选择。') => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const fields = Object.fromEntries(Object.keys(limits).map(key => [key, text]));
      return { action: { actionType, actionData, ...fields } };
    };
    const pick = (pool, score) => {
      let target, highest = -Infinity;
      for (const s of pool) {
        const value = score(s) - Math.log(-Math.log(random(s)));
        if (value > highest) {
          target = s;
          highest = value;
        }
      }
      return target;
    };
    // 使用对手种子轮换一狼悍跳和全狼认民两种桌面。由同伴席号决定谁先跳。
    const fakeSeer = wolf && seed % 2 === 1 && me < Math.min(...info.teammates);
    switch (type) {
      case 'WOLF_KING_PASS': return submit();
      case 'SHERIFF_JOIN':
        return submit(role === 'SEER' || fakeSeer || random(20) < 0.18 ? type : 'SHERIFF_DECLINE');
      case 'SHERIFF_ORDER': return submit(type, { direction: random(20) < 0.5 ? 'LEFT' : 'RIGHT' });
      case 'WITCH_SAVE': return random(20) < 0.92 ? submit(type, targets[0]) : submit('WITCH_SKIP_SAVE');
      case 'WITCH_SKIP_SAVE': return submit();
      case 'SEER_CHECK': return submit(type, pick(targets, s => info.checks.some(c => c.seat === s) ? -10 : 0));
      case 'GUARD_ACT': if (day === 1) return submit('GUARD_PASS');
    }

    const { signals, claims, ballots, announced, eventIndices } = table;
    const known = s => info.checks.find(c => c.seat === s)?.wolf;
    const singleSeer = Object.values(claims).filter(c => c === 'SEER').length === 1;
    const last = ballots.at(-1);
    // 传徽之后回看上轮票型仍按当时的警长权重计票。
    const holder = last && view.events.slice(0, eventIndices.indexOf(last.eventIndex)).findLast(e =>
      e.type === 'sheriffResult' || e.type === 'sheriffBadge');
    const priorSheriff = holder?.type === 'sheriffBadge' ? holder.target : holder?.seat;
    const pressure = s => {
      let value = 0;
      for (const e of signals) {
        if (e.target !== s) continue;
        if (e.kind === 'checkWolf') value += singleSeer ? 4.8 : 2.2;
        if (e.kind === 'checkGood') value -= singleSeer ? 3.8 : 1.7;
        if (e.day === day && (e.kind === 'vote' || e.kind === 'suspect')) value += 0.65;
      }
      if (last) for (const vote of ballots) {
        if (vote.day !== last.day || vote.round !== last.round) continue;
        if (vote.target === s) value += vote.actor === me ? 1.5 : 0.36 * ballotWeight(vote.actor, priorSheriff);
        if (vote.actor === s && vote.target === me) value += 0.65;
      }
      if (announced[me] === s) value += 1.9;
      if (claims[s] === 'SEER') value += role === 'SEER' ? 4 : wolf ? 0.8 : singleSeer ? -4 : -0.5;
      if (info.potions?.some(p => p.kind === 'save' && p.seat === s)) value -= 1.5;
      return known(s) === true ? 100 : value;
    };
    const suspect = pool => pick(pool.filter(s => enemy(s) && known(s) !== false), pressure);
    const trust = s => (claims[s] === 'SEER' ? 2 : 0) + (s === sheriffSeat ? 1 : 0) - 0.5 * pressure(s) +
      (known(s) === false || info.teammates.includes(s) ? 6 : 0);
    switch (type) {
      case 'SHERIFF_VOTE': return submit(type, pick(targets, trust));
      case 'SHERIFF_BADGE':
        return submit(type, random(20) < 0.25 ? { destroyBadge: true } : pick(targets, trust));
      case 'GUARD_ACT': return submit(type, pick(targets, trust));
      case 'WOLF_STRIKE': {
        const proposed = [...(info.proposals ?? []).map(p => p.target), info.selfProposal];
        return submit(type, pick(targets.filter(enemy), s =>
          (claims[s] === 'SEER' ? 3 : 0) + (s === sheriffSeat ? 0.6 : 0) + 2 * proposed.filter(t => t === s).length));
      }
      case 'WITCH_POISON': {
        const target = suspect(targets.filter(s => s !== info.victim));
        return target && day > 1 && random(20) < 0.5 ? submit(type, target) : submit('WITCH_SKIP_POISON');
      }
      case 'HUNTER_SHOOT': {
        const target = suspect(targets);
        return target && random(20) < 0.85 ? submit(type, target) : submit('HUNTER_PASS');
      }
      case 'DAY_VOTE': {
        const exposed = info.teammates.filter(s => targets.includes(s) && signals.some(e =>
          e.target === s && e.kind === 'checkWolf'));
        const target = exposed.length && random(21) < 0.4 ? pick(exposed, pressure) : suspect(targets);
        return target && random(20) >= 0.03 ? submit(type, target) : submit('DAY_VOTE_ABSTAIN');
      }
      case 'SHERIFF_SPEAK':
      case 'DAY_SPEAK':
      case 'LAST_WORD': {
        const campaign = type === 'SHERIFF_SPEAK';
        const withdraw = campaign && !view.sheriffPk && role !== 'SEER' && !fakeSeer && random(20) < 0.55;
        const data = campaign && !view.sheriffPk ? { withdraw } : {};
        const target = suspect(view.pk ? view.pkSeats : alive);
        let text = '';
        if (role === 'SEER') {
          text = '我是预言家。' + info.checks.slice(-3).map(c =>
            '第' + c.day + '夜我验了' + c.seat + '号，是' + (c.wolf ? '狼人' : '好人') + '。').join('');
        } else if (fakeSeer) {
          text = '我是预言家。';
          if (target && !view.events.some(e => e.type === 'speech' && e.day === day && e.seat === me)) {
            text += '第' + day + '夜我验了' + target + '号，是狼人。';
          }
        } else if (role === 'VILLAGER' || wolf) text = '我是平民。';
        if (campaign) text += withdraw ? '我退水。' : '我想争警徽。';
        else if (target) text += (type === 'LAST_WORD' || view.pk ? '我更怀疑' : '我投') + target + '号。';
        return submit(type, data, text || '请核对票型。');
      }
      default: throw new Error('未定义的合成对手窗口 ' + type);
    }
  };
}
