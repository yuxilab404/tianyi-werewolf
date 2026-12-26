import { isWolf } from '../core/board.mjs';
import { readWindow } from '../core/engine.mjs';
import { createTwelveOpponent, drawFor } from './twelve-opponent.mjs';

// 分层设想仅供压测。audit 重历史实票，social 重当轮有来源的站边，cautious 优先可核对的信息。
const styles = {
  audit: { ballot: 1.35, follow: 0.35, promise: 1.5, threshold: 1.8 },
  social: { ballot: 0.55, follow: 0.95, promise: 0.6, threshold: 1.1 },
  cautious: { ballot: 0.85, follow: 0.12, promise: 1, threshold: 2.5 },
};

// 先独立判断各报验者，再给受验席计分。报验内容与本席已知冲突时，质疑来源而非受验席。
// 公开死亡只作为倾向。对跳、获救、倒牌和跟票都不能确认身份。
function listen(view, style, table) {
  const { selfSeat: me, role, day, privateInfo: info, sheriffSeat } = view;
  const { signals, claims, events, ballots, announced, tentative, statements } = table;
  const wolf = isWolf(role);
  const known = s => info.checks.find(c => c.seat === s)?.wolf;
  const checked = signals.filter(s => s.kind === 'checkWolf' || s.kind === 'checkGood');
  const seers = Object.values(claims).filter(role => role === 'SEER').length;
  const unique = role !== 'SEER' && seers === 1;
  const falseClaim = new Set();
  for (const [actor, claim] of Object.entries(claims)) {
    if (+actor !== me && role === claim && ['WITCH', 'SEER', 'GUARD', 'HUNTER'].includes(role)) {
      falseClaim.add(+actor);
    }
  }
  for (const s of checked) {
    const truth = s.target === me ? wolf : known(s.target);
    if (truth !== undefined && !wolf && truth !== (s.kind === 'checkWolf')) falseClaim.add(s.actor);
  }
  const risk = new Map(), reasons = new Map();
  function add(seat, value, reason) {
    risk.set(seat, (risk.get(seat) ?? 0) + value);
    if (value > (reasons.get(seat)?.value ?? 0) && reason) reasons.set(seat, { value, reason });
  }
  for (const s of falseClaim) add(s, 8, '身份或查验和我掌握的信息冲突。');
  for (const e of events) {
    if (e.type === 'death' && e.cause === 'night') add(e.seat, -0.7);
    if (e.type === 'reveal') add(e.seat, isWolf(e.role) ? 9 : -9);
  }
  for (const [seat, claim] of Object.entries(claims)) {
    if (claim === 'SEER') add(+seat, unique ? -3 : -0.3);
    if (['WITCH', 'HUNTER', 'GUARD'].includes(claim)) add(+seat, -1);
  }
  for (const c of checked) {
    if (falseClaim.has(c.actor)) continue;
    const weight = claims[c.actor] !== 'SEER' ? 0.5 : unique ? 4.5 : 2;
    const positive = c.kind === 'checkWolf';
    add(c.target, positive ? weight : -0.85 * weight, c.actor + '号报过对他的查杀。');
    if (claims[c.target] === 'SEER' && !positive && !wolf) add(c.actor, 2, '给另一位预言家发了金水。');
  }
  const basic = s => known(s) === true ? 10 : known(s) === false ? -10 : (risk.get(s) ?? 0);
  const evidence = new Map();
  // 票型、同轮表态均从独立证据更新一次，避免三人循环背书。
  for (const s of new Set([...view.alive, ...risk.keys()])) evidence.set(s, basic(s));
  const history = s => evidence.get(s) ?? 0;
  for (const b of ballots) {
    if (!b.target || b.actor === me) continue;
    const age = Math.max(1, (day ?? b.day) - b.day);
    const scale = style.ballot / age;
    if (b.promised && b.target !== b.promised) add(b.actor, scale * 0.45, '承诺和实投不一致，我想听改票理由。');
    if (history(b.target) >= 2) add(b.actor, -0.7 * scale);
    if (history(b.target) <= -2) add(b.actor, 1.1 * scale, '上轮票投在我认可的好人身上。');
    if (history(b.actor) <= -2) add(b.target, 0.65 * scale, '有我认可的好人投过他。');
    if (b.target === me) add(b.actor, 0.35 * scale, '之前投过我。');
  }
  // 裁判的票簿完整。“曾投过”没有唯一日期，只在历次放逐都不匹配时计一次矛盾。
  const disputed = new Set();
  for (const s of statements) {
    if (s.kind !== 'pastVote' || s.actor !== s.speaker || s.mode !== 'direct' || s.sheriff || !s.target) continue;
    const prior = ballots.filter(b => b.actor === s.actor && b.eventIndex < s.eventIndex);
    if (prior.length && prior.every(b => b.target !== s.target)) disputed.add(s.actor);
  }
  for (const actor of disputed) add(actor, 2 * style.ballot, '自述票向与此前放逐实投对不上。');
  for (const s of signals) {
    if (s.day !== day || !view.alive.includes(s.actor) || s.actor === s.target) continue;
    if (!['vote', 'suspect', 'trust'].includes(s.kind)) continue;
    const credibility = Math.max(-0.2, Math.min(2.4, 1 - history(s.actor) / 3));
    let strength = style.follow * credibility;
    if (s.kind === 'suspect') strength *= 0.55;
    if (s.kind === 'trust') strength *= -0.55;
    if (s.actor === sheriffSeat) strength *= 1.3;
    add(s.target, strength, s.kind === 'trust' ? '' : s.actor + '号也对他有疑问。');
    if (s.kind !== 'trust' && history(s.target) < -2) {
      add(s.actor, 1.4, '在推我认可的好人。');
    }
  }
  for (const p of info.potions ?? []) if (p.kind === 'save') add(p.seat, -2.5);
  for (const c of info.checks) {
    risk.set(c.seat, c.wolf ? 100 : -100);
    if (c.wolf) reasons.set(c.seat, { reason: '我验到了狼人。' });
  }
  const pressure = s => risk.get(s) ?? 0;
  const vote = s => pressure(s) + (announced[me] === s ? style.promise : tentative[me] === s ? 0.25 : 0);
  return { known, pressure, vote, reasons };
}

