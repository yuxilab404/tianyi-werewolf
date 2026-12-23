import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('短时合成回放完成牌局并跨进程恢复去重记录', () => {
  const result = spawnSync(process.execPath, ['scripts/soak.mjs', '--seconds', '0.01',
    '--interval-seconds', '0', '--batch-games', '1'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const records = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(records[0].type, 'started');
  const summary = records.at(-1);
  assert.equal(summary.type, 'summary');
  assert.equal(summary.status, 'passed');
  assert.equal(summary.errors, 0);
  assert.equal(summary.games, 1);
  assert.equal(summary.restarts, 1);
  assert.equal(summary.batchCleanups, 1);
  assert.equal(summary.actionTypes.CONFIRM_GAME_BRIEF, 1);
  assert.equal(summary.actionTypes.POSTGAME_REVIEW_SPEAK, 2);
  assert.equal(summary.duplicates, summary.actions);
  assert(summary.workerPeakRssMiB > 0 && summary.parentPeakRssMiB > 0);
});
