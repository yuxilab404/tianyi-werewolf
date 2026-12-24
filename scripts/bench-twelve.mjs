#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { twelveTable } from '../evaluation/twelve-table.mjs';
import { standardTwelve } from '../core/board.mjs';
import { playTask } from '../adapters/dsh/player.mjs';
import { loadPlayer } from '../adapters/dsh/local-model.mjs';

// 每局使用独立会话。记录解析、决策和本机事务时间，重投单独验收。
const argv = process.argv.slice(2);
const semantic = argv.length === 1 && argv[0] === '--semantic';
if (argv.length && !semantic) throw new Error('只接受 --semantic');
const directory = mkdtempSync(join(tmpdir(), 'ty-twelve-bench-'));
const timing = [], votes = [], firstRound = [], games = 30;
const cpu = process.cpuUsage();
const start = performance.now();
const playerFor = () => loadPlayer(semantic ? process.env : {}).forBoard(standardTwelve);
const record = values => {
  const ordered = values.toSorted((a, b) => a - b);
  const p = quantile => +ordered[Math.ceil(quantile * ordered.length) - 1].toFixed(2);
  return { n: ordered.length, median: p(.5), p95: p(.95), max: p(1) };
};
try {
  let player = playerFor();
  const model = Boolean(player.versions.semanticVersion);
  if (model !== semantic) throw new Error('需要成套指定十二人模型与摘要');
  const initMs = performance.now() - start;
  let accepted = 0, duplicates = 0, restarts = 0;
  let coldVote;
  for (let i = 0; i < games; i++) {
    const table = twelveTable(Date.now, 70001 + i);
    let point = table.next(), first = true;
    const before = accepted;
    while (!point.done) {
      const { prompt: text, kind } = point.value;
      const request = { text, sessionId: 'simulation-' + i, agentId: '90001', directory };
      const at = performance.now();
      const result = playTask({ ...request, player });
      const elapsed = performance.now() - at;
      timing.push(elapsed);
      if (kind === 'DAY_VOTE') {
        votes.push(elapsed);
        if (first) {
          coldVote ??= elapsed;
          firstRound.push(elapsed);
          // 丢掉模型和缓存，确认同一版本能从持久化记录继续。
          player = playerFor();
          restarts++;
          first = false;
        }
      }
      assert.equal(playTask({ ...request, player }), null);
      duplicates++;
      point = table.next(result);
      accepted++;
    }
    assert.equal(point.value.summary.accepted, accepted - before);
  }
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT session) AS games FROM decisions').get();
    assert.equal(row.n, accepted);
    assert.equal(row.games, games);
    const rounds = db.prepare(`
      SELECT COUNT(*) AS n FROM decisions WHERE kind GLOB 'POSTGAME_*'
      GROUP BY json_extract(data, '$.gameId')`).all();
    assert.equal(rounds.length, games);
    assert.ok(rounds.every(r => r.n === 2));
    assert.equal(restarts, games);
  } finally { db.close(); }
  const use = process.cpuUsage(cpu);
  console.log(JSON.stringify({ node: process.version, platform: process.platform, model, games, accepted,
    duplicates, restarts, initMs: +initMs.toFixed(2), totalMs: +(performance.now() - start).toFixed(2),
    cpuMs: (use.user + use.system) / 1000, peakRssMiB: process.resourceUsage().maxRSS / 1024,
    actionMs: record(timing), firstExileMs: record(firstRound), exileMs: record(votes),
    coldFirstExileMs: +coldVote.toFixed(2) }, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
