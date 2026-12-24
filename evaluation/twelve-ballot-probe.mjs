import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { standardTwelve as counts, twelveSeats as alive } from '../core/board.mjs';
import { analyzeBallot } from '../core/consequences.mjs';

// 单独进程测量一次投票决策中的所有候选。警长投向未定，所有人均能自票和弃票。
const view = {
  counts, alive, selfSeat: 1, sheriffSeat: 12, day: 1, round: 1, pk: false, events: [],
  options: [{ actionType: 'DAY_VOTE', targets: alive }, { actionType: 'DAY_VOTE_ABSTAIN', targets: [] }],
};

function run() {
  const start = performance.now();
  const result = analyzeBallot(view, {}, alive);
  const elapsed = performance.now() - start;
  assert.equal(result.size, 13);
  for (const [target, { branches: b }] of result) {
    assert.equal(b.total, 13 ** 11);
    assert.equal(b.noVotes, target === null ? 1 : 0);
    assert.equal(b.repeatTie + b.allTied, 0);
    assert.equal(Object.values(b.exile).reduce((sum, n) => sum + n, 0) + b.pk + b.noVotes, b.total);
  }
  return elapsed;
}

export function benchmarkTwelveBallot() {
  const coldMs = run();
  for (let i = 0; i < 5; i++) run();
  const samples = [];
  const start = process.cpuUsage();
  for (let i = 0; i < 100; i++) samples.push(run());
  const cpu = process.cpuUsage(start);
  samples.sort((a, b) => a - b);
  const percentile = p => samples[Math.ceil(samples.length * p) - 1];
  return {
    platform: process.platform, node: process.version, candidates: 13, branchesPerCandidate: 13 ** 11,
    repeats: samples.length, coldMs, medianMs: percentile(0.5), p95Ms: percentile(0.95), maxMs: samples.at(-1),
    meanCpuMs: (cpu.user + cpu.system) / 1000 / samples.length, peakRssMiB: process.resourceUsage().maxRSS / 1024,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(benchmarkTwelveBallot(), null, 2));
}
