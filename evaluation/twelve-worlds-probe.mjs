import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { standardTwelve as counts, twelveSeats as seats } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { infer } from '../core/worlds.mjs';

const base = {
  role: 'VILLAGER', selfSeat: 1, counts, day: 2, round: 1, phase: 'day',
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], privateInfo: { checks: [], teammates: [] },
};
const speech = (seat, text) => ({ seat, text, type: 'speech', day: 1, round: 1 });
const events = [
  speech(6, '我是预言家。我验11号是狼人。'), speech(7, '我是平民。'), speech(8, '我相信6号。'),
  speech(10, '我是女巫。'), speech(11, '我是守卫。'),
  { type: 'vote', day: 1, round: 1, seat: 9, target: 10 },
];

// 独立计算一个合成局面的逐组合真值。固定五个位置以缩小穷举规模。
const fixed = { 1: 'VILLAGER', 2: 'WOLF', 3: 'GUARD', 4: 'VILLAGER', 5: 'HUNTER' };
const wolf = role => role === 'WOLF' || role === 'WHITE_WOLF_KING';
function bruteForce() {
  const left = { ...counts };
  const layout = { ...fixed };
  const worlds = [];
  for (const role of Object.values(fixed)) left[role]--;
  function fill(s) {
    if (s > seats.length) {
      // 只对应上面五段话和一张票。独立核对声明、真预报验、站边和实投。
      let weight = layout[7] === 'VILLAGER' ? 2 : 1;
      for (const [seat, role] of [[6, 'SEER'], [10, 'WITCH'], [11, 'GUARD']]) {
        weight *= layout[seat] === role ? 8 : wolf(layout[seat]) ? 2 : 1;
      }
      if (layout[6] === 'SEER') weight *= wolf(layout[11]) ? 4 : 1 / 4;
      if (wolf(layout[8]) && wolf(layout[6])) weight *= 2 ** (1 / 8);
      if (wolf(layout[10])) weight *= 2 ** (wolf(layout[9]) ? -1 / 2 : 1 / 4);
      worlds.push({ roles: { ...layout }, weight });
      return;
    }
    if (fixed[s]) return fill(s + 1);
    for (const role of Object.keys(left)) {
      if (!left[role]) continue;
      layout[s] = role;
      left[role]--;
      fill(s + 1);
      left[role]++;
    }
  }
  fill(1);
  return worlds;
}

function winner(roles, alive) {
  const live = alive.map(s => roles[s]);
  if (!live.some(wolf)) return 'goodFinish';
  if (!live.includes('VILLAGER') || live.every(r => wolf(r) || r === 'VILLAGER')) return 'wolfFinish';
  return null;
}

export function verifyTwelve() {
  const truth = bruteForce();
  assert.equal(truth.length, 1260);
  const flipped = Object.entries(fixed).slice(1).map(([s, role]) => ({ seat: +s, day: 1, type: 'reveal', role }));
  const windows = [seats, [1, 2, 6, 8, 10, 11], [1, 6, 7, 9, 12], [1, 8, 10, 11], [1, 9, 12], [1, 2]];
  let maxAbsError = 0;
  let comparisons = 0;
  for (const alive of windows) {
    const view = { ...base, alive, events: [...events, ...flipped] };
    const result = infer(view, readTable(view), [], true);
    const active = truth.filter(w => !winner(w.roles, alive));
    const legal = active.length ? active : truth;
    assert.equal(result.worlds, legal.length);
    assert.equal(result.phaseConflict, !active.length);
    assert.equal(result.excludedByPhase, truth.length - legal.length);
    const total = legal.reduce((sum, w) => sum + w.weight, 0);
    for (const s of seats) {
      const after = alive.filter(other => other !== s);
      const keys = ['wolf', 'king', 'guard', 'hunter', 'seer', 'witch', 'villager', 'goodFinish', 'wolfFinish'];
      const mass = Object.fromEntries(keys.map(k => [k, 0]));
      const n = { ...mass };
      for (const { roles, weight } of legal) {
        const found = [wolf(roles[s]) ? 'wolf' : roles[s].toLowerCase()];
        if (roles[s] === 'WHITE_WOLF_KING') found.push('king');
        const finish = active.length && winner(roles, after);
        if (finish) found.push(finish);
        for (const key of found) {
          n[key]++;
          mass[key] += weight;
        }
      }
      for (const key of keys) {
        const expected = n[key] === 0 ? false : n[key] === legal.length ? true : null;
        assert.equal(result.estimates[s].certain[key], expected);
        const error = Math.abs(result.estimates[s][key] - mass[key] / total);
        maxAbsError = Math.max(maxAbsError, error);
        comparisons++;
      }
    }
  }
  assert.ok(maxAbsError < 1e-12);
  return { assignments: truth.length, windows: windows.length, comparisons, maxAbsError };
}

// 独立进程运行，测量只包含身份推理与 V8 回收。核对穷举真值放在峰值采集之后。
function benchmark() {
  const view = { ...base, alive: seats, events };
  const table = readTable(view);
  const run = () => infer(view, table, [], true);
  const start = performance.now();
  const first = run();
  const coldMs = performance.now() - start;
  assert.equal(first.worlds, 1108800);
  for (let i = 0; i < 10; i++) run();
  const samples = [];
  const cpuStart = process.cpuUsage();
  for (let i = 0; i < 200; i++) {
    const start = performance.now();
    const result = run();
    samples.push(performance.now() - start);
    assert.equal(result.worlds, first.worlds);
  }
  const cpu = process.cpuUsage(cpuStart);
  const peakRssMiB = process.resourceUsage().maxRSS / 1024;
  samples.sort((a, b) => a - b);
  const percentile = p => samples[Math.ceil(samples.length * p) - 1];
  return { node: process.version, platform: process.platform, method: first.inferenceMethod,
    worlds: first.worlds, repeats: samples.length, coldMs, medianMs: percentile(0.5),
    p95Ms: percentile(0.95), maxMs: samples.at(-1), peakRssMiB,
    meanCpuMs: (cpu.user + cpu.system) / 1000 / samples.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify({ full: benchmark(), oracle: verifyTwelve() }, null, 2));
}
