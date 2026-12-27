import { resolveBallot } from './consequences.mjs';

// 这里只构造假设，不更新公开票意或身份估计。一个人只填一格，实投优先。
// 核对预测来源，避免把竞选、遗言、转述、条件或旧轮次当成本轮方向。
function currentDirection(view, table, listener, sources) {
  const { actor, state, unverifiedAt } = listener;
  if (!['unknown', 'announced', 'tentative'].includes(state)) return;
  const reason = sources.forecast?.(actor);
  if (!reason || !['announced', 'tentative'].includes(reason.source) ||
      reason.day !== view.day || reason.round !== 1 || reason.target === actor ||
      sources.prediction?.(actor) !== reason.target ||
      (state !== 'unknown' && listener.target !== reason.target) ||
      (unverifiedAt != null && reason.eventIndex !== unverifiedAt)) return;
  const at = table.events.findIndex((e, i) => (table.eventIndices?.[i] ?? i) === reason.eventIndex);
  const e = table.events[at];
  if (e?.type !== 'speech' || e.lastWord || e.sheriff || e.seat !== actor ||
      e.day !== view.day || (e.round ?? 1) !== 1 || table.voteRevisions?.[actor] >= reason.eventIndex) return;
  if (table.events.slice(at + 1).some(o => o.type === 'speech' && o.seat === actor && !o.sheriff)) return;
  return reason;
}

// 末位时比较一个对本席不利的分支。只在已有两边方向的情况下做压力测试，
// 其余未定票都落向本席。这个分支只用来选择争取对象，不能当成实际票数。
export function defenseAppeal(view, plan, table, window, scenario, listeners, sources, allowTie = false) {
  const { selfSeat: self, alive, counts, sheriffSeat } = view;
  const { targets, abstain } = window;
  const { target } = plan;
  if (view.pk || !plan.lastSpeaker || !targets.includes(self) || !targets.includes(target)) return;
  const forecast = {}, uncertain = [];
  // 常规争票的 assumed 未经本分支的原话复核，不能直接算作支持票。
  const ballots = { ...scenario.cast, [self]: target };
  const supporters = [], opponents = [];
  for (const listener of listeners) {
    const { actor } = listener;
    if (listener.state === 'cast') continue;
    if (listener.state === 'abstain' && abstain) {
      ballots[actor] = null;
      continue;
    }
    const reason = currentDirection(view, table, listener, sources);
    if (reason && targets.includes(reason.target)) {
      forecast[actor] = reason;
      ballots[actor] = reason.target;
      if (actor !== target && reason.target === self) opponents.push(listener);
      if (reason.target === target) supporters.push(actor);
    } else {
      uncertain.push(actor);
      ballots[actor] = self;
    }
  }
  if (!opponents.length || !supporters.length) return;
  const resolve = votes => resolveBallot({ counts, alive, sheriffSeat, targets, abstain,
    missed: scenario.missed, ballots: votes });
  const before = resolve(ballots);
  if (!before.leaders.includes(self) || !['pk', 'exile'].includes(before.kind)) return;
  const risk = result => result.exile === self ? 2 : Number(result.kind === 'pk' && result.leaders.includes(self));
  // 对现有意向只做逐席替换，比较其它人投法完全相同的两次结算。
  const hold = supporters.filter(s => risk(resolve({ ...ballots, [s]: self })) > risk(before));
  const choices = [];
  for (const { actor, asked, state } of opponents) {
    const after = resolve({ ...ballots, [actor]: target });
    // 只够保平时，要求对方真有可核实的反向表态，不能仅凭模型猜测升级本席倾向。
    const tie = allowTie && ['announced', 'tentative'].includes(state) && before.exile === self && after.kind === 'pk' &&
      after.leaders.includes(self) && after.leaders.includes(target);
    if (after.exile === target || tie) choices.push({ actor, asked, after, tie, tentative: state === 'tentative' });
  }
  const best = choices.sort((a, b) => Number(a.tie) - Number(b.tie) || Number(b.asked) - Number(a.asked) ||
    (allowTie && Number(b.tentative) - Number(a.tentative)) ||
    b.after.highest - a.after.highest || a.actor - b.actor)[0];
  if (!best) return;
  const { actor, after } = best;
  const { [actor]: from, ...otherVotes } = ballots;
  return { forecast, uncertain, hold,
    selection: { actors: [actor], target, from: { [actor]: from }, otherVotes, before, after } };
}
