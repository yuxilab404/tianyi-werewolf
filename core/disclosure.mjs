import { boardSize, isSeatNumber, isWolf } from './board.mjs';
import { underFire } from './suspicion.mjs';

const publicSpeech = type => type === 'DAY_SPEAK' || type === 'LAST_WORD' || type === 'SHERIFF_SPEAK';
const visible = (entry, view, size) => Number.isSafeInteger(entry.day) && entry.day > 0 &&
  entry.day <= view.day && isSeatNumber(entry.seat, size);

// 本人各晚的查验并列。去掉重复记录和旁注，不把原始私有信息交给渲染器。
function reportsFor(view, checks) {
  const size = boardSize(view.counts);
  const seats = new Map();
  const nights = new Map();
  for (const check of checks) {
    const { day, seat, wolf } = check;
    if (!visible(check, view, size) || seat === view.selfSeat || typeof wolf !== 'boolean') continue;
    if (seats.has(seat) && seats.get(seat) !== wolf || nights.has(day) && nights.get(day).seat !== seat) {
      throw new Error('查验结果冲突');
    }
    seats.set(seat, wolf);
    nights.set(day, { day, seat, wolf });
  }
  return [...nights.values()].sort((a, b) => a.day - b.day);
}

// 短句和旧版审计使用主查验。发言的完整结果由 reports 单独保存。
export function selectReport(view, { actionType }, checks) {
  if (view.role !== 'SEER' || !publicSpeech(actionType)) return;
  return focus(view, reportsFor(view, checks));
}

function focus({ alive }, reports, target) {
  return reports.findLast(c => c.wolf && c.seat === target && alive.includes(c.seat)) ??
    reports.findLast(c => c.wolf && alive.includes(c.seat)) ?? reports.at(-1);
}

function potionReports(view) {
  const size = boardSize(view.counts);
  return (view.privateInfo.potions ?? []).filter(p => visible(p, view, size) &&
    (p.kind === 'save' || p.kind === 'poison')).map(({ day, seat, kind }) => ({ day, seat, kind }))
    .sort((a, b) => a.day - b.day);
}

// 狼人对外沿用平民的说法。只看公开记录是否容得下，不读队友、刀口等私有信息。
// 已经公开过其他身份、本席已翻牌或平民名额已全部翻开时，继续认民会自相矛盾。
function mayPoseAsVillager({ selfSeat, counts }, { claims, events }) {
  const revealed = events.filter(e => e.type === 'reveal');
  const villagers = new Set(revealed.filter(e => e.role === 'VILLAGER').map(e => e.seat));
  return (claims?.[selfSeat] ?? 'VILLAGER') === 'VILLAGER' && !revealed.some(e => e.seat === selfSeat) &&
    villagers.size < counts.VILLAGER;
}

export function disclosure(view, plan, evidence, checks) {
  const { role, selfSeat, counts } = view;
  const last = plan.actionType === 'LAST_WORD';
  const speech = publicSpeech(plan.actionType);
  const result = {};
  const claims = evidence.claims ?? {};
  const rivals = counts?.[role] === 1 ? Object.keys(claims).map(Number)
    .filter(seat => seat !== selfSeat && claims[seat] === role) : [];
  const challenged = last || plan.defense || plan.response?.kind === 'checkWolf' || rivals.length > 0 ||
    underFire(view, plan.pressedBy);
  if (role === 'SEER') {
    if (speech) {
      result.identity = role;
      result.reports = reportsFor(view, checks);
      const report = focus(view, result.reports, plan.target);
      if (report) result.report = report;
    }
  } else if (speech && role === 'VILLAGER') {
    result.identity = role;
  } else if (speech && isWolf(role) && mayPoseAsVillager(view, evidence)) {
    result.identity = 'VILLAGER';
    // 单列虚构说法，供审计区分。真实身份只取自 view.role。
    result.fiction = { kind: 'identity', role: 'VILLAGER' };
  } else if (speech && (['WITCH', 'HUNTER'].includes(role) || role === 'GUARD' && counts?.GUARD > 0) &&
      (challenged || claims[selfSeat] === role)) {
    result.identity = role;
    if (role === 'WITCH' && challenged) {
      const potions = potionReports(view);
      if (potions.length) result.potions = potions;
    }
    // 空守没有可公开的守护目标。
    if (role === 'GUARD' && challenged) {
      const size = boardSize(counts);
      const guards = (view.privateInfo.guards ?? []).filter(g => visible(g, view, size))
        .map(({ day, seat }) => ({ day, seat })).sort((a, b) => a.day - b.day);
      if (guards.length && new Set(guards.map(g => g.day)).size === guards.length) result.guards = guards;
    }
    if (role === 'HUNTER' && last) {
      const event = evidence.events.findLast(e => e.type === 'hunterResult' && e.seat === selfSeat);
      if (event) result.hunt = { outcome: event.outcome, target: event.target };
    }
  }
  if (rivals.length && (result.identity || role === 'SEER')) {
    result.rivals = rivals;
    result.rivalRole = role;
  }
  return result;
}
