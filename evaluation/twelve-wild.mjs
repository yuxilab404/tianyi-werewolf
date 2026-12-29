import { isWolf, isTwelve, twelveSeats } from '../core/board.mjs';
import { readWindow } from '../core/engine.mjs';
import { ballotWeight } from '../core/consequences.mjs';
import { createTwelvePressure } from './twelve-council.mjs';
import { drawFor } from './twelve-opponent.mjs';

// 仅供十二人合成桌。参数来源和局限见 docs/research/twelve-wild.md。一个工厂只服务一席，所有抽签按键，
// 不保存上一位说话者的内部数据。顺位、身份真伪、发牌及其他席的抽签均不参与模板选择。
const names = { VILLAGER: '平民', SEER: '预言家', WITCH: '女巫', HUNTER: '猎人', GUARD: '守卫' };
const day1Join = { SEER: 51 / 52, WOLF: 111 / 156, WHITE_WOLF_KING: 37 / 52, HUNTER: 38 / 52,
  WITCH: 14 / 52, GUARD: 10 / 52, VILLAGER: 84 / 208 };
const possible = ['WITCH', 'HUNTER', 'GUARD'];
const list = (arr, x) => arr[Math.floor(x * arr.length)];
const select = (arr, score) => arr.reduce((t, s) => t == null || score(s) > score(t) ? s : t, undefined);
const gumbel = x => -Math.log(-Math.log(x));
function draws(seed, me, key, day, round) {
  return drawFor(seed, { selfSeat: me, day, round, options: [{ actionType: key }] });
}
// 双方均有报神、报民和不报的路径。先决定策略，再决定何时开口。
function persona(seed, variant, me, role) {
  const shift = variant === 'shift', f = draws(seed, me, 'claim', 0, 0), x = f(1), king = role === 'WHITE_WOLF_KING';
  const wolf = isWolf(role);
  const fake = () => list(possible.filter(r => r !== role), f(2));
  let declared;
  if (wolf) {
    const seer = shift ? 0.153 : king ? 0.018 : 0.040;
    const other = shift ? 0.105 : king ? 0.009 : 0.031;
    const villager = shift ? 0.386 : king ? 0.031 : 0.133;
    declared = x < seer ? 'SEER' : x < seer + other ? fake() : x < seer + other + villager ? 'VILLAGER' : null;
  } else if (role === 'SEER') declared = x < 0.985 ? 'SEER' : null;
  else {
    const falseRate = shift ? 0.044 : 0.014;
    const hideAsCivilian = { GUARD: 0.092, WITCH: 0.023, HUNTER: 0.024, VILLAGER: 0 }[role];
    declared = x < falseRate ? (f(3) < 0.57 ? 'SEER' : fake()) :
      x < falseRate + hideAsCivilian ? 'VILLAGER' : role;
  }
  const join = f(4) < (declared === 'SEER' ? 0.976 : day1Join[role]);
  return { declared, join, reveal: f(5), timing: f(6), pressure: f(7) };
}

function disclosure(view, card, table) {
  const { selfSeat: me, day, options, pk, alive } = view;
  const { declared, reveal, timing, pressure } = card;
  const type = options[0].actionType;
  if (!declared) return null;
  if (declared === 'SEER' || table.claims[me] === declared) return declared;
  if (type === 'SHERIFF_SPEAK') return timing < (declared === 'VILLAGER' ? 0.11 : 0.029) ? declared : null;
  const challenged = table.signals.some(q => q.target === me &&
    (q.kind === 'checkWolf' || q.day === day && ['suspect', 'vote'].includes(q.kind)));
  const early = { VILLAGER: 0.53, WITCH: 0.29, GUARD: 0.075, HUNTER: 0.12 }[declared];
  const rate = early + Math.max(0, day - 1) * 0.108 + (alive.length <= 6 ? 0.08 : 0);
  return type === 'LAST_WORD' || reveal < rate || ((pk || challenged) && pressure < 0.52) ? declared : null;
}

// 假验只在当夜开始时仍在场的席位中抽签。不能读取真预的查验、夜间死因及最终身份。
// 预言家与冒认者使用完全相同的按夜次陈述方式。非狼人冒认者没有队友信息。
function reports(seed, view, declared) {
  if (declared !== 'SEER') return [];
  if (view.role === 'SEER') return view.privateInfo.checks;
  const prior = [], seen = new Set([view.selfSeat]);
  for (let day = 1; day <= view.day; day++) {
    for (const e of view.events) if (e.day < day && e.type === 'death') seen.add(e.seat);
    const random = draws(seed, view.selfSeat, 'report', day, 0);
    const seat = select(twelveSeats.filter(s => !seen.has(s)), s => random(s));
    if (!seat) continue;
    const red = !isWolf(view.role) ? 0.37 : view.privateInfo.teammates.includes(seat) ? 0.38 : 7 / 11;
    seen.add(seat);
    prior.push({ day, seat, wolf: random(20) < red });
  }
  return prior;
}

