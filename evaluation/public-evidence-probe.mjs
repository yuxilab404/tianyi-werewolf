import assert from 'node:assert/strict';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';
import { claimEvidence } from '../core/claim-likelihood.mjs';
import cases from './public-evidence-cases.mjs';

function reports(table) {
  return table.signals.filter(s => s.actor === 6 && ['checkGood', 'checkWolf'].includes(s.kind))
    .map(({ eventIndex, night, target, kind }) => ({ eventIndex, night, target, kind }));
}

// 只向规则入口传递当时的公开节选。答案、题名和阶段标签都不进入发言理解。
function run(view, topic) {
  const table = readTable(view);
  if (topic === '补跳') {
    const rival = claimEvidence(view, table).find(item => item.seat === 3);
    return { 补跳: rival.rank === 2 ? rival.checked : '顺序缺失' };
  }
  const publicTable = citationTable(table);
  if (topic === '报验') return { 有效报验: reports(table), 可引用报验: reports(publicTable) };
  const result = { 放逐承诺: table.announced[6] ?? null, 可引用承诺: publicTable.announced[6] ?? null };
  // 首轮票线只查原始记录，不根据当前意向补出实投。只给含实投的题计分。
  if (view.events.some(e => e.type === 'vote')) {
    result.首轮票线 = table.ballots.filter(b => b.actor === 6)
      .map(({ eventIndex, promised, target }) => ({ eventIndex, promised, target }));
  }
  return result;
}

// 输出一条错误方向时同时记多报和漏报。空集单独计，防止用全部不报换取低误报。
function score(metric, rows) {
  const stats = { total: rows.length, exact: 0, positive: 0, negative: 0,
    falseTriggers: 0, misses: 0, tp: 0, fp: 0, fn: 0 };
  const keys = value => Array.isArray(value) ? value.map(item => JSON.stringify(item)) :
    value === false || value == null ? [] : [value];
  const pairs = new Map();
  for (const { name, side, actual, expected } of rows) {
    const truth = keys(expected);
    const got = keys(actual);
    const hits = [...new Set(got)].filter(key => truth.includes(key)).length;
    const exact = actual !== undefined && hits === truth.length && hits === got.length;
    stats.tp += hits;
    stats.fp += got.length - hits;
    stats.fn += truth.length - hits;
    stats.exact += Number(exact);
    if (truth.length) {
      stats.positive++;
      if (hits < truth.length) stats.misses++;
    } else {
      stats.negative++;
      if (got.length) stats.falseTriggers++;
    }
    if (!pairs.has(name)) pairs.set(name, []);
    pairs.get(name).push(exact);
    if (!exact && process.argv.includes('--errors')) console.log(JSON.stringify({ metric, name, side, expected, actual }));
  }
  const complete = [...pairs.values()].filter(pair => pair.length === 2);
  stats.pairs = complete.length;
  stats.both = complete.filter(pair => pair.every(Boolean)).length;
  return stats;
}

const seen = new Set();
const metrics = new Map();
for (const { topic, name, side, events, day, round, expected, ballot } of cases) {
  const counts = topic === '补跳' ? standardEight : standardTwelve;
  const view = { counts, events, day, round, selfSeat: 1, role: 'VILLAGER', phase: 'day',
    options: [{ actionType: events.at(-1).sheriff ? 'SHERIFF_SPEAK' : 'DAY_SPEAK', targets: [] }] };
  const key = JSON.stringify(view);
  assert(!seen.has(key), '重复输入或冲突标注 ' + name);
  seen.add(key);
  const result = run(view, topic);
  assert.equal(result.首轮票线 !== undefined, ballot !== undefined, '首轮实投标注不完整 ' + name);
  for (const [metric, actual] of Object.entries(result)) {
    if (!metrics.has(metric)) metrics.set(metric, []);
    metrics.get(metric).push({ name, side, actual, expected: metric === '首轮票线' ? ballot : expected });
  }
}

for (const [metric, rows] of metrics) {
  const stats = score(metric, rows);
  if (metric !== '首轮票线') {
    assert.equal(stats.pairs * 2, stats.total);
    assert.equal(stats.positive, stats.negative);
  }
  console.log(JSON.stringify({ metric, ...stats }));
}
