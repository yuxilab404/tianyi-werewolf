import { isWolf, isTwelve } from './board.mjs';
import { wolfStatus } from './commitments.mjs';
import { comparisonBallots } from './stance-evidence.mjs';

// 一张票在这里只是一条估计线索。试算绝不改写票型、出局结果或本轮行动。
// 同轮投给同一人的票一起移除，避免把几张等价的票中恰好排第一张说成关键票。
export function ballotImpact(view, table, estimates, recompute) {
  if (view.pk || isWolf(view.role)) return;
  const eligible = comparisonBallots(table).filter(b => b.day < view.day && b.target &&
    b.actor !== view.selfSeat && b.actor !== b.target && !(isTwelve(view.counts) && b.round !== 1));
  const groups = new Map();
  for (const b of eligible) {
    const key = [b.target, b.day, b.round].join('/');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const cache = new Map();
  return (target, other) => {
    if (target === other || ![target, other].every(seat => view.alive.includes(seat) &&
        seat !== view.selfSeat && wolfStatus(estimates[seat]) === null)) return;
    const gap = values => values[target].wolf - values[other].wolf;
    const before = gap(estimates);
    if (!(before > 0)) return;
    let best;
    for (const group of groups.values()) {
      if (group[0].target !== target) continue;
      if (!cache.has(group)) {
        const omitted = new Set(group.map(b => b.eventIndex));
        const ballots = table.ballots.filter(b => !omitted.has(b.eventIndex));
        if (table.ballots.length - ballots.length !== group.length) continue;
        cache.set(group, recompute({ ...table, ballots }));
      }
      const after = gap(cache.get(group));
      // 以一个百分点为最低解释精度，避免对浮点尾差或很弱的影响过度解读。
      if (!Number.isFinite(after) || before - after < 0.01 || best && after >= best.after) continue;
      best = { target, other, before, after, rows: group.map(({ actor, target, day, round, eventIndex }) =>
        ({ actor, target, day, round, eventIndex })) };
    }
    return best;
  };
}

// 计算相对怀疑的方向，不从未获准的判断推导新的发言对象。
export function contrastAnswer(plan, pair, sources, ballots) {
  const { target, stance } = plan;
  if (!target || stance?.suspicion !== target || !pair.includes(target) || pair.length !== 2 ||
      !pair.every(seat => stance.suspicionSeats?.includes(seat))) return;
  const other = pair.find(seat => seat !== target);
  const trial = other && sources?.ballotImpact?.(target, other);
  if (!trial) return;
  const { rows, before, after } = trial;
  const { day, round } = rows[0];
  const refs = rows.map(b => b.eventIndex);
  const when = '第' + day + '天' + (round === 1 ? '首投' : '复投');
  const actors = rows.map(b => b.actor + '号').join('、');
  const singular = rows.length === 1;
  const vote = actors + (singular ? '投了' : '都投了') + target + '号';
  const fact = when + vote;
  const opinion = '比起' + other + '号，我更怀疑' + target + '号。';
  // 对称席位的边际在求和时可能只差浮点尾数。保留试算原值，口头排序不引用尾差。
  const change = after > 1e-12 ? '两人的差距会缩小' : '我就不会把' + target + '号排在' + other + '号前面';
  const reason = '不把' + actors + (singular ? '这票' : '这几票') + '算作线索，' + change + '。';
  const cast = actor => ballots.find(b => b.day === day && b.round === round && b.actor === actor);
  const a = cast(target), b = cast(other);
  let detail = fact;
  if (a?.target && a.target === b?.target) {
    refs.push(a.eventIndex, b.eventIndex);
    detail = when + target + '号和' + other + '号都投了' + a.target + '号，' + vote;
  }
  const shared = stance.drivers.every(d =>
    ['estimate', 'ballot', 'predicted-support', 'shared-source'].includes(d));
  return { kind: 'comparison', fact, eventIndices: [...new Set(refs)], suspicion: target,
    impact: { target, other, day, round, before, after, omitted: rows.map(r => r.eventIndex) },
    shared, text: [...new Set([detail + '。' + opinion + reason, fact + '。' + opinion + reason])] };
}
