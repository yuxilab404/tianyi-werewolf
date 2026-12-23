import { interpret } from './language.mjs';

// 用原事件位置关联证据，审计和公开文本都不复制玩家原话。
export function readTable(view) {
  const { day, selfSeat } = view;
  const events = view.events.filter(e => e.day <= day);
  const { statements, intents, claims } = interpret(events);
  const direct = new Map();
  for (const s of statements) {
    if (s.speaker !== s.actor || s.scope === 'claim') continue;
    if (s.mode !== 'direct' && !(s.kind === 'vote' && s.mode === 'denied')) continue;
    if (!direct.has(s.eventIndex)) direct.set(s.eventIndex, []);
    direct.get(s.eventIndex).push(s);
  }
  const ballots = [];
  const promises = new Map();
  const positions = new Map();
  const latest = new Map();
  const checks = new Map();
  let lastDay;
  let lastRound;
  for (const [eventIndex, e] of events.entries()) {
    if (e.day !== lastDay || e.round != null && lastRound != null && e.round !== lastRound) {
      promises.clear();
      if (e.day !== lastDay) lastRound = null;
    }
    lastDay = e.day;
    if (e.round != null) lastRound = e.round;
    const actor = e.seat;
    if (e.type === 'vote') {
      ballots.push({ day: e.day, round: e.round, actor, target: e.target,
        promised: promises.get(actor) ?? null, eventIndex });
      promises.delete(actor);
      positions.delete(actor);
      if (e.day === day) latest.set(actor, e.target);
    }
    for (const { kind, target, mode } of direct.get(eventIndex) ?? []) {
      const item = { actor, target, kind, eventIndex, day: e.day };
      if (kind === 'withdraw' || mode === 'denied') {
        if (!target || target === promises.get(actor)) promises.delete(actor);
        if (!target || target === positions.get(actor)?.target) positions.delete(actor);
        if (!target || target === latest.get(actor)) latest.delete(actor);
      } else if (target && target !== actor) {
        if (kind === 'vote') {
          promises.set(actor, target);
          latest.delete(actor);
        }
        if (['vote', 'suspect', 'trust'].includes(kind)) positions.set(actor, item);
        if (kind === 'checkWolf' || kind === 'checkGood') checks.set(`${actor}-${target}`, item);
      }
    }
  }
  const signals = [...positions.values(), ...checks.values()].filter(s => s.actor !== selfSeat);
  const announced = {};
  for (const s of promises.keys()) {
    if (lastDay === day && intents[s]) announced[s] = intents[s];
  }
  return { events, ballots, claims, signals, announced, cast: Object.fromEntries(latest) };
}

// 只预测当前可投票的其他玩家。复投才沿用当日实际票向，新的直接意向优先。
export function predictVotes({ alive, selfSeat, pk }, { announced, cast }, ballotTargets) {
  const predictions = {};
  for (const s of alive) {
    if (s === selfSeat || (pk && ballotTargets.includes(s))) continue;
    const target = announced[s] ?? (pk ? cast[s] : null);
    if (target && ballotTargets.includes(target)) predictions[s] = target;
  }
  return predictions;
}