function speech(view, table, model, target, fake, campaign) {
  const { role, day, round, selfSeat: me, privateInfo: info } = view;
  const { signals, ballots, events } = table;
  let text = '';
  if (role === 'SEER') {
    text = '我是预言家。' + info.checks.slice(-4).map(c =>
      '第' + c.day + '夜我验了' + c.seat + '号，是' + (c.wolf ? '狼人' : '好人') + '。').join('');
  } else if (fake) {
    text = '我是预言家。';
    if (target && !events.some(e => e.type === 'speech' && e.day === day && e.seat === me)) {
      text += '第' + day + '夜我验了' + target + '号，是狼人。';
    }
  } else if (role === 'VILLAGER' || isWolf(role)) text = '我是平民。';
  if (campaign || !target) return text;
  const challenge = signals.find(s => s.target === me &&
    (s.kind === 'checkWolf' || s.day === day && (s.kind === 'vote' || s.kind === 'suspect')));
  if (challenge) {
    if (role === 'HUNTER') text += '我是猎人。';
    if (role === 'WITCH' && day > 1) text += '我是女巫。';
    if (role === 'GUARD' && day > 1) text += '我是守卫。';
    text += challenge.actor + '号，你怀疑我的依据是什么？';
    const last = ballots.findLast(b => b.actor === me && b.target);
    if (last) text += '请核对第' + last.day + '天第' + last.round + '轮我的票给了' + last.target + '号。';
  }
  const why = model.reasons.get(target)?.reason;
  if (why) text += '我关注' + target + '号。' + why;
  const verb = view.pk || view.options[0].actionType === 'LAST_WORD' ? '我怀疑' :
    model.pressure(target) < 1 ? '我倾向投' : '我投';
  return text + verb + target + '号。';
}