// 只接收实际选择公开的内容。语言变体的抽签与声明、行动和阵营使用不同的随机键。
function utter(signal, f) {
  const { declared, checks, asked, prior, target, move, campaign, withdraw } = signal;
  let text = '';
  if (declared) text += list(['我是', '我的身份是', '我这里是'], f(1)) + names[declared] + '。';
  for (const c of checks.slice(-4)) text += '第' + c.day + '夜我验了' + c.seat + '号，是' + (c.wolf ? '狼人' : '好人') + '。';
  if (campaign) return text + (withdraw ? list(['我退水。', '我退出竞选。'], f(2)) :
    list(['我想争警徽。', '希望大家把警徽给我。', '警徽我来拿，票型大家一起核对。'], f(3)));
  if (asked) text += asked + '号，' + list(['你为什么怀疑我？', '请把对我的疑点讲清楚。'], f(4));
  if (prior) text += '第' + prior.day + '天第' + prior.round + '轮我投了' + prior.target + '号。';
  if (!target) return text || '我需要再听一轮。';
  if (move === 'firm') return text + list(['我投', '我决定投', '这一轮我投'], f(5)) + target + '号。';
  if (move === 'soft') return text + '我倾向投' + target + '号。';
  if (move === 'suspect') return text + list(['我怀疑', '我更怀疑', '我现在怀疑'], f(6)) + target + '号。';
  if (move === 'query') return text + target + '号，' + list(['你现在最怀疑谁？', '请说清楚你的判断依据。'], f(7));
  return text + list(['我还没定票。', '把前后的话对起来再投。', '先听理由，我还在比较。'], f(8));
}

function publicSupport(view, table) {
  const weights = new Map();
  const put = (target, w) => weights.set(target, (weights.get(target) ?? 0) + w);
  for (const s of table.signals) {
    if (s.kind === 'checkWolf' || s.kind === 'checkGood') {
      put(s.target, s.kind === 'checkWolf' ? 2.2 : -1.85);
    } else if (s.day === view.day && view.alive.includes(s.actor)) {
      const w = ballotWeight(s.actor, view.sheriffSeat);
      put(s.target, w * ({ vote: 1.15, suspect: 0.8, trust: -0.6 }[s.kind] ?? 0));
    }
  }
  for (const [seat, target] of Object.entries(table.tentative)) if (+seat !== view.selfSeat) put(target, 0.6);
  if (view.pk) for (const target of Object.values(table.cast)) if (target) put(target, 0.4);
  return s => weights.get(s) ?? 0;
}

