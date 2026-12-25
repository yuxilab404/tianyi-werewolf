import { isTwelve, isWolf } from './board.mjs';
import { wolfStatus } from './commitments.mjs';
import { earlyPressure } from './early-pressure.mjs';
import { suspicionBasis } from './suspicion.mjs';

// 只摘录本轮实际候选的比较项。own 是原估值里的身份与出局收益，support 是预测票数。
// 不还原估值公式，也不把自定义排序、浮点尾差或回答问题的需要当成身份证据。
function compare(plan, sources, evidence) {
  const rows = Object.hasOwn(sources, 'compare') ? sources.compare() : [];
  const [first, next] = rows;
  const result = { alternatives: [], ties: [], drivers: [] };
  if (!first || first.target !== plan.target) return result;
  result.alternatives = rows.slice(0, 2).map(({ target, score, own, support }) =>
    ({ target, score, own, support }));
  if (!next) return result;
  const others = rows.slice(1).filter(row => row.target != null);
  result.ties = others.filter(row => row.score === first.score).map(row => row.target);
  const { drivers } = result;
  if (result.ties.length) drivers.push(sources.tied?.() ? 'seat-order' : 'score-tie');
  if (first.support > next.support) drivers.push('predicted-support');
  if (first.score > next.score && others.length &&
      others.every(row => first.score > row.score && first.own > row.own)) {
    drivers.push('estimate');
  } else if (first.score > next.score && others.length &&
      others.every(row => first.score > row.score && first.support === row.support)) {
    drivers.push('valuation');
  }
  // 同一次公开定向既能成为身份线索，又可能是预测票的来源。只标记重叠，不再添加一条论据。
  if (first.support > 0) {
    const overlap = (evidence.signals ?? []).filter(s => s.target === first.target && s.kind === 'vote' &&
      evidence.announced?.[s.actor] === first.target && sources.prediction?.(s.actor) === first.target);
    if (overlap.length) {
      drivers.push('shared-source');
      result.sharedRefs = overlap.map(s => s.eventIndex);
    }
  }
  return result;
}

function claimRefs(evidence, actors) {
  return actors.map(actor => evidence.statements?.findLast(s => s.actor === actor && s.actor === s.speaker &&
    s.kind === 'claim' && s.mode === 'direct' && s.role === evidence.claims[actor])?.eventIndex)
    .filter(Number.isInteger);
}

function conflict(negative, positive, name) {
  const subject = name(negative.target);
  return {
    kind: 'conflict', reportTarget: negative.target, refs: [negative.eventIndex, positive.eventIndex],
    basis: [`${name(negative.actor)}报${subject}查杀，${name(positive.actor)}却报同一人金水，两种说法冲突。`,
      `${name(negative.actor)}报${subject}查杀，${name(positive.actor)}报${subject}金水。`],
    condition: ['若有人撤回报验，我会重新核对另一方的说法。', '撤回报验后再核对。'],
  };
}

