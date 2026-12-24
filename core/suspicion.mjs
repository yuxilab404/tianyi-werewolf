import { isWolf } from './board.mjs';

const negative = new Set(['suspect', 'vote', 'checkWolf']);

// 说出怀疑对象时附带的公开理由。只引用经公开引用核验的发言、票型和翻牌。
// 找不到具体事实时直说没有硬证据，不把估计值说成证据。
export function suspicionBasis(view, plan, evidence) {
  const { target } = plan;
  const { selfSeat, day } = view;
  const signals = (evidence.signals ?? []).filter(s => negative.has(s.kind));
  const cleared = new Set(plan.reports?.filter(c => !c.wolf).map(c => c.seat));
  const attack = signals.findLast(s => s.actor === target && cleared.has(s.target));
  if (attack) return { kind: 'against-check', refs: [attack.eventIndex],
    basis: [`${target}号质疑过${attack.target}号，那是我验出的好人。`, `${target}号质疑我验的好人。`] };

  const flipped = new Set(evidence.events.filter(e => e.type === 'reveal' && !isWolf(e.role)).map(e => e.seat));
  const ballot = evidence.ballots?.findLast(b => b.actor === target && flipped.has(b.target));
  if (ballot) return { kind: 'voted-good', refs: [ballot.eventIndex],
    basis: [`第${ballot.day}天${target}号投了${ballot.target}号，${ballot.target}号已翻牌是好人。`,
      `${target}号投过已翻牌的好人${ballot.target}号。`] };

  // 夜里出局的多半是好人，投过他的人值得追问。毒药也能带走狼，所以只陈述先后，不断言身份。
  const lost = new Set(evidence.events.filter(e => e.type === 'death' && e.phase === 'night').map(e => e.seat));
  const chased = evidence.ballots?.findLast(b => b.actor === target && lost.has(b.target));
  if (chased) return { kind: 'voted-lost', refs: [chased.eventIndex],
    basis: [`第${chased.day}天${target}号投了${chased.target}号，${chased.target}号后来夜里出局。`,
      `${target}号投过夜里出局的${chased.target}号。`] };

  const today = signals.filter(s => s.target === target && s.day === day && s.actor !== selfSeat);
  const actors = [...new Set(today.map(s => s.actor))].sort((a, b) => a - b);
  if (actors.length) {
    const named = actors.slice(0, 3).map(s => s + '号').join('、') + (actors.length > 3 ? `等${actors.length}人` : '');
    return { kind: 'shared', refs: [...new Set(today.map(s => s.eventIndex))],
      basis: [`${named}今天质疑过${target}号，我听下来也有同样的怀疑。`, `${named}也质疑${target}号。`] };
  }
  return { kind: 'comparison', refs: [],
    basis: ['这是比较各家发言和票型后的判断，还没有硬证据。', '目前没有硬证据。'] };
}

// 同一轮里有多少人把矛头指向本席。只用来决定要不要自保，不能据此公开指称某人。
export function pressureOn(view, { signals = [], announced = {}, tentative = {} }) {
  const { selfSeat, day, alive } = view;
  const direct = signals.filter(s => s.target === selfSeat && s.day === day && negative.has(s.kind)).map(s => s.actor);
  const aimed = alive.filter(s => (announced[s] ?? tentative[s]) === selfSeat);
  return [...new Set([...direct, ...aimed])].filter(s => s !== selfSeat && alive.includes(s)).sort((a, b) => a - b);
}

// 四分之一的存活席位同时施压，再加上跟票就可能出局。至少两人，单人质疑仍可正常回应。
export const underFire = ({ alive }, pressedBy) => (pressedBy?.length ?? 0) >= Math.max(2, Math.ceil(alive.length / 4));
