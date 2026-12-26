import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isWolf } from '../core/board.mjs';
import { controls, treatments } from './twelve-council-probe.mjs';

const engine = process.argv.includes('--engine');
const stress = process.argv.includes('--stress');
const mechanisms = process.argv.includes('--mechanisms');
const files = process.argv.slice(2).filter(s => !s.startsWith('--'));
const rows = files.flatMap(path => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)));
const variants = stress ? ['mixed0', 'mixed6', 'mixed12', 'adaptive0', 'adaptive6', 'adaptive6off',
  'adaptive12', 'adaptive12off'] : mechanisms ? ['mixed', 'noFollow', 'noBlast', 'noSkills', 'council',
    'noExileVotes', 'noElectionVotes', 'noHistory', 'noDeaths', 'noRivals', 'noBoth'] : engine ? [...controls, 'council'] : [...controls, ...treatments];
const n = stress ? 160 : mechanisms ? 128 : engine ? 24 : 192;
const strataCount = stress || mechanisms ? 2 : 4;
const strataIndices = Array.from({ length: strataCount }, (_, i) => i);
assert.equal(rows.length, n * variants.length);
const groups = Object.fromEntries(variants.map(k => [k, rows.filter(r => r.variant === k).sort((a, b) => a.i - b.i)]));
for (const [name, games] of Object.entries(groups)) {
  assert.equal(games.length, n);
  games.forEach((g, i) => {
    assert.equal(g.i, i);
    assert.equal(g.deck, groups[variants[0]][i].deck);
    assert.equal(g.self, groups[variants[0]][i].self);
    if (engine || stress || mechanisms) return;
    const same = name === 'council' && (i % 4 < 2 ? 'newOriginal' : 'newMixed') ||
      name === 'control' && i % 4 >= 2 && 'mixed';
    if (same) assert.deepEqual({ ...g, variant: same }, groups[same][i]);
  });
}
const won = g => Number(g.winner === 'GOOD');
const own = g => Number(g.winner === (isWolf(g.self) ? 'WOLF' : 'GOOD'));
const sum = a => a.reduce((total, x) => total + x, 0);
const round = x => Math.round(1e4 * x) / 1e4;
const frac = (a, b) => b ? round(a / b) : null;

function pair(a, b, measure = won, stratify = true) {
  const deltas = a.map((x, i) => measure(x) - measure(b[i]));
  let seed = 42877;
  const draw = n => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  };
  const layers = stratify ? strataCount : 1;
  const parts = Array.from({ length: layers }, (_, j) => deltas.filter((_, i) => i % layers === j));
  const boot = [];
  for (let k = 0; k < 2000; k++) {
    let x = 0;
    for (const part of parts) for (let d = 0; d < part.length; d++) x += part[draw(part.length)];
    boot.push(x / deltas.length);
  }
  boot.sort((x, y) => x - y);
  return { n: deltas.length, wins: sum(a.map(measure)), base: sum(b.map(measure)),
    gain: deltas.filter(d => d === 1).length, loss: deltas.filter(d => d === -1).length,
    diff: frac(sum(deltas), deltas.length), interval: [round(boot[49]), round(boot[1949])] };
}

function aggregate(games) {
  const stats = {};
  for (const g of games) {
    for (const [k, v] of Object.entries(g.stats)) stats[k] = (stats[k] ?? 0) + v;
  }
  const ratio = (k, m) => frac(stats[k] ?? 0, stats[m] ?? 0);
  const votes = Object.fromEntries(['Good', 'Good1', 'GoodLater', 'Wolf', 'Wolf1', 'WolfLater',
    'VILLAGER', 'SEER', 'HUNTER', 'GUARD', 'WITCH', 'WOLF', 'WHITE_WOLF_KING'].map(k => [
    k, [stats[k + 'VsWolf'] ?? 0, stats[k + 'Votes'] ?? 0, ratio(k + 'VsWolf', k + 'Votes')],
  ]));
  const counts = Object.fromEntries(['GOOD', 'WOLF', 'DRAW', null].map(w => [w, games.filter(g => g.winner === w).length]));
  return { counts, own: engine ? sum(games.map(own)) : undefined,
    layers: strataIndices.map(j => sum(games.filter(g => g.i % strataCount === j).map(won))),
    votes, focus: [ratio('goodFocus', 'goodRounds'), ratio('wolfFocus', 'wolfRounds')],
    wolfExile: ratio('exileWolf', 'exile'), stats };
}

const result = { tables: {}, councilAgainst: {} };
for (const k of variants) {
  result.tables[k] = aggregate(groups[k]);
  if (!stress && k !== 'council') result.councilAgainst[k] = pair(groups.council, groups[k]);
}
if (stress) {
  delete result.councilAgainst;
  result.pairs = {};
  for (const [a, b] of [['adaptive0', 'mixed0'], ['adaptive6', 'mixed6'], ['adaptive12', 'mixed12'],
    ['adaptive6', 'adaptive0'], ['adaptive12', 'adaptive0'], ['mixed6', 'mixed0'], ['mixed12', 'mixed0'],
    ['adaptive6', 'adaptive6off'], ['adaptive12', 'adaptive12off']]) {
    result.pairs[a + '-' + b] = pair(groups[a], groups[b]);
  }
} else if (mechanisms) {
  result.mixedAgainst = {};
  for (const v of ['noFollow', 'noBlast', 'noSkills']) result.mixedAgainst[v] = pair(groups.mixed, groups[v]);
} else {
  result.newAgainstOriginal = pair(engine ? groups.council : groups.newOriginal, groups.original);
  result.newAgainstMixed = pair(engine ? groups.council : groups.newMixed, groups.mixed);
  result.byLayer = [0, 1, 2, 3].map(j => pair(groups.council.filter(g => g.i % 4 === j),
    groups.control.filter(g => g.i % 4 === j), won, false));
  if (engine) {
    result.fixedSeat = {};
    const strata = ['all', 'good', 'wolf', ...new Set(groups.council.map(x => x.self))];
    for (const tag of strata) {
      const subset = g => tag === 'all' || tag === g.self || tag === (isWolf(g.self) ? 'wolf' : 'good');
      result.fixedSeat[tag] = pair(groups.council.filter(subset), groups.control.filter(subset), own, false);
    }
  }
}
console.log(JSON.stringify(result, null, 2));