function verifiedPoint(plan, evidence, counts) {
  const { target, point, self } = plan;
  const signals = evidence.signals ?? [];
  const signal = (kind, actor, seat) =>
    signals.find(s => s.kind === kind && s.actor === actor && s.target === seat);
  const name = seat => seat === self ? '我' : seat + '号';
  const accusation = signal('checkWolf', point?.by, target);
  if (point?.kind === 'conflict' && accusation) {
    const defense = signal('checkGood', point.against, target);
    if (defense) return conflict(accusation, defense, name);
  }
  if (point?.kind === 'switch') {
    const ballot = evidence.ballots.find(b => b.eventIndex === point.eventIndex &&
      b.actor === target && b.promised && b.promised !== b.target && Number.isInteger(b.promiseEventIndex));
    if (ballot) {
      const when = `第${ballot.day}天` + (ballot.round === 1 ? '首投' : ballot.round === 2 ? '复投' : '');
      const cast = ballot.target ? '投了' + name(ballot.target) : '弃票';
      return {
        kind: 'switch', refs: [ballot.promiseEventIndex, ballot.eventIndex],
        basis: [`${target}号${when}说投${name(ballot.promised)}，实际${cast}，我想核对改票的理由。`,
          `${target}号${when}说投${name(ballot.promised)}，实际${cast}。`],
        condition: ['如果有新证据能解释改票，我会重新考虑。', '改票有理由我再考虑。'],
      };
    }
  }
  if (point?.kind === 'accused' && accusation) return {
    kind: 'accused', refs: [accusation.eventIndex],
    basis: [`${name(point.by)}报过${target}号查杀，这条说法需要核对。`,
      `${name(point.by)}报过${target}号查杀。`, `${name(point.by)}报${target}查杀`],
    condition: ['若查验说法被撤回或出现反证，我会重新评估。', '报验有误我再考虑。'],
  };
  // 只按有效报验和同一人仍在生效的明确表态核对。条件票不能与金水构成矛盾。
  const other = evidence.announced?.[target];
  const good = other && signal('checkGood', target, other);
  const vote = other && signal('vote', target, other);
  if (good && vote) return {
    kind: 'vote-against-report', reportTarget: other, refs: [good.eventIndex, vote.eventIndex],
    basis: [`${target}号报${name(other)}金水，又说要投${name(other)}，我想核对这两句话。`,
      `${target}号报${name(other)}金水，却说要投${name(other)}。`],
    condition: ['若能解释为什么要投自己的金水，我会重新考虑。', '解释清楚我再判断。'],
  };
  // 当被选中的是报验者，仍须说明双方在谁身上有分歧。冲突本身不能判定哪方说假话。
  for (const report of signals) {
    if (report.actor !== target || !['checkGood', 'checkWolf'].includes(report.kind)) continue;
    const opposite = report.kind === 'checkGood' ? 'checkWolf' : 'checkGood';
    const rival = signals.find(s => s.actor !== target && s.kind === opposite && s.target === report.target);
    if (rival) return report.kind === 'checkWolf' ? conflict(report, rival, name) : conflict(rival, report, name);
  }
  if (point?.kind === 'rival' && evidence.claims[target] === 'SEER' && evidence.claims[point.rival] === 'SEER') {
    return {
      kind: 'rival', refs: claimRefs(evidence, [target, point.rival]),
      basis: [`${target}号和${name(point.rival)}都自称预言家，还要核对各自的报验。`,
        `${target}号和${name(point.rival)}都自称预言家。`],
      condition: isTwelve(counts) ? ['若有人撤回预言家声明，我会重新核对报验。', '撤回身份再评估。'] :
        ['若有人退水，我会重新核对报验。', '有人退水再评估。'],
    };
  }
  if (plan.rivals?.includes(target) || plan.response?.kind === 'checkWolf' && plan.response.actor === target ||
      plan.contrary?.actor === target) {
    // 回应栏目已给出本席批准的身份和报验。这里不再复制原话或补充技能信息。
    const refs = plan.rivals?.includes(target) ? claimRefs(evidence, [target]) :
      [plan.contrary?.actor === target ? plan.contrary.eventIndex : plan.response.eventIndex];
    return { kind: 'contested-report', refs,
      condition: ['若对方更正说法，我会重新评估。', '对方更正后再判断。'] };
  }
}

function doubt(view, plan, evidence, commits) {
  const { target } = plan;
  const { kind, refs, basis } = suspicionBasis(view, plan, evidence);
  return {
    strength: commits ? 'lean' : 'attention', grounds: kind, evidenceRefs: refs, basis,
    condition: [`若${target}号的投票和公开理由能对上，我会重新考虑。`, `${target}号言票相符我再评估。`],
  };
}

// 并列首位只有两三席且明显高于其他人时，说清范围。全桌都分不开时不靠轮序凑名单。
function shortlistFor(view, plan, ties, sources) {
  if (!Object.hasOwn(sources, 'estimate')) return;
  const wolf = isWolf(view.role);
  const list = [plan.target, ...ties].sort((a, b) => a - b);
  if (list.length > 3) return;
  const others = view.alive.filter(s => s !== view.selfSeat && !list.includes(s));
  // 狼人知道底牌，不能拿狼面比较。名单里有同伴就不说范围。
  if (wolf) return others.length && list.every(s => wolfStatus(sources.estimate(s)) !== true) ? list : undefined;
  const lowest = Math.min(...list.map(s => sources.estimate(s)?.wolf ?? 0));
  if (others.length && others.every(s => lowest > sources.estimate(s)?.wolf)) return list;
}

