import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trial } from './ballot-listener-probe.mjs';
import { summarize } from './ballot-listener-score.mjs';
import { createTwelvePressure } from './twelve-council.mjs';

// 复用 ballot-listener-score.mjs --details 的权重、发牌和行为种子。
// 既往 mixed 观测只作事后覆盖对照，不传入追加桌的决策函数。
const { model, details } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ref = details.filter(r => r.seed >= 620001 && r.seed < 620385);
assert.equal(ref.length, 384);
const factory = seed => createTwelvePressure(seed, { seats: 6, distancing: true });
const rows = Array.from({ length: 384 }, (_, i) => {
  const seed = 620001 + i;
  assert.equal(ref[i].seed, seed);
  return trial(seed, factory, model);
});
const shared = (a, b) => a.reason === 'eligible' && b.reason === 'eligible';
const sameQuestion = (a, b) => shared(a, b) && a.day === b.day &&
  ['actor', 'other', 'day', 'round'].every(k => a.request[k] === b.request[k]);
console.log(JSON.stringify({
  pressure: summarize(rows),
  mixed: summarize(ref),
  shared: rows.filter((r, i) => shared(r, ref[i])).length,
  sameQuestion: rows.filter((r, i) => sameQuestion(r, ref[i])).length,
  sameVotes: rows.filter((r, i) => sameQuestion(r, ref[i]) &&
    r.request.stated.every((target, j) => target === ref[i].request.stated[j])).length,
  ...(process.argv.includes('--details') && { details: rows }),
}, null, 2));