export function createTwelveWild(seed, variant = 'anchor') {
  if (!['anchor', 'shift'].includes(variant)) throw new Error('未知桌型');
  const shift = variant === 'shift', base = createTwelvePressure(seed);
  return input => {
    if (!isTwelve(input.counts)) throw new Error('只供十二人合成局');
    const type = input.options[0].actionType;
    if (!['DAY_VOTE', 'DAY_SPEAK', 'LAST_WORD', 'SHERIFF_SPEAK', 'SHERIFF_JOIN', 'WOLF_KING_PASS'].includes(type)) {
      return base(input);
    }
    const { view, table } = readWindow(input);
    const { selfSeat: me, privateInfo: info, role, alive, day, round, pk, pkSeats, sheriffSeat, options, limits } = view;
    const wolf = isWolf(role), card = persona(seed, variant, me, role);
    const submit = (actionType = type, data = {}, text = '根据已有公开信息选择。') => ({
      action: { actionType, actionData: typeof data === 'number' ? { targetSeat: data } : data,
        ...Object.fromEntries(Object.keys(limits).map(k => [k, text])) }
    });
    if (type === 'SHERIFF_JOIN') return submit(card.join ? type : 'SHERIFF_DECLINE');
    const voteRandom = draws(seed, me, 'voting', day, round);
    const support = publicSupport(view, table);
    const ally = s => s === me || info.teammates.includes(s);
    const blast = options.find(o => o.actionType === 'WOLF_KING_EXPLODE');
    if (blast && info.teammates.some(s => alive.includes(s))) {
      const chance = draws(seed, me, 'rush', day, round);
      const candidates = blast.targets.filter(s => !ally(s));
      const threat = s => ({ SEER: 6, WITCH: 4, GUARD: 2, HUNTER: -2 }[table.claims[s]] ?? 0) + (s === sheriffSeat ? 1.3 : 0);
      const target = select(candidates, s => threat(s) + 0.4 * gumbel(chance(s)));
      const seer = candidates.some(s => table.claims[s] === 'SEER');
      const rush = seer ? (shift ? 0.36 : 0.866) : (shift ? 0.085 : 0.31);
      const hurry = day === 1 ? rush :
        pk || support(me) > 1.4 ? 0.91 : seer ? 0.42 : 0.09;
      if (target && chance(20) < hurry) return submit(blast.actionType, target, '发动技能。');
    }
    if (type === 'WOLF_KING_PASS') return submit();
    const campaign = type === 'SHERIFF_SPEAK', last = type === 'LAST_WORD';
    const declared = disclosure(view, card, table), checks = reports(seed, view, declared);
    const f = draws(seed, me, 'form/' + type, day, round);
    if (campaign) {
      const withdraw = !view.sheriffPk && declared !== 'SEER' && voteRandom(20) < 0.57;
      return submit(type, view.sheriffPk ? {} : { withdraw }, utter({ declared, checks, campaign, withdraw }, f));
    }
    const available = type === 'DAY_VOTE' ? options[0].targets : pk ? pkSeats : alive;
    const pool = available.filter(s => s !== me);
    const known = s => info.checks.find(c => c.seat === s)?.wolf;
    const viable = pool.filter(s => known(s) !== false);
    const hostile = viable.filter(s => !ally(s));
    // 给说话者计算当前倾向时，复用现成票向策略。没有把该假想动作交给裁判。
    // 遗言发言者已出局，用已公开支持度代替不存在的投票窗口。
    const projected = () => base(type === 'DAY_VOTE' ? input : { ...view,
      options: [{ actionType: 'DAY_VOTE', targets: pool }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
      limits: { voteReason: 210 } });
    const lean = () => {
      if (!viable.length) return;
      const sure = viable.filter(s => known(s));
      if (sure.length) return select(sure, s => support(s) + voteRandom(s) * 0.12);
      const pledge = table.announced[me];
      if (pledge && viable.includes(pledge) && voteRandom(21) < 0.94) return pledge;
      const ownBlack = checks.findLast(c => viable.includes(c.seat) && c.wolf)?.seat;
      if (ownBlack && voteRandom(22) < 0.91) return ownBlack;
      const voters = alive.filter(s => !pk || !pkSeats.includes(s));
      const edge = voters.reduce((n, s) => n + (ally(s) ? 1 : -1) * ballotWeight(s, sheriffSeat), 0);
      // 有票权优势时，狼队参考公开票堆协调，公开打平者共用预先约定的无身份抽签。
      if (wolf && edge > 0 && hostile.length) {
        const common = draws(seed, 0, 'block', day, round);
        return select(hostile, s => support(s) + common(s) * 0.08);
      }
      const top = select(viable, s => support(s) + 0.08 * voteRandom(s));
      const pass = top && support(top) > 0;
      const rally = shift ? 0.38 : 0.73;
      if (pass && voteRandom(23) < Math.min(0.95, rally + support(top) * 0.052) &&
        (!ally(top) || voteRandom(24) < (shift ? 0.52 : 0.8))) return top;
      if (!last) {
        const aim = projected().action.actionData.targetSeat;
        if (viable.includes(aim)) return aim;
      }
      return select(hostile.length ? hostile : viable, s => support(s) + gumbel(voteRandom(s)));
    };
    const target = lean();
    if (type === 'DAY_VOTE') return target ? submit(type, target) : submit('DAY_VOTE_ABSTAIN');
    const question = table.signals.findLast(s => s.target === me &&
      (s.kind === 'checkWolf' || s.day === day && ['vote', 'suspect'].includes(s.kind)));
    const asked = voteRandom(25) < 0.65 ? question?.actor : null;
    const prior = asked && voteRandom(26) < 0.5 ? table.ballots.findLast(b => b.actor === me && b.target) : null;
    const move = voteRandom(27);
    const mode = pk || last ? 'suspect' : move < 0.093 ? 'firm' : move < 0.127 ? 'soft' :
      move < 0.74 ? 'suspect' : move < 0.89 ? 'query' : 'wait';
    return submit(type, {}, utter({ declared, checks, asked, prior, target, move: mode }, f));
  };
}