// 同一 seed 和分型可在席位与分支之间复用，无跨席状态。工厂不接收发牌种子、角色表或裁判。
export function createTwelvePool(seed = 0, profile = 'mixed') {
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) throw new Error('行为种子应为无符号 32 位整数');
  if (profile !== 'mixed' && !Object.hasOwn(styles, profile)) throw new Error('未知对手类型');
  const baseline = createTwelveOpponent(seed);
  return input => {
    const first = input.options[0].actionType;
    if (['WITCH_SKIP_SAVE', 'SHERIFF_JOIN', 'SHERIFF_ORDER', 'WOLF_STRIKE'].includes(first) ||
        first === 'GUARD_ACT' && input.day === 1) return baseline(input);
    // 和本席牌手共用事件与技能投影。女巫无刀口时收到的遇袭提示只用于当夜用毒。
    const { view, table } = readWindow(input);
    const { selfSeat: me, role, day, alive, sheriffSeat, options, limits, privateInfo: info } = view;
    const { actionType: type, targets } = options[0];
    const wolf = isWolf(role);
    const enemy = s => s !== me && !info.teammates.includes(s);
    // 说话和实投共用候选扰动；分数变化来自后续公开信息和承诺。
    const random = drawFor(seed, type === 'DAY_VOTE' ? { ...view, options: [{ actionType: 'DAY_SPEAK' }] } : view);
    // 席位分型不依赖角色、策略版本和发牌。首夜空守，避免守救同中。
    const kinds = Object.keys(styles);
    const kind = profile === 'mixed' ? kinds[((seed ^ Math.imul(me, 2654435761)) >>> 0) % kinds.length] : profile;
    const style = styles[kind];
    const submit = (actionType = type, data = {}, text = '按当前信息选择。') => {
      const actionData = typeof data === 'number' ? { targetSeat: data } : data;
      const fields = Object.fromEntries(Object.keys(limits).map(key => [key, text]));
      return { action: { actionType, actionData, ...fields } };
    };
    const pick = (pool, score) => {
      let target, best = -Infinity;
      for (const s of pool) {
        const value = score(s) - Math.log(-Math.log(random(s)));
        if (value > best) {
          target = s;
          best = value;
        }
      }
      return target;
    };
    if (type === 'WITCH_SAVE') return submit(type, targets[0]);
    if (type === 'WITCH_POISON' && day === 1) return submit('WITCH_SKIP_POISON');

    const model = listen(view, style, table);
    const { known, pressure, vote } = model;
    const { claims, announced } = table;
    const trust = s => (claims[s] === 'SEER' ? 2.5 : 0) + (s === sheriffSeat ? 0.75 : 0) -
      0.55 * pressure(s) + (known(s) === false || info.teammates.includes(s) ? 8 : 0);
    const hostile = pool => pool.filter(s => enemy(s) && known(s) !== false);
    const threat = s => (claims[s] === 'SEER' ? 3 : claims[s] === 'WITCH' ? 2 : 0) +
      (s === sheriffSeat ? 1 : 0) - (claims[s] === 'HUNTER' ? 2 : 0);
    const blast = options.find(o => o.actionType === 'WOLF_KING_EXPLODE');
    if (blast && info.teammates.some(s => alive.includes(s))) {
      const target = pick(blast.targets.filter(enemy), threat);
      const push = Object.values(announced).filter(s => s === me).length;
      const danger = pressure(me) > 2 || push >= 2 || view.pk;
      if (target && (danger || day >= 2 && threat(target) >= 3 && pressure(me) > 0.5)) {
        return submit(blast.actionType, target, '发动技能。');
      }
    }
    switch (type) {
      case 'WOLF_KING_PASS': return submit();
      case 'SEER_CHECK': {
        const unchecked = hostile(targets).filter(s => known(s) === undefined);
        const target = pick(unchecked, s => (s === sheriffSeat ? 1 : 0) +
          (claims[s] === 'SEER' ? -4 : 0) + Math.min(1.5, Math.abs(pressure(s)) / 2));
        return target ? submit(type, target) : submit('SEER_SKIP_CHECK');
      }
      case 'SHERIFF_VOTE': return submit(type, pick(targets, trust));
      case 'SHERIFF_BADGE': {
        const target = pick(targets, trust);
        return submit(type, target && trust(target) >= 0 ? target : { destroyBadge: true });
      }
      case 'GUARD_ACT': {
        const target = pick(targets, s => trust(s) + (s === me ? 1.5 : 0) +
          (claims[s] === 'SEER' ? 2 : claims[s] === 'WITCH' ? 1 : 0));
        return target ? submit(type, target) : submit('GUARD_PASS');
      }
      case 'WITCH_POISON':
      case 'HUNTER_SHOOT': {
        const poison = type === 'WITCH_POISON';
        const pool = hostile(targets).filter(s => s !== info.victim);
        const target = pick(pool, s => 1.8 * pressure(s));
        const urgency = alive.length <= 6 || poison && role === 'WITCH' && input.privateInfo.attackReported === true && day >= 3;
        const threshold = urgency ? 0.1 : poison ? style.threshold : style.threshold * 0.6;
        return target && pressure(target) >= threshold ? submit(type, target) :
          submit(poison ? 'WITCH_SKIP_POISON' : 'HUNTER_PASS');
      }
      case 'DAY_VOTE': {
        const target = pick(hostile(targets), vote);
        return target ? submit(type, target) : submit('DAY_VOTE_ABSTAIN');
      }
      case 'SHERIFF_SPEAK':
      case 'DAY_SPEAK':
      case 'LAST_WORD': {
        const fake = wolf && seed % 2 === 1 && me < Math.min(...info.teammates);
        const campaign = type === 'SHERIFF_SPEAK';
        const withdraw = !view.sheriffPk && role !== 'SEER' && !fake && random(20) < 0.62;
        const data = campaign && !view.sheriffPk ? { withdraw } : {};
        const target = pick(hostile(view.pk ? view.pkSeats : alive), vote);
        let text = speech(view, table, model, target, fake, campaign);
        if (campaign) text += withdraw ? '我退水。' : '我想争警徽。';
        return submit(type, data, text || '请核对上一轮票型。');
      }
      default: throw new Error('未定义的合成窗口 ' + type);
    }
  };
}
