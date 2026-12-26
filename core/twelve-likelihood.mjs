import { standardTwelve as counts, twelveSeats as seats, isWolf } from './board.mjs';
import { reportSources } from './evidence.mjs';

// 十二人局的非个人合计。来源、样本和计数单位见 ADR-0029。
// 列依次为未报、预、女、猎、民、守。白狼王单列，其余人按本身份计。
const kinds = ['none', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER', 'GUARD'];
const live = {
  WOLF: [232, 8, 3, 1, 49, 1], WHITE_WOLF_KING: [97, 0, 0, 0, 2, 0],
  SEER: [2, 109, 0, 0, 0, 0], WITCH: [43, 0, 69, 0, 2, 0],
  HUNTER: [62, 0, 0, 49, 3, 0], GUARD: [57, 0, 0, 0, 12, 29], VILLAGER: [104, 0, 0, 0, 306, 0],
};
// 被放逐后的十二人样本少，与 ADR-0021 的八人合计相加。守卫只有十二人样本，白狼王与普狼合用。
const exiledWolf = [216, 20, 0, 1, 88, 1];
const exile = {
  WOLF: exiledWolf, WHITE_WOLF_KING: exiledWolf,
  SEER: [0, 83, 0, 0, 0, 0], WITCH: [13, 0, 96, 0, 1, 0],
  HUNTER: [10, 0, 0, 27, 2, 0], GUARD: [1, 0, 0, 0, 0, 8], VILLAGER: [43, 0, 0, 0, 204, 0],
};
// 每项为 [选中, 可选]。先写行动者阵营，再写目标阵营，w 为狼、g 为好人。
const picks = {
  suspect: { ww: [42, 452], wg: [233, 1491], gw: [335, 1576], gg: [318, 3033] },
  trust: { ww: [21, 148], wg: [71, 516], gw: [36, 451], gg: [158, 946] },
  vote: { ww: [46, 411], wg: [204, 1391], gw: [278, 1387], gg: [304, 2697] },
};
// 真预报验 130 次全部属实。狼对好人报验 11 次，其中 7 次报狼。狼对同伴报验没有样本，按各半。
const honest = smooth(130, 130);
const wolfOnGood = smooth(7, 11);
// 女巫救到狼与救到好人的单席频率之比。
const savedWolf = ((7 + 0.5) / 195) / ((42 + 0.5) / 341);

// 以下三项沿用同一份留出评测选定的取值，不在本仓库重新调参。
const temperature = 1.6;
const choiceScale = 0.25;
const claimMix = 0.45;

export const twelveInferenceMethod = 'twelve-factorized-v3';
export const villagerCalibration = 'twelve-villager-v1';

function smooth(hit, total) {
  return (hit + 0.5) / (total + 1);
}

const claimRates = table => {
  const rates = Object.fromEntries(Object.entries(table).map(([role, row]) => {
    const total = row.reduce((sum, n) => sum + n, 0);
    return [role, row.map(n => (n + 0.5) / (total + 0.5 * kinds.length))];
  }));
  // 自称神职时混入全桌的边际率，单凭一句话不能把某个身份压到近乎不可能。
  // 好人假跳也要保留。只给本身份和狼混入时，真实局面上的误差更大（ADR-0029）。
  const size = seats.length;
  const base = kinds.map((_, i) => Object.entries(counts).reduce((sum, [role, n]) => sum + n * rates[role][i], 0) / size);
  return Object.fromEntries(Object.entries(rates).map(([role, row]) => [role, row.map((rate, i) =>
    kinds[i] === 'none' || kinds[i] === 'VILLAGER' ? rate : (1 - claimMix) * rate + claimMix * base[i])]));
};
const liveRates = claimRates(live);
const exileRates = claimRates(exile);

// 只看当时确认的具体身份。查验只确定阵营，转述、对跳和退水都不占名额。
// 出局不返还开局名额。同一猎人的翻牌与开枪只算一席，声明者本人也不算其他席。
export function occupiedByOthers(allocation, constraints, { seat, claimed }) {
  if (!allocation[claimed] || claimed === 'VILLAGER' || isWolf(claimed)) return false;
  const fixed = new Set();
  for (const fact of constraints) {
    if (fact?.role === claimed && fact.seat != null && fact.seat !== seat) fixed.add(fact.seat);
  }
  return fixed.size >= allocation[claimed];
}

// 整理每一项输入，附原事件下标，可直接进入审计。
export function twelveEvidence(view, evidence, constraints = []) {
  const { claims, signals, ballots, statements, events, eventIndices } = evidence;
  const { selfSeat } = view;
  const spoken = new Set(events.filter(e => e.type === 'speech').map(e => e.seat));
  const exiled = new Set(events.filter(e => e.type === 'death' && e.cause === 'exile').map(e => e.seat));
  const reports = signals.filter(s => s.actor !== selfSeat && s.target && s.actor !== s.target &&
    (s.kind === 'checkWolf' || s.kind === 'checkGood'));
  // 还没发言的人没有机会报身份，不按“未报”计分。只报查验而没说身份的，按自称预言家计。
  const implied = new Set(reports.map(r => r.actor));
  const claimed = seats.filter(s => s !== selfSeat && (spoken.has(s) || claims[s])).map(seat =>
    ({ seat, claimed: claims[seat] ?? (implied.has(seat) ? 'SEER' : 'none'), exiled: exiled.has(seat) }));

  // 已不可能属实的神职声明不能借真神样本获得信任。仍保留原声明和独立的报验、站边等证据。
  for (const item of claimed) {
    if (occupiedByOthers(counts, constraints, item)) item.scoredAs = 'none';
  }

  // 语句和投票记的是去重前的下标，出局记录也换成同一套再比较先后。
  const exits = events.map((e, i) => ({ ...e, index: eventIndices[i] }))
    .filter(e => e.type === 'death' || e.type === 'rosterExit');
  const choices = [];
  function choose({ actor, target, kind, eventIndex, day }) {
    if (actor === selfSeat || !target || actor === target) return;
    // 投票时本轮放逐还没有发生。其余出局按公开先后计算。
    const gone = new Set(exits.filter(e => e.day < day ||
      e.day === day && e.index < eventIndex && !(kind === 'vote' && e.cause === 'exile')).map(e => e.seat));
    const options = seats.filter(s => s !== actor && !gone.has(s));
    if (options.includes(target)) choices.push({ actor, target, kind, eventIndex, options });
  }
  // 同一人对同一席的同向表态只计首次。报验带出的立场不是第二条证据。
  // 假设、转述或已撤回的报验没有计分，不能抵掉同段的立场。
  const spokenBy = statements.filter(({ actor, speaker, target, mode, tentative, estimate }) =>
    actor === speaker && target && !tentative && !estimate?.conflict && !estimate?.withheld &&
    (mode === 'direct' || estimate && mode !== 'denied'));
  const checked = new Set(reportSources(evidence).map(s => [s.eventIndex, s.actor, s.target].join('/')));
  const said = new Set();
  const saves = new Map();
  for (const s of spokenBy) {
    const { actor, target, kind, eventIndex } = s;
    if (kind === 'save' && actor !== selfSeat && actor !== target) {
      saves.set(actor + '/' + target, { actor, target, eventIndex });
    }
    const key = [actor, target, kind].join('/');
    if (kind !== 'suspect' && kind !== 'trust' || said.has(key) ||
        checked.has([eventIndex, actor, target].join('/'))) continue;
    said.add(key);
    choose(s);
  }
  // 复投只能在平票者中选，与首轮的可选范围不同。首轮漏票的人，复投票也不算首轮。
  for (const ballot of ballots) if (!(ballot.round > 1)) choose({ ...ballot, kind: 'vote' });
  if (view.role === 'WITCH') {
    for (const p of view.privateInfo.potions ?? []) {
      if (p.kind === 'save' && p.seat !== selfSeat) saves.set(selfSeat + '/' + p.seat, { actor: selfSeat, target: p.seat });
    }
  }
  // 狼人知道自家刀口，银水对他们不是新信息。
  return { claims: claimed, reports, choices, saves: isWolf(view.role) ? [] : [...saves.values()] };
}

const bit = s => 1 << (s - 1);
function countBits(mask) {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
}

// 各因子都以同席为平民时的似然作基准。没有证据时全部为 1。
// 神职只依赖席位和身份，狼队只依赖四狼组合，报验和救人再分别依赖真预、真女巫。
export function twelveLikelihood({ claims, reports, choices, saves }, calibration) {
  const roleFactor = Object.fromEntries(seats.map(s => [s, Object.fromEntries(Object.keys(counts).map(r => [r, 1]))]));
  for (const { seat, claimed, exiled, scoredAs = claimed } of claims) {
    const rates = exiled ? exileRates : liveRates;
    // 表外声明（如自称狼人）按未报计分，原声明留在审计里。
    const index = Math.max(0, kinds.indexOf(scoredAs));
    for (const role of Object.keys(counts)) {
      roleFactor[seat][role] = (rates[role][index] / rates.VILLAGER[index]) ** temperature;
      // 报民与用词共享证据。先按各分配中的真实角色修正，白狼王与普狼等比，不能再乘一次。
      if (calibration === villagerCalibration && scoredAs === 'VILLAGER' && role !== 'VILLAGER') {
        roleFactor[seat][role] *= Math.exp(isWolf(role) ? 2 : 0.5);
      }
    }
  }
  // 先为每次选择列出“行动者阵营 × 可选狼数”的对数似然，再供 495 组狼队查表。
  const rows = choices.map(({ actor, target, kind, options }) => {
    const rate = rel => smooth(...picks[kind][rel]);
    const score = side => Array.from({ length: options.length + 1 }, (_, wolves) => {
      const total = Math.log(wolves * rate(side + 'w') + (options.length - wolves) * rate(side + 'g'));
      return ['g', 'w'].map(to => temperature * choiceScale * (Math.log(rate(side + to)) - total));
    });
    return { actor: bit(actor), target: bit(target), options: options.reduce((mask, s) => mask | bit(s), 0),
      good: score('g'), wolf: score('w') };
  });
  const maskOf = list => list.reduce((mask, x) => mask | bit(x.actor), 0);
  return {
    god: (s, role) => roleFactor[s][role],
    king: s => roleFactor[s].WHITE_WOLF_KING / roleFactor[s].WOLF,
    reporters: maskOf(reports),
    savers: maskOf(saves),
    pack(mask) {
      let log = 0;
      for (const s of seats) if (mask & bit(s)) log += Math.log(roleFactor[s].WOLF);
      for (const row of rows) {
        const side = mask & row.actor ? row.wolf : row.good;
        log += side[countBits(mask & row.options)][Number(Boolean(mask & row.target))];
      }
      // 除真预外的好人报验按各半，作为这一项的基准。
      const seer = new Float64Array(seats.length + 1).fill(1);
      for (const { actor, target, kind } of reports) {
        const wolf = Boolean(mask & bit(target));
        const saysWolf = kind === 'checkWolf';
        seer[actor] *= ((wolf === saysWolf ? honest : 1 - honest) / 0.5) ** temperature;
        if (mask & bit(actor) && !wolf) log += temperature * Math.log((saysWolf ? wolfOnGood : 1 - wolfOnGood) / 0.5);
      }
      const witch = new Float64Array(seats.length + 1).fill(1);
      for (const { actor, target } of saves) if (mask & bit(target)) witch[actor] *= savedWolf ** temperature;
      return { log, seer, witch };
    },
  };
}