// 只批准当前普通发言可说出的强度和依据。比较记录与来源下标留给审计。
export function assessStance(view, plan, evidence, sources = {}) {
  const { target, point } = plan;
  const stance = { topicSeat: null, strength: 'none', drivers: [], alternatives: [], ties: [],
    pledge: null, evidenceRefs: [] };
  if (plan.actionType !== 'DAY_SPEAK' || plan.defense || view.pk || !target || target === view.selfSeat ||
      !view.alive.includes(target) || point?.kind === 'opening') return stance;
  if (plan.committed && (plan.checkedWolf || point?.kind === 'revealed' && point.wolf)) {
    return { ...stance, strength: 'pledge', topicSeat: target, pledge: target,
      drivers: [plan.checkedWolf ? 'checked-wolf' : 'revealed-wolf'] };
  }

  Object.assign(stance, compare(plan, sources, evidence));
  const { drivers } = stance;
  const known = Object.hasOwn(sources, 'estimate');
  // 阵营放逐收益不等于狼嫌。只有面向好人的估值比较可以回答“最怀疑谁”。
  if (!isWolf(view.role) && drivers.includes('estimate') && known) {
    const belief = sources.estimate(target)?.wolf;
    if (view.alive.every(s => s === target || s === view.selfSeat || belief > sources.estimate(s)?.wolf)) {
      stance.suspicion = target;
    }
  }
  // 狼人照平民的习惯说出怀疑对象，否则不点名本身就暴露阵营。目标取自已选行动，绝不点同伴。
  if (isWolf(view.role) && known && !stance.ties.length && wolfStatus(sources.estimate(target)) !== true) {
    stance.suspicion = target;
    stance.fiction = { kind: 'suspicion', seat: target };
  }
  // 末位发言之后没有补充的机会，被问到票向也要给方向。
  const commits = stance.suspicion === target && (plan.lastSpeaker ||
    plan.questions?.some(q => q.topics.includes('plan') || q.topics.includes('suspicion')) || false);
  const proof = verifiedPoint(plan, evidence, view.counts);
  const knownGood = !isWolf(view.role) && Object.hasOwn(sources, 'estimate') &&
    wolfStatus(sources.estimate(target)) === false;
  if (knownGood || point?.kind === 'revealed' && !point.wolf) {
    return { ...stance, drivers: [...drivers, 'counterevidence'], basis: ['我没有足够依据指认别人。'] };
  }
  if (proof && (!stance.ties.length || point?.kind === 'conflict')) {
    const { kind, refs, basis, condition } = proof;
    const strength = commits || plan.lean && kind !== 'conflict' ? 'lean' : 'attention';
    return { ...stance, topicSeat: target, strength, drivers: [...drivers, kind],
      evidenceRefs: [...new Set(refs)], ...(proof.reportTarget && { reportTarget: proof.reportTarget }),
      ...(basis && { basis }), condition };
  }
  if (stance.ties.length || plan.tied) {
    const shortlist = shortlistFor(view, plan, stance.ties, sources);
    if (shortlist && isWolf(view.role)) stance.fiction = { kind: 'shortlist', seats: shortlist };
    if (shortlist) return { ...stance, shortlist, basis: ['他们的疑点差不多，我还分不出先后。', '疑点相近，还分不开。'] };
    return { ...stance, basis: ['现有信息不足以区分并列候选。', '候选暂时难分。'] };
  }
  if (stance.suspicion === target || (drivers.includes('estimate') || drivers.includes('valuation')) && !isWolf(view.role)) {
    const early = earlyPressure(view, target, evidence, sources);
    if (early) {
      const group = early.targets.map(seat => seat + '号').join('、');
      return { ...stance, topicSeat: target, strength: 'lean', drivers: [...drivers, 'early-pressure'],
        earlyPressure: early, evidenceRefs: [early.eventIndex],
        basis: [`${target}号点名怀疑${group}时，这几位本轮都还没发言。我觉得这个判断下得早。`,
          `${target}号点名怀疑${group}时，这几位本轮还没开口。`],
        condition: [`若${target}号当时的判断有能核实的依据，我会重新考虑。`, '点名有据我再考虑。'] };
    }
    return { ...stance, topicSeat: target, ...doubt(view, plan, evidence, commits) };
  }
  if (drivers.includes('predicted-support')) {
    return { ...stance, basis: ['我只能估计票会往哪走，还缺能区分身份的依据。', '票向不能证明身份。'] };
  }
  return { ...stance, basis: ['我还缺能区分身份的依据。', '依据不足。'] };
}
