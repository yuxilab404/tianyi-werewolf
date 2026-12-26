import { pathToFileURL } from 'node:url';
import { createTwelvePool } from './twelve-pool.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';
import { train, trial } from './ballot-listener-probe.mjs';

// 两种反向变化各取 97.5% 双侧精确二项区间，相减给出至少 95% 同时覆盖。
// 一副牌只计一次。零变化时保留区间宽度。
export function pairedInterval(n, gain, loss) {
  if (!n) return null;
  function quantile(k, level) {
    const coef = [1];
    for (let i = 1; i <= k; i++) coef.push(coef.at(-1) * (n + 1 - i) / i);
    let lo = 0, hi = 1;
    for (let step = 0; step < 54; step++) {
      const p = (lo + hi) / 2;
      const cdf = coef.reduce((sum, c, i) => sum + c * p ** i * (1 - p) ** (n - i), 0);
      if (cdf > level) lo = p;
      else hi = p;
    }
    return (lo + hi) / 2;
  }
  const lower = k => k === 0 ? 0 : quantile(k - 1, 0.9875);
  const upper = k => k === n ? 1 : quantile(k, 0.0125);
  return [lower(gain) - upper(loss), upper(gain) - lower(loss)];
}

function compare(rows, from, to) {
  const count = fn => rows.filter(r => fn(r[from], r[to], r)).length;
  const series = fn => ({
    before: count((a, b, r) => fn(a, r)),
    after: count((a, b, r) => fn(b, r)),
    gain: count((a, b, r) => !fn(a, r) && fn(b, r)),
    loss: count((a, b, r) => fn(a, r) && !fn(b, r)),
  });
  const won = series((x, r) => x.winner === r.camp);
  return {
    n: rows.length,
    changedVote: count((a, b) => a.vote !== b.vote),
    voteForSpeaker: series((x, r) => x.vote === r.request.other),
    voteWolf: series(x => x.hit),
    changedRunoff: count((a, b) => a.pk.join() !== b.pk.join()),
    changedExile: count((a, b) => a.exile !== b.exile),
    exileWolf: series(x => x.exiledWolf),
    speakerExiled: series(x => x.speakerExiled),
    goodWon: series(x => x.winner === 'GOOD'),
    speakerWon: won,
    pairedInterval: pairedInterval(rows.length, won.gain, won.loss),
    draws: count((a, b) => [a.winner, b.winner].includes('DRAW')),
    gaps: count((a, b) => !!(a.gap || b.gap)),
  };
}

export function summarize(rows) {
  const eligible = rows.filter(r => r.reason === 'eligible');
  return {
    deals: rows.length,
    questioned: rows.filter(r => r.questioned).length,
    answered: rows.filter(r => r.answered).length,
    reasons: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.reason)).map(([k, v]) => [k, v.length])),
    independent: rows.filter(r => r.originalWinner === 'GOOD').length,
    direct: compare(eligible, 'a', 'b'),
    goodSpeaker: compare(eligible.filter(r => r.camp === 'GOOD'), 'a', 'b'),
    wolfSpeaker: compare(eligible.filter(r => r.camp === 'WOLF'), 'a', 'b'),
    rawToGeneric: compare(eligible, 'raw', 'a'),
    rawToExact: compare(eligible, 'raw', 'b'),
    changes: eligible.filter(r => r.a.vote !== r.b.vote).map(r => r.seed),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const model = train(610001, 256);
  const play = (start, n, factory) => Array.from({ length: n }, (_, i) => trial(start + i, factory, model));
  const mixed = play(620001, 384, createTwelvePool);
  const transfer = play(630001, 128, createTwelveOpponent);
  const report = { model, mixed: summarize(mixed), transfer: summarize(transfer) };
  if (process.argv.includes('--details')) report.details = [...mixed, ...transfer];
  console.log(JSON.stringify(report, null, 2));
}
