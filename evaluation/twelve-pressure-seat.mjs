import assert from 'node:assert/strict';
import { isWolf } from '../core/board.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePressure } from './twelve-council.mjs';

const modes = [0, 6, 12];
const games = [];
for (let i = 0; i < 48; i++) {
  const seed = 4862601 + i, behaviorSeed = (750301 + 59 * i) >>> 0, selfSeat = 1 + i % 12;
  let deck;
  const row = { seed, behaviorSeed, selfSeat, wins: [] };
  for (const seats of modes) {
    const opponentFactory = () => createTwelvePressure(behaviorSeed, { seats, distancing: seats !== 0 });
    const game = runTwelveArena({ seed, behaviorSeed, selfSeat, opponentFactory });
    deck ??= game.roles;
    assert.deepEqual(game.roles, deck);
    assert(['WOLF', 'GOOD'].includes(game.winner));
    row.role = game.roles[selfSeat];
    row.side = isWolf(row.role) ? 'WOLF' : 'GOOD';
    row.wins.push(Number(row.side === game.winner));
  }
  games.push(row);
}
function summarize(rows) {
  return {
    n: rows.length,
    wins: modes.map((_, j) => rows.filter(g => g.wins[j]).length),
    gains: rows.filter(g => g.wins[1] && !g.wins[0]).length,
    losses: rows.filter(g => !g.wins[1] && g.wins[0]).length,
  };
}
const by = key => Object.fromEntries([...new Set(games.map(g => g[key]))].map(k => [k, summarize(games.filter(g => g[key] === k))]));
console.log(JSON.stringify({ all: summarize(games), bySide: by('side'), byRole: by('role'), games }, null, 2));
